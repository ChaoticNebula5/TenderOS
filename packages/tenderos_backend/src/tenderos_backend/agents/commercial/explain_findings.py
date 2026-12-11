import uuid

from tenderos_backend.agents.llm.client import (
    LLMClient,
    LLMError,
    LLMResult,
    call_with_repair,
    trace_measurements,
)
from tenderos_backend.agents.prompts.loader import bundle_version, load_prompt
from tenderos_backend.agents.prompts.untrusted_content import (
    reviewer_note_system_prompt,
    wrap_reviewer_note,
    wrap_untrusted_content,
)
from tenderos_backend.agents.schemas.commercial import FindingExplanation
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services.pricing_checks import PricingFindingDraft

_AGENT_NAME = "commercial_explanation"


def _render_finding(finding: PricingFindingDraft) -> str:
    lines = [
        f"Finding type: {finding.finding_type}",
        f"Cells involved: {', '.join(finding.cell_refs)}",
    ]
    if finding.expected_value is not None:
        lines.append("Expected value: known, computed deterministically")
    if finding.actual_value is not None:
        lines.append("Actual value: known, read directly from the workbook")
    if finding.delta is not None:
        lines.append("A non-zero difference exists between the two")
    # B15: finding.note embeds row.description verbatim in at least one
    # code path (pricing_checks.py's "{row.description!r} has no unit cost
    # recorded.") - row.description is a free-text cell read directly from
    # the uploaded pricing workbook, not a code-only string like the lines
    # around it.
    lines.append(f"Note: {wrap_untrusted_content('finding_note', finding.note)}")
    lines.append(f"Suggested default severity: {finding.default_severity}")
    return "\n".join(lines)


async def _write_trace(
    *,
    tender_id: uuid.UUID,
    workflow_run_id: uuid.UUID | None,
    task_id: uuid.UUID | None,
    operation_id: uuid.UUID | None = None,
    model: str,
    status: str,
    outcome: LLMResult[FindingExplanation] | LLMError | None = None,
    error_code: str | None = None,
) -> None:
    async with UnitOfWork() as uow:
        await uow.agent_traces.create(
            tender_id=tender_id,
            workflow_run_id=workflow_run_id,
            task_id=task_id,
            operation_id=operation_id,
            agent_name=_AGENT_NAME,
            model=model,
            prompt_version=bundle_version(),
            **trace_measurements(outcome),
            status=status,
            error_code=error_code,
        )
        await uow.commit()


async def explain_finding(
    client: LLMClient,
    model: str,
    finding: PricingFindingDraft,
    tender_id: uuid.UUID,
    workflow_run_id: uuid.UUID | None = None,
    task_id: uuid.UUID | None = None,
    operation_id: uuid.UUID | None = None,
    reviewer_note: str | None = None,
) -> FindingExplanation:
    """E6's explanation call - one deterministic finding, one call, mirrors
    propose_compliance/score_candidate's one-call-per-target shape. Note
    that _render_finding deliberately never puts the actual numbers into
    the prompt text itself, only says a value "is known" - the model
    couldn't invent expected_value/actual_value/delta even if it tried,
    since it never has them to paraphrase. commercial_service.py combines
    this output with the PricingFindingDraft it was generated from when
    persisting - this function does not touch the database.

    PR 59 (B10, D12): `reviewer_note`, on a Pricing send-back, is fenced at
    the top of the user prompt and the system prompt gains the reviewer
    fragment. Only a finding that is new on the send-back pass gets here: a
    stored finding is reused by fingerprint one layer up and is never
    explained again. Without a note, both prompts are the first pass's,
    byte for byte.
    """
    system_prompt = load_prompt(_AGENT_NAME)
    user_prompt = _render_finding(finding)
    if reviewer_note is not None:
        system_prompt = reviewer_note_system_prompt(system_prompt)
        user_prompt = f"{wrap_reviewer_note(reviewer_note)}\n\n{user_prompt}"
    try:
        llm_result = await call_with_repair(
            client,
            agent_name=_AGENT_NAME,
            model=model,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            response_schema=FindingExplanation,
        )
    except LLMError as exc:
        await _write_trace(
            tender_id=tender_id,
            workflow_run_id=workflow_run_id,
            task_id=task_id,
            operation_id=operation_id,
            model=model,
            status="failed",
            outcome=exc,
            error_code=type(exc).__name__,
        )
        raise

    await _write_trace(
        tender_id=tender_id,
        workflow_run_id=workflow_run_id,
        task_id=task_id,
        operation_id=operation_id,
        model=model,
        status="completed",
        outcome=llm_result,
    )
    return llm_result.parsed
