import uuid
from dataclasses import dataclass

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
from tenderos_backend.agents.schemas.proposal import (
    PositionedClaimDraft,
    ProposalSectionAnswer,
    ProposalSectionDraft,
)
from tenderos_backend.db.unit_of_work import UnitOfWork

_AGENT_NAME = "proposal_drafting"

# PR 58 (B9): how section_draft_from_answer joins an answer's sentences.
_SENTENCE_GAP = " "
_PARAGRAPH_BREAK = "\n\n"

# PR 58 (D3): the prompt bundles ProposalSectionAnswer was written for. The
# prompt describes the answer's shape, so a later bundle bump without a
# matching change here must fail before any call, not pair a prompt with a
# schema it does not describe. tests/unit/test_drafting_answer.py pins that
# bundle.yaml's version is in this tuple. PR 59: v3 holds v2's drafting
# prompt byte for byte (tests/unit/test_prompt_bundle_v3.py), so the schema
# still matches it. PR 62: v4's drafting prompt adds one rule on naming the
# team and asks for the same answer schema (tests/unit/test_prompt_bundle_v4.py).
ANSWER_SCHEMA_BUNDLES: tuple[str, ...] = ("v2", "v3", "v4")


class PromptBundleMismatchError(RuntimeError):
    """The live prompt bundle is not one the drafting answer schema was
    written for: a configuration error, raised before any call."""


@dataclass(frozen=True)
class GroundedFactRef:
    """One already-approved fact offered to the drafting call, labeled the
    same way EvidenceCandidateRef/RequirementRef already are elsewhere - the
    model only ever sees `label` and `excerpt`, never the real UUID behind
    it. `kind` distinguishes the three ref lists a claim can cite
    (requirement / evidence / employee) so _format_facts can group them
    under the headings proposal_drafting.md's own prompt describes.
    """

    label: str
    kind: str  # "requirement" | "evidence" | "employee"
    excerpt: str


def _fact_input_refs(facts: list[GroundedFactRef]) -> dict:
    """B16: the fact set as OFFERED to drafting, not just what a claim
    cited - the drafting-stage half of the same instrumentation added to
    propose.py's _candidate_input_refs (same pass, same reason: this
    project's own citation-correctness investigation, B9/B12, could never
    tell "nothing was offered" apart from "something was offered and not
    cited" because only the cited side was ever recorded). No f.excerpt -
    same document-content-out-of-logs reasoning as propose.py's own
    version of this function.
    """
    return {
        "fact_count": len(facts),
        "facts": [{"label": f.label, "kind": f.kind} for f in facts],
    }


def _draft_output_refs(draft: ProposalSectionDraft) -> dict:
    """What claims in this section actually cited, deduped across claims -
    per-claim detail already survives in the persisted proposal_claims
    rows once proposal_service.py materializes them; this trace only needs
    "was anything from the offered fact set cited at all," paired against
    _fact_input_refs above.
    """
    return {
        "claim_count": len(draft.claims),
        "factual_claim_count": sum(1 for c in draft.claims if c.is_factual),
        "cited_evidence_labels": sorted({label for c in draft.claims for label in c.evidence_refs}),
        "cited_requirement_labels": sorted(
            {label for c in draft.claims for label in c.requirement_refs}
        ),
        "cited_employee_labels": sorted({label for c in draft.claims for label in c.employee_refs}),
    }


async def _write_trace(
    *,
    tender_id: uuid.UUID,
    workflow_run_id: uuid.UUID | None,
    task_id: uuid.UUID | None,
    operation_id: uuid.UUID | None = None,
    model: str,
    status: str,
    facts: list[GroundedFactRef],
    outcome: LLMResult[ProposalSectionAnswer] | LLMError | None = None,
    output_refs: dict | None = None,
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
            input_refs=_fact_input_refs(facts),
            output_refs=output_refs or {},
            **trace_measurements(outcome),
            status=status,
            error_code=error_code,
        )
        await uow.commit()


def _format_facts(facts: list[GroundedFactRef]) -> str:
    if not facts:
        return "(no approved facts are available to ground this section)"
    lines = []
    for f in facts:
        # B15: f.excerpt is document/knowledge-base-sourced (a requirement,
        # an evidence excerpt, or an employee profile field).
        lines.append(f"- {f.label} [{f.kind}]: {wrap_untrusted_content(f.label, f.excerpt)}")
    return "\n".join(lines)


def build_user_prompt(
    section_name: str, section_guidance: str, facts: list[GroundedFactRef]
) -> str:
    """The drafting call's user message. Its own function (PR 58) so the
    drafting eval sends exactly the message production sends: the answer
    cache keys on it, and an eval of a different message would measure a
    different call."""
    facts_text = _format_facts(facts)
    return f"SECTION: {section_name}\n{section_guidance}\n\nAVAILABLE FACTS:\n{facts_text}"


def normalise_sentence_text(text: str) -> str:
    """PR 58 (B9): one sentence's text as it goes into the section.

    Leading and trailing whitespace go, and every run of whitespace inside,
    a newline included, becomes one space: a paragraph break comes only from
    starts_paragraph, never from the model's text. str.split() splits on
    Unicode whitespace, so a no-break space becomes a space too. ZWJ and ZWNJ
    are not whitespace and are kept (Indian scripts use them inside words).
    """
    return " ".join(text.split())


def section_draft_from_answer(answer: ProposalSectionAnswer) -> ProposalSectionDraft:
    """PR 58 (B9): the section's content, joined from the answer's
    sentences, and one claim per sentence placed where its sentence landed.

    Sentences are joined with one space, or with a blank line before a
    sentence that starts a paragraph; the first sentence never has a break
    before it. A sentence that is empty once normalised is dropped: it can
    assert nothing a reader could read, and refusing the answer would cost
    the whole section (call_with_repair repairs once, then fails the task).
    section_answer_counts reports how many were dropped.

    Each claim's span is in code points (len of a Python str), so
    content[span_start:span_end] is its claim_text by construction.
    """
    parts: list[str] = []
    claims: list[PositionedClaimDraft] = []
    length = 0
    for sentence in answer.sentences:
        text = normalise_sentence_text(sentence.text)
        if not text:
            continue
        if parts:
            gap = _PARAGRAPH_BREAK if sentence.starts_paragraph else _SENTENCE_GAP
            parts.append(gap)
            length += len(gap)
        start = length
        parts.append(text)
        length += len(text)
        claims.append(
            PositionedClaimDraft(
                claim_text=text,
                claim_type=sentence.claim_type,
                is_factual=sentence.is_factual,
                claim_kind=sentence.claim_kind,
                requirement_refs=list(sentence.requirement_refs),
                evidence_refs=list(sentence.evidence_refs),
                employee_refs=list(sentence.employee_refs),
                span_start=start,
                span_end=length,
            )
        )
    return ProposalSectionDraft(content="".join(parts), claims=claims)


def section_answer_counts(answer: ProposalSectionAnswer) -> dict[str, int]:
    """PR 58 (B9): what the conversion did with an answer, for the drafting
    trace (from build step 3) and the eval: how many sentences the model
    wrote and how many were dropped as empty."""
    dropped = sum(1 for s in answer.sentences if not normalise_sentence_text(s.text))
    return {"sentence_count": len(answer.sentences), "empty_sentences_dropped": dropped}


async def draft_section(
    client: LLMClient,
    model: str,
    section_name: str,
    section_guidance: str,
    facts: list[GroundedFactRef],
    tender_id: uuid.UUID,
    workflow_run_id: uuid.UUID | None = None,
    task_id: uuid.UUID | None = None,
    operation_id: uuid.UUID | None = None,
    reviewer_note: str | None = None,
) -> ProposalSectionDraft:
    """E7's proposal-drafting call - one section, its own narrow grounded
    fact bundle, one call. Returns the LLM's raw draft unmodified; it does
    not decide grounding_status or persist anything - that split mirrors
    propose_compliance's own division of labor, kept for the same reason
    (a thin, swappable-provider layer here, invariant enforcement one layer
    up in proposal_service.py).

    PR 58: the model answers ProposalSectionAnswer, a list of sentences, and
    section_draft_from_answer joins them into the content, each claim a
    PositionedClaimDraft at its sentence's place. Refuses, before any call,
    a prompt bundle the answer schema was not written for.

    PR 59 (B10, D13): `reviewer_note`, on a Final check send-back, is fenced
    at the top of the user prompt and the system prompt gains the reviewer
    fragment. Without a note, both prompts are the first pass's (and
    build_user_prompt's, which the drafting eval sends), byte for byte.
    """
    live_bundle = bundle_version()
    if live_bundle not in ANSWER_SCHEMA_BUNDLES:
        raise PromptBundleMismatchError(
            f"prompt bundle {live_bundle!r} is not one the drafting answer schema was "
            f"written for {ANSWER_SCHEMA_BUNDLES!r}"
        )
    system_prompt = load_prompt(_AGENT_NAME)
    user_prompt = build_user_prompt(section_name, section_guidance, facts)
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
            response_schema=ProposalSectionAnswer,
        )
    except LLMError as exc:
        await _write_trace(
            tender_id=tender_id,
            workflow_run_id=workflow_run_id,
            task_id=task_id,
            operation_id=operation_id,
            model=model,
            status="failed",
            facts=facts,
            outcome=exc,
            error_code=type(exc).__name__,
        )
        raise

    draft = section_draft_from_answer(llm_result.parsed)
    await _write_trace(
        tender_id=tender_id,
        workflow_run_id=workflow_run_id,
        task_id=task_id,
        operation_id=operation_id,
        model=model,
        status="completed",
        facts=facts,
        outcome=llm_result,
        output_refs={
            **_draft_output_refs(draft),
            **section_answer_counts(llm_result.parsed),
        },
    )
    return draft
