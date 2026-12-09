import logging
import uuid

from tenderos_backend.agents.llm.client import LLMClient
from tenderos_backend.agents.llm.factory import build_llm_client
from tenderos_backend.agents.requirements.extract import extract_requirements
from tenderos_backend.agents.requirements.verify import verify_and_persist
from tenderos_backend.core.config import settings
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services.requirement_service import (
    RequirementNotFoundError,
    persist_clarifications,
    persist_extraction_results,
    persist_submission_items,
)
from tenderos_backend.orchestration.state import TenderState

logger = logging.getLogger(__name__)


def _build_llm_client(organization_id: uuid.UUID) -> LLMClient:
    # A function, not a module-level singleton, specifically so tests can
    # monkeypatch this one name (monkeypatch.setattr(module, "_build_llm_client",
    # lambda: fake_client)) instead of a real GeminiClient - every automated
    # test in this repo runs against FakeLLMClient (see agents/llm/fake_client.py's
    # own docstring), never a live model. B17: the actual gemini-vs-fake
    # decision now lives in agents/llm/factory.py::build_llm_client, shared
    # by all nine call sites that used to each make this decision
    # independently - this is a one-line delegate, kept only so existing
    # tests' monkeypatch target (this exact module-level name) still works.
    return build_llm_client(organization_id=organization_id)


class _TaskProgress:
    """PR 51: extract_requirements' progress, written on the extraction
    task, each step in its own short transaction so a screen sees it while
    the next batch runs. The repository's writes only ever raise the
    numbers: a retry walks the batches answered before again (from the
    answer cache) without moving the count, then counts on from there.

    Batches only. After the last one the node verifies the mandatory
    requirements; the task then reads done equal to total while it is still
    running."""

    def __init__(self, task_id: uuid.UUID) -> None:
        self._task_id = task_id

    async def planned(self, total: int) -> None:
        async with UnitOfWork() as uow:
            await uow.workflow.plan_task_progress(self._task_id, total)
            await uow.commit()

    async def batch_done(self, position: int) -> None:
        async with UnitOfWork() as uow:
            await uow.workflow.record_part_done(self._task_id, position)
            await uow.commit()


async def requirement_extraction_node(state: TenderState) -> dict:
    """Replaces B3's no-op requirement_stub_node - the graph's first real
    LLM-backed work, between supervisor (which marks status
    "extracting_requirements") and requirement_gate (the human review pause).

    Runs once per workflow run: load every parsed chunk of the tender's
    documents that can hold its requirements (list_chunks_for_tender leaves
    out a pricing workbook, PR 47b), extract,
    auto-verify every mandatory item, persist, mark the workflow_task
    completed. All of this happens inside the worker job that's already
    running this graph (jobs/workflow.py's run_workflow) - never inside a
    FastAPI request (line 538).
    """
    workflow_run_id = uuid.UUID(state["workflow_run_id"])
    tender_id = uuid.UUID(state["tender_id"])
    task_key = f"requirement_extraction:{workflow_run_id}"

    async with UnitOfWork() as uow:
        # PR 57b: the bid's requirement-set lock first, held until this
        # transaction commits the frozen list. Replace, remove, a kind
        # change, a reprocess and the parse job's reconcile take the same
        # lock and then ask which documents are being read, so either this
        # freeze commits first and they see the document frozen and refuse,
        # or they commit first and this lists the bid as they left it. Set
        # lock, then the task row: no holder of the set lock takes a task
        # row lock, so the order makes no cycle. A retry takes it too, for
        # the moment it reads its frozen ids, so every path keeps one order.
        await uow.requirements.lock_tender_requirements(tender_id)
        task = await uow.workflow.get_task_by_key(workflow_run_id, task_key)
        if task is None:
            task = await uow.workflow.create_task(
                workflow_run_id=workflow_run_id,
                task_key=task_key,
                task_type="requirement_extraction",
                assigned_agent="requirements",
                priority=10,
                input_refs={},
            )
        # Plan item 77: Running from here, committed before the extraction.
        await uow.workflow.mark_task_running(task.id)
        # PR 51 (decision 0147): the first attempt records the documents it
        # reads; a retry or a resume after RQ's kill reads exactly those.
        # Chunks are ordered by document id and labelled by position, so a
        # document parsed in between would shift every later batch: new
        # prompts (the answer cache misses, and a live call is paid again)
        # and a different batch count (progress would no longer be a fact).
        # Such a document is left unread here and readiness names it
        # (document_not_extracted), as for one parsed after extraction.
        frozen = task.input_refs.get("document_ids")
        if frozen is None:
            chunks = await uow.documents.list_chunks_for_tender(tender_id)
            await uow.workflow.record_task_documents(
                task.id, list(dict.fromkeys(chunk.document_id for chunk in chunks))
            )
        else:
            chunks = await uow.documents.list_chunks_for_tender(
                tender_id, [uuid.UUID(document_id) for document_id in frozen]
            )
        await uow.commit()
    read_chunk_ids = [chunk.id for chunk in chunks]

    try:
        client = _build_llm_client(uuid.UUID(state["organization_id"]))
        extraction = await extract_requirements(
            client,
            settings.extractor_model,
            chunks,
            tender_id,
            workflow_run_id=workflow_run_id,
            task_id=task.id,
            progress=_TaskProgress(task.id),
        )

        requirements = await persist_extraction_results(tender_id, extraction.requirements)
        await persist_submission_items(tender_id, extraction.submission_items)
        await persist_clarifications(tender_id, extraction.clarifications)

        # 10.4/B5's extract-then-verify pass, scoped to mandatory items
        # ("load-bearing" - a missed or wrongly-mandatory item can invalidate
        # a bid, per PRD 10.3). Sequential, not gathered in parallel - the
        # same free-tier rate-limit concern that shaped the extraction
        # batch size applies here too, and the adapter's own backoff already
        # paces a sequential loop without a separate rate limiter.
        for requirement in requirements:
            if not requirement.mandatory:
                continue
            try:
                await verify_and_persist(
                    client,
                    settings.verifier_model,
                    requirement.id,
                    tender_id,
                    workflow_run_id=workflow_run_id,
                    task_id=task.id,
                )
            except RequirementNotFoundError:
                # Plan item 126: a person's merge or split committed since
                # the requirements were persisted and deleted this one. Not
                # a failure: there is nothing left to verify.
                logger.info(
                    "requirement %s no longer exists (merged into another requirement); "
                    "verification skipped",
                    requirement.id,
                )
            except Exception:
                # One requirement's verification failing (a transient
                # provider error surviving I4's retries, say) should not
                # block every other mandatory item from being verified, nor
                # the gate from opening - it's left unverified, which is
                # already a visible, honest state a reviewer can act on.
                logger.exception(
                    "verification failed for requirement %s during extraction pass",
                    requirement.id,
                )

        async with UnitOfWork() as uow:
            # PR 51: done equals total, with the completion.
            await uow.workflow.finish_task_progress(task.id)
            await uow.workflow.mark_task_completed(
                task.id,
                output_refs={
                    "requirement_count": len(requirements),
                    "submission_item_count": len(extraction.submission_items),
                    "clarification_count": len(extraction.clarifications),
                },
            )
            # Plan item 104: the chunks this extraction read, marked in the
            # same transaction as its completion, so a failure anywhere above
            # leaves them unread (fail closed). Exactly the ones listed at
            # the start: a document that finished parsing since was not read.
            # No version bump: chunks are not projected, and the requirements
            # persisted above already bumped it if any were new.
            await uow.documents.mark_chunks_extracted(read_chunk_ids, task.id)
            await uow.commit()

    except Exception as exc:
        async with UnitOfWork() as uow:
            await uow.workflow.mark_task_failed(task.id, error_code=type(exc).__name__)
            await uow.commit()
        raise

    return {"status": "awaiting_requirement_review"}
