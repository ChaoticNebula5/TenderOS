import logging
import uuid
from typing import Literal

from tenderos_backend.agents.llm.client import (
    LLMClient,
    LLMError,
    LLMResult,
    call_with_repair,
    trace_measurements,
)
from tenderos_backend.agents.prompts.loader import bundle_version, load_prompt
from tenderos_backend.agents.prompts.untrusted_content import wrap_untrusted_content
from tenderos_backend.agents.schemas.requirements import VerificationOutput
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services.requirement_service import RequirementNotFoundError

_AGENT_NAME = "requirement_verification"

logger = logging.getLogger(__name__)


async def _write_trace(
    *,
    tender_id: uuid.UUID,
    workflow_run_id: uuid.UUID | None,
    task_id: uuid.UUID | None,
    model: str,
    status: str,
    outcome: LLMResult[VerificationOutput] | LLMError | None = None,
    error_code: str | None = None,
    requirement_id: uuid.UUID | None = None,
    operation_id: uuid.UUID | None = None,
) -> None:
    async with UnitOfWork() as uow:
        await uow.agent_traces.create(
            tender_id=tender_id,
            workflow_run_id=workflow_run_id,
            task_id=task_id,
            agent_name=_AGENT_NAME,
            model=model,
            prompt_version=bundle_version(),
            **trace_measurements(outcome),
            status=status,
            error_code=error_code,
            # Which requirement this check was for, and the operation that
            # asked for it (none for the extraction's own pass, which is the
            # run's). Never the wording, the page or the model's sentence.
            operation_id=operation_id,
            input_refs=(
                {"requirement_id": str(requirement_id)} if requirement_id is not None else None
            ),
        )
        await uow.commit()


async def verify_requirement(
    client: LLMClient,
    model: str,
    requirement_text: str,
    source_chunk_text: str,
    tender_id: uuid.UUID,
    workflow_run_id: uuid.UUID | None = None,
    task_id: uuid.UUID | None = None,
    requirement_id: uuid.UUID | None = None,
    operation_id: uuid.UUID | None = None,
) -> VerificationOutput:
    """The narrow extract-then-verify call (Build Guide 10.4) - one
    requirement, one source chunk, one call. Never asked to echo
    requirement_id back (E1: no fabricated IDs) since the caller already
    knows it.
    """
    system_prompt = load_prompt("requirement_verification")
    # B15: both are tender-document-sourced text.
    user_prompt = (
        f"Extracted requirement:\n{wrap_untrusted_content('requirement', requirement_text)}\n\n"
        f"Source chunk text:\n{wrap_untrusted_content('source_chunk', source_chunk_text)}"
    )
    try:
        llm_result = await call_with_repair(
            client,
            agent_name=_AGENT_NAME,
            model=model,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            response_schema=VerificationOutput,
        )
    except LLMError as exc:
        await _write_trace(
            tender_id=tender_id,
            workflow_run_id=workflow_run_id,
            task_id=task_id,
            model=model,
            status="failed",
            outcome=exc,
            error_code=type(exc).__name__,
            requirement_id=requirement_id,
            operation_id=operation_id,
        )
        raise

    await _write_trace(
        tender_id=tender_id,
        workflow_run_id=workflow_run_id,
        task_id=task_id,
        model=model,
        status="completed",
        outcome=llm_result,
        requirement_id=requirement_id,
        operation_id=operation_id,
    )
    return llm_result.parsed


async def verify_and_persist(
    client: LLMClient,
    model: str,
    requirement_id: uuid.UUID,
    tender_id: uuid.UUID,
    workflow_run_id: uuid.UUID | None = None,
    task_id: uuid.UUID | None = None,
    operation_id: uuid.UUID | None = None,
) -> Literal["written", "text_changed", "source_moved"]:
    """Shared by two callers: the extraction node's automatic pass over
    every mandatory requirement, and the requirement_check operation
    (apps/worker jobs/operations.py). Both need the same load -> call ->
    persist sequence, so it lives here once rather than twice.

    Returns whether the answer was written, or why it was not: the wording,
    or the page it is read from, changed while the model judged. The
    extraction has nothing to do with that; the operation fails by name, so
    the person who asked is not shown a success. Raises
    RequirementNotFoundError when the requirement is gone.
    """
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.get(requirement_id)
        if requirement is None:
            raise RequirementNotFoundError()
        chunk = await uow.documents.get_chunk(requirement.source_chunk_id)
        if chunk is None:
            raise RequirementNotFoundError()
        requirement_text = requirement.requirement_text
        chunk_id = chunk.id
        chunk_text = chunk.chunk_text

    output = await verify_requirement(
        client,
        model,
        requirement_text,
        chunk_text,
        tender_id,
        workflow_run_id,
        task_id,
        requirement_id=requirement_id,
        operation_id=operation_id,
    )

    async with UnitOfWork() as uow:
        # Plan item 59, fix 6: written only on the text judged above, and
        # (migration 066) only while it is still read from the page judged
        # above. A person's edit, or the next extraction moving the source,
        # that committed during the model call refuses it: no write, no bump,
        # one INFO line (the trace above still records the call). Q5 (PR 21):
        # on the judged text the check time is written with every verdict,
        # the same one included. Lock order: the requirement row (its locked
        # read), then the tender (the bump). The model's sentence may quote
        # the page: it goes to this one write and into no log line.
        written = await uow.requirements.set_verdict_for_text(
            requirement_id,
            judged_text=requirement_text,
            judged_chunk_id=chunk_id,
            supported_by_source=output.supported_by_source,
            mandatory_language_supported=output.mandatory_language_supported,
            reasoning=output.reasoning_summary,
        )
        if written.outcome == "not_found":
            raise RequirementNotFoundError()
        if written.outcome in ("text_changed", "source_moved"):
            logger.info(
                "verification of requirement %s not written: its %s changed while it was judged",
                requirement_id,
                "text" if written.outcome == "text_changed" else "source",
            )
        # verified is on the graph's Requirement node (plan item 95); its
        # check time is not, so a same-verdict re-check does not bump. In a
        # run this happens in the extraction node, before project_graph; from
        # a check a person asked for it can happen any time after.
        if written.outcome == "changed" and written.tender_id is not None:
            await uow.tenders.bump_state_version(written.tender_id)
        await uow.commit()

    if written.outcome == "text_changed" or written.outcome == "source_moved":
        return written.outcome
    return "written"
