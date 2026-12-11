import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Protocol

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
from tenderos_backend.agents.requirements.batch import ExtractionBatch, build_batches
from tenderos_backend.agents.requirements.mandatory_classifier import (
    MandatoryClassification,
    classify_mandatory_language,
)
from tenderos_backend.agents.schemas.requirements import ExtractionOutput
from tenderos_backend.db.models.document import DocumentChunk
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services.requirement_service import (
    ClarificationDraft,
    RequirementDraft,
    SubmissionItemDraft,
)

logger = logging.getLogger(__name__)

_AGENT_NAME = "requirement_extraction"


class ExtractionProgress(Protocol):
    """PR 51: told how many batches there are before the first call, then
    each batch's position (1-based) once its answer and trace are written.
    The workflow node's records them on its task; the eval scripts pass
    none. Each call commits on its own, so a screen sees it while the next
    batch runs."""

    async def planned(self, total: int) -> None: ...

    async def batch_done(self, position: int) -> None: ...


@dataclass
class ExtractionResult:
    requirements: list[RequirementDraft] = field(default_factory=list)
    submission_items: list[SubmissionItemDraft] = field(default_factory=list)
    clarifications: list[ClarificationDraft] = field(default_factory=list)


@dataclass(frozen=True)
class ExtractionSendBack:
    """PR 59 (B10, D9): a Requirements send-back pass. `note` is the
    reviewer's, fenced in every batch's user prompt. `existing_by_chunk`
    holds, for each chunk, the wording of every requirement of the bid that
    cites it (rejected ones too: a requirement a person rejected is not
    "missed"), shown to the model as already extracted."""

    note: str
    existing_by_chunk: dict[uuid.UUID, list[str]]


# The label of the block that lists what was already extracted; the
# addendum (requirement_extraction_missed.md) names it.
ALREADY_EXTRACTED_LABEL = "already_extracted"


def _render_batch_prompt(batch: ExtractionBatch) -> str:
    # B15: ref.text is raw text from an uploaded tender document - the
    # single most directly attacker-reachable content in this whole
    # pipeline (a bidder never controls resumes/knowledge-base content,
    # but the buyer's own RFP is exactly what this function batches). Routed
    # through wrap_untrusted_content instead of the old bare
    # f"[{label}]\n{text}" interpolation - see that module's own docstring.
    return "\n\n".join(wrap_untrusted_content(ref.label, ref.text) for ref in batch.chunk_refs)


def _render_send_back_prompt(batch: ExtractionBatch, send_back: ExtractionSendBack) -> str:
    """PR 59: a send-back batch's user prompt: the fenced note, then this
    batch's requirements already extracted (one per line, after the label of
    the chunk it came from), then the chunks exactly as the first pass shows
    them. The list is fenced as untrusted: a requirement's wording came from
    the document, or from a person's edit."""
    lines = [
        f"[{ref.label}] {text}"
        for ref in batch.chunk_refs
        for text in send_back.existing_by_chunk.get(ref.chunk_id, [])
    ]
    already = wrap_untrusted_content(ALREADY_EXTRACTED_LABEL, "\n".join(lines) or "(none)")
    return "\n\n".join([wrap_reviewer_note(send_back.note), already, _render_batch_prompt(batch)])


def send_back_system_prompt() -> str:
    """PR 59: a Requirements send-back's system prompt: the extraction
    prompt, the second-pass addendum, then the reviewer fragment. The first
    pass sends the extraction prompt alone."""
    base = load_prompt("requirement_extraction")
    return reviewer_note_system_prompt(f"{base}\n\n{load_prompt('requirement_extraction_missed')}")


def _resolve_mandatory(llm_mandatory: bool, classification: MandatoryClassification) -> bool:
    # The classifier's verdict wins when it reached one (Build Guide Part J
    # names it as its own build item, a real second signal - not just an
    # advisory cross-check); when it can't reach one (ambiguous=True), the
    # LLM's own contextual judgment is the only signal available, so that's
    # what's used. This combination lives here, not inside the classifier or
    # the schema, because it's specifically about how the two independent
    # signals get reconciled into one persisted value - the classifier itself
    # stays a pure text->verdict function with no knowledge this combining
    # step even exists.
    if classification.ambiguous:
        return llm_mandatory
    return classification.mandatory


async def _write_trace(
    *,
    tender_id: uuid.UUID,
    workflow_run_id: uuid.UUID | None,
    task_id: uuid.UUID | None,
    model: str,
    status: str,
    outcome: LLMResult[ExtractionOutput] | LLMError | None = None,
    error_code: str | None = None,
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
        )
        await uow.commit()


async def extract_requirements(
    client: LLMClient,
    model: str,
    chunks: list[DocumentChunk],
    tender_id: uuid.UUID,
    workflow_run_id: uuid.UUID | None = None,
    task_id: uuid.UUID | None = None,
    progress: ExtractionProgress | None = None,
    send_back: ExtractionSendBack | None = None,
    before_each_call: Callable[[], Awaitable[None]] | None = None,
) -> ExtractionResult:
    """Called once by orchestration/nodes/requirement.py's real extraction
    node - one LLM call per ExtractionBatch (agents/requirements/batch.py),
    never one call per document or per tender. Every call, success or
    failure, gets one agent_traces row (E1).

    PR 51: `progress` hears the batch count first, then each batch as it is
    answered, in order. Batches are answered one at a time, so the batches
    done are always a prefix: 1 to k.

    PR 59 (D9): with `send_back`, a second pass over the same batches: each
    asks for the requirements missed, with the note and what was already
    extracted from its chunks. Its submission items and clarifications are
    dropped: the pass looks for requirements only, and the first pass's are
    stored already. Without it, every prompt is the first pass's, byte for
    byte.

    PR 59 (D15): `before_each_call` is awaited before each batch's call. The
    node passes its run check, which raises when the run has ended, so no
    batch after a cancel is paid for; whatever it raises passes through.
    """
    system_prompt = (
        load_prompt("requirement_extraction") if send_back is None else send_back_system_prompt()
    )
    batches = build_batches(chunks)
    result = ExtractionResult()
    if progress is not None:
        await progress.planned(len(batches))

    for position, batch in enumerate(batches, start=1):
        user_prompt = (
            _render_batch_prompt(batch)
            if send_back is None
            else _render_send_back_prompt(batch, send_back)
        )
        if before_each_call is not None:
            await before_each_call()
        try:
            llm_result = await call_with_repair(
                client,
                agent_name=_AGENT_NAME,
                model=model,
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                response_schema=ExtractionOutput,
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
            )
            raise

        await _write_trace(
            tender_id=tender_id,
            workflow_run_id=workflow_run_id,
            task_id=task_id,
            model=model,
            status="completed",
            outcome=llm_result,
        )
        if progress is not None:
            await progress.batch_done(position)

        for item in llm_result.parsed.requirements:
            ref = batch.resolve(item.source_chunk_ref)
            if ref is None:
                # A fabricated/mistyped label from the model - dropping this
                # one item costs recall on this specific requirement, but
                # failing the whole batch over it would cost recall on every
                # other, correctly-labeled item in the same batch. Logged,
                # not silent.
                logger.warning(
                    "extraction: unresolvable source_chunk_ref %r, dropping item",
                    item.source_chunk_ref,
                )
                continue
            classification = classify_mandatory_language(item.requirement_text)
            result.requirements.append(
                RequirementDraft(
                    requirement_text=item.requirement_text,
                    category=item.category,
                    mandatory=_resolve_mandatory(item.mandatory, classification),
                    source_chunk_id=ref.chunk_id,
                    document_id=ref.document_id,
                    confidence=item.confidence,
                )
            )

        if send_back is not None:
            continue
        for sub_item in llm_result.parsed.submission_items:
            sub_ref = (
                batch.resolve(sub_item.source_chunk_ref) if sub_item.source_chunk_ref else None
            )
            result.submission_items.append(
                SubmissionItemDraft(
                    name=sub_item.name,
                    mandatory=sub_item.mandatory,
                    source_chunk_id=sub_ref.chunk_id if sub_ref else None,
                )
            )

        for clarification in llm_result.parsed.clarifications:
            result.clarifications.append(
                ClarificationDraft(
                    question=clarification.question,
                    reason=clarification.reason,
                )
            )

    return result
