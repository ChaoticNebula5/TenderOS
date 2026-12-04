"""PR 51 (decision 0147): requirement extraction's progress, and that it
never goes down.

The extraction task counts its batches: the total before the first call,
then each batch once it is answered, each in its own transaction, so a
screen reading the task between two calls sees how far it is. After the
last batch the mandatory requirements are verified, with done equal to
total while the task still runs.

A retry (after a failure, a job timeout, or a kill that left the task
running) walks the batches it answered before again and must not move the
count back; and it reads the documents the first attempt froze, so a
document parsed in between changes neither the batches nor their prompts.

The repository's writes are also tested directly, for the cases a node's
run never reaches: a later plan with fewer parts, a position past the
total, a completion before the last part was counted, and a task that has
stopped running.

Covered through the real node (FakeLLMClient), the real ingestion job and
real Postgres. A watching client reads the task at every model call, which
is what a screen polling the task between two calls would see. Helpers
copied from test_extraction_marks.py (this codebase's convention).
"""

import asyncio
import io
import uuid
from dataclasses import dataclass, field

import docx
import pytest
from rq.timeouts import JobTimeoutException
from tenderos_backend.agents.llm.client import MalformedOutputError
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.requirements import (
    ExtractedRequirement,
    ExtractionOutput,
    VerificationOutput,
)
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.workflow import WorkflowTask
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import document_service, readiness_service
from tenderos_backend.orchestration.nodes import requirement_extraction
from tenderos_backend.orchestration.nodes.requirement_extraction import (
    requirement_extraction_node,
)
from tenderos_worker.jobs.ingestion import parse_and_embed_document

pytestmark = pytest.mark.asyncio

_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_EXTRACTION = "requirement_extraction"
_VERIFICATION = "requirement_verification"


async def _bid() -> tuple[uuid.UUID, uuid.UUID]:
    async with get_session() as session:
        org = Organization(name=f"Extraction Progress {uuid.uuid4().hex[:8]}")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="Extraction Progress Tender")
        session.add(tender)
        await session.flush()
        await session.commit()
        return org.id, tender.id


def _docx(*paragraphs: str) -> bytes:
    document = docx.Document()
    for paragraph in paragraphs:
        document.add_paragraph(paragraph)
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


async def _upload(org_id: uuid.UUID, tender_id: uuid.UUID, filename: str, text: str) -> uuid.UUID:
    document, _ = await document_service.create_document(
        tender_id=tender_id,
        organization_id=org_id,
        actor_user_id=uuid.uuid4(),
        filename=filename,
        content=_docx(text),
        mime_type=_DOCX,
    )
    await parse_and_embed_document(str(document.id))
    return document.id


async def _documents(org_id: uuid.UUID, tender_id: uuid.UUID, count: int) -> list[uuid.UUID]:
    # One short document each: a batch never spans two documents, so the
    # extraction makes exactly `count` calls.
    return [
        await _upload(org_id, tender_id, f"volume_{n}.docx", f"Volume {n}: the bidder must comply.")
        for n in range(1, count + 1)
    ]


async def _run_row(tender_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=tender_id, prompt_bundle_version="test", model_config={}
        )
        await uow.commit()
        return run.id


def _state(tender_id: uuid.UUID, run_id: uuid.UUID) -> dict:
    return {
        "tender_id": str(tender_id),
        "organization_id": str(uuid.uuid4()),
        "workflow_run_id": str(run_id),
        "langgraph_thread_id": str(run_id),
        "status": "extracting_requirements",
        "plan_version": 0,
        "active_gate_id": None,
        "revision_count": 0,
        "max_revisions": 2,
        "retry_budget_remaining": 10,
        "dispatch_task_ids": [],
        "completed_task_ids": [],
        "failed_task_ids": [],
        "unverified_requirement_ids": [],
        "open_critical_finding_ids": [],
        "changed_knowledge_item_ids": [],
        "readiness_report_id": None,
        "graph_projection_version": None,
        "degraded_stages": [],
    }


async def _task(run_id: uuid.UUID) -> WorkflowTask:
    async with UnitOfWork() as uow:
        task = await uow.workflow.get_task_by_key(run_id, f"requirement_extraction:{run_id}")
    assert task is not None
    return task


@dataclass
class _Watching(FakeLLMClient):
    """Reads the extraction task at every model call, before answering.
    `fail_at` raises the given exception at that call (1-based) instead."""

    run_id: uuid.UUID | None = None
    seen: list[tuple[str, int | None, int | None, str]] = field(default_factory=list)
    fail_at: tuple[int, BaseException] | None = None

    async def complete_structured(self, **kwargs):  # type: ignore[override]
        assert self.run_id is not None
        task = await _task(self.run_id)
        self.seen.append(
            (kwargs["agent_name"], task.progress_done, task.progress_total, task.status)
        )
        if self.fail_at is not None and self.fail_at[0] == len(self.seen):
            raise self.fail_at[1]
        return await super().complete_structured(**kwargs)


def _watching(run_id: uuid.UUID, *outputs: ExtractionOutput, fail_at=None) -> _Watching:
    client = _Watching(run_id=run_id, fail_at=fail_at)
    client.script(_EXTRACTION, ExtractionOutput, list(outputs))
    client.set_fallback(_EXTRACTION, ExtractionOutput, ExtractionOutput())
    return client


async def _attempt(monkeypatch, tender_id: uuid.UUID, run_id: uuid.UUID, client) -> None:
    monkeypatch.setattr(
        requirement_extraction, "_build_llm_client", lambda _organization_id: client
    )
    await requirement_extraction_node(_state(tender_id, run_id))


def _mandatory(ref: str) -> ExtractionOutput:
    return ExtractionOutput(
        requirements=[
            ExtractedRequirement(
                requirement_text="The bidder must comply with every volume.",
                category="technical",
                mandatory=True,
                source_chunk_ref=ref,
                confidence=0.9,
            )
        ]
    )


def _never_down(seen: list[tuple[str, int | None, int | None, str]]) -> bool:
    done = [row[1] or 0 for row in seen]
    return done == sorted(done)


async def test_progress_counts_each_batch_while_the_next_runs(monkeypatch):
    org_id, tender_id = await _bid()
    await _documents(org_id, tender_id, 3)
    run_id = await _run_row(tender_id)
    empty = ExtractionOutput()
    # The third batch holds the third chunk: a mandatory requirement there
    # is verified after the last batch.
    client = _watching(run_id, empty, empty, _mandatory("chunk_3"))
    client.script(
        _VERIFICATION,
        VerificationOutput,
        [
            VerificationOutput(
                supported_by_source=True,
                mandatory_language_supported=True,
                verification_confidence=0.9,
                reasoning_summary="The source states it.",
            )
        ],
    )

    await _attempt(monkeypatch, tender_id, run_id, client)

    assert client.seen == [
        (_EXTRACTION, 0, 3, "running"),
        (_EXTRACTION, 1, 3, "running"),
        (_EXTRACTION, 2, 3, "running"),
        # The mandatory checks: every batch answered, the task still running.
        (_VERIFICATION, 3, 3, "running"),
    ]
    task = await _task(run_id)
    assert (task.progress_done, task.progress_total, task.status) == (3, 3, "completed")


async def test_a_bid_with_nothing_to_read_reads_zero_of_zero(monkeypatch):
    _org_id, tender_id = await _bid()
    run_id = await _run_row(tender_id)

    await _attempt(monkeypatch, tender_id, run_id, _watching(run_id))

    task = await _task(run_id)
    assert (task.progress_done, task.progress_total, task.status) == (0, 0, "completed")


@pytest.mark.parametrize(
    ("failure", "left_as", "error_code"),
    [
        # A batch's answer and its one repair both unreadable.
        ("malformed", "failed", "MalformedOutputError"),
        # RQ's timeout landing inside the node (plan item 123a's recovery
        # then schedules the retry).
        (JobTimeoutException("job timed out"), "failed", "JobTimeoutException"),
        # A kill the node never sees: the task is left running (PR 42).
        (asyncio.CancelledError(), "running", None),
    ],
    ids=["malformed", "job-timeout", "killed"],
)
async def test_a_retry_counts_on_from_where_the_failure_left_it(
    monkeypatch, failure, left_as, error_code
):
    org_id, tender_id = await _bid()
    await _documents(org_id, tender_id, 4)
    run_id = await _run_row(tender_id)
    empty = ExtractionOutput()
    if failure == "malformed":
        first = _watching(run_id, empty, empty)
        first.script_malformed(_EXTRACTION, ExtractionOutput)
        first.script_malformed(_EXTRACTION, ExtractionOutput)
        expected: type[BaseException] = MalformedOutputError
    else:
        first = _watching(run_id, fail_at=(3, failure))
        expected = type(failure)

    with pytest.raises(expected):
        await _attempt(monkeypatch, tender_id, run_id, first)
    task = await _task(run_id)
    assert (task.progress_done, task.progress_total) == (2, 4)
    assert (task.status, task.error_code) == (left_as, error_code)

    retry = _watching(run_id)
    await _attempt(monkeypatch, tender_id, run_id, retry)

    # Batches 1 and 2 are answered again (from the answer cache, live) and
    # the count stays at 2 until batch 3 is answered.
    assert [row[1:3] for row in retry.seen] == [(2, 4), (2, 4), (2, 4), (3, 4)]
    assert _never_down(first.seen + retry.seen)
    task = await _task(run_id)
    assert (task.progress_done, task.progress_total, task.status) == (4, 4, "completed")


async def _progress(task_id: uuid.UUID) -> tuple[int | None, int | None]:
    async with UnitOfWork() as uow:
        task = await uow.session.get(WorkflowTask, task_id)
        assert task is not None
        await uow.session.refresh(task)
        return task.progress_done, task.progress_total


async def _write(method: str, task_id: uuid.UUID, *args) -> None:
    async with UnitOfWork() as uow:
        await getattr(uow.workflow, method)(task_id, *args)
        await uow.commit()


async def test_the_repositorys_counts_only_go_up_and_finish_at_the_total():
    # The cases the node's own runs never reach: a later plan with fewer
    # parts, a position past the total, and a completion before the last
    # part was counted.
    _org_id, tender_id = await _bid()
    run_id = await _run_row(tender_id)
    async with UnitOfWork() as uow:
        task = await uow.workflow.create_task(
            workflow_run_id=run_id,
            task_key=f"requirement_extraction:{run_id}",
            task_type="requirement_extraction",
            assigned_agent="requirements",
            priority=10,
            input_refs={},
        )
        await uow.workflow.mark_task_running(task.id)
        await uow.commit()

    await _write("record_part_done", task.id, 1)
    assert await _progress(task.id) == (None, None), "nothing counted before a plan"
    await _write("plan_task_progress", task.id, 4)
    assert await _progress(task.id) == (0, 4)
    await _write("record_part_done", task.id, 3)
    await _write("plan_task_progress", task.id, 2)
    assert await _progress(task.id) == (3, 4), "a smaller plan lowers neither number"
    await _write("record_part_done", task.id, 1)
    assert await _progress(task.id) == (3, 4), "an earlier part again moves nothing"
    await _write("record_part_done", task.id, 9)
    assert await _progress(task.id) == (4, 4), "never past the total"

    await _write("plan_task_progress", task.id, 6)
    await _write("finish_task_progress", task.id)
    assert await _progress(task.id) == (6, 6), "a completion counts every part done"


async def test_a_task_that_stopped_running_keeps_its_count():
    # A task no longer running (failed here; a cancel moves it on too): a
    # batch answered after that, by a call already under way, must not
    # count, and nothing completes it.
    _org_id, tender_id = await _bid()
    run_id = await _run_row(tender_id)
    async with UnitOfWork() as uow:
        task = await uow.workflow.create_task(
            workflow_run_id=run_id,
            task_key=f"requirement_extraction:{run_id}",
            task_type="requirement_extraction",
            assigned_agent="requirements",
            priority=10,
            input_refs={},
        )
        await uow.workflow.mark_task_running(task.id)
        await uow.workflow.plan_task_progress(task.id, 3)
        await uow.workflow.record_part_done(task.id, 1)
        await uow.workflow.mark_task_failed(task.id, error_code="KeyError")
        await uow.commit()

    await _write("record_part_done", task.id, 2)
    await _write("finish_task_progress", task.id)

    assert await _progress(task.id) == (1, 3)


async def test_a_retry_reads_the_documents_the_first_attempt_froze(monkeypatch):
    org_id, tender_id = await _bid()
    read = await _documents(org_id, tender_id, 2)
    run_id = await _run_row(tender_id)
    first = _watching(run_id, ExtractionOutput())
    first.script_malformed(_EXTRACTION, ExtractionOutput)
    first.script_malformed(_EXTRACTION, ExtractionOutput)
    with pytest.raises(MalformedOutputError):
        await _attempt(monkeypatch, tender_id, run_id, first)
    task = await _task(run_id)
    assert sorted(task.input_refs["document_ids"]) == sorted(str(d) for d in read)

    # Parsed between the two attempts. Its id may sort before the others:
    # read, it would shift every chunk label and change every prompt.
    late = await _upload(org_id, tender_id, "amendment_1.docx", "The bidder must sign the pact.")
    retry = _watching(run_id)
    await _attempt(monkeypatch, tender_id, run_id, retry)

    assert [row[1:3] for row in retry.seen] == [(1, 2), (1, 2)], "still two batches"
    assert retry.calls[0]["user_prompt"] == first.calls[0]["user_prompt"], "the same prompt"
    task = await _task(run_id)
    assert (task.progress_done, task.progress_total, task.status) == (2, 2, "completed")
    result = await readiness_service.evaluate_readiness(tender_id)
    unread = [
        b["target_id"]
        for b in result.blockers
        if b["category"] == readiness_service.DOCUMENT_NOT_EXTRACTED
    ]
    assert unread == [str(late)], "readiness names the document this run did not read"
