import logging
import struct
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime

from sqlalchemy.exc import IntegrityError

from tenderos_backend.agents.compliance.propose import EvidenceCandidateRef, propose_compliance
from tenderos_backend.agents.knowledge.retrieval import (
    KnowledgeSearchResult,
    search_company_knowledge,
)
from tenderos_backend.agents.llm.client import LLMClient
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.core.document_kinds import TextAccess
from tenderos_backend.core.evidence_validity import today_utc
from tenderos_backend.core.hashing import sha256_hex
from tenderos_backend.db.integrity import violated_constraint
from tenderos_backend.db.models.compliance import ComplianceEntry
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import claim_regrounding
from tenderos_backend.domain.services.cited_sources import EvidenceSource, evidence_sources_in_uow
from tenderos_backend.domain.services.requirement_service import (
    _mark_decision_predates_edit,
    _text_changed,
    wording_hash,
)

logger = logging.getLogger(__name__)

# compliance_entries.requirement_id's unique key, by the name the database
# gives it (the column is declared unique=True, so the name is Postgres's
# own; tests/integration/test_compliance_check_races.py reads it back from
# the catalog).
_ONE_ENTRY_PER_REQUIREMENT = "compliance_entries_requirement_id_key"


class RequirementNotFoundError(Exception):
    pass


class ComplianceEntryNotFoundError(Exception):
    pass


class ComplianceEntryChangedError(Exception):
    """An approval named a status the entry no longer has (plan item 59, Q4):
    the screen was loaded before the entry changed. Nothing is written; the
    route answers 409 COMPLIANCE_ENTRY_CHANGED with the current status."""

    def __init__(self, current_status: str) -> None:
        super().__init__(f"the entry's status is now {current_status!r}")
        self.current_status = current_status


def _fingerprint(*parts: str) -> str:
    return sha256_hex("|".join(parts).encode("utf-8"))


# ----------------------------------------------------------------------
# Evidence candidate preparation (retrieval result -> LLM-facing labels)
# ----------------------------------------------------------------------


@dataclass(frozen=True)
class _CandidateSignals:
    """Mechanically-derived trust signals for one retrieval result, computed
    before the LLM ever sees it - not a judgment call, just reading two
    existing fields the same way search_company_knowledge's own valid_only
    filter already does (B6's retrieval.py: knowledge_item.valid_until vs.
    today). Kept separate from EvidenceCandidateRef because the LLM only
    ever sees the derived validity_status (part of its prompt context, so
    it can reason about an expired certification instead of being kept
    blind to it - Build Guide: "Invalid/expired evidence excluded" is a
    pipeline test, not license to hide expired evidence from the model),
    while `verified` is used later, only by the deterministic
    evidence-sufficiency check, never shown in the prompt at all.
    """

    validity_status: str
    verified: bool


async def _compute_candidate_signals(
    uow: UnitOfWork, result: KnowledgeSearchResult, today: date
) -> _CandidateSignals:
    # Plan items 89 and 91: the one definition of "valid now"
    # (core/evidence_validity.py). Before it, an `expired` status with no
    # passed date read as valid here (only `verified` went false), and an
    # archived employee with a verified profile read as verified.
    validity = (await uow.knowledge.item_validity([result.knowledge_item_id], today))[
        result.knowledge_item_id
    ]
    return _CandidateSignals(validity_status=validity.validity_status, verified=validity.verified)


@dataclass(frozen=True)
class PreparedEvidence:
    """One retrieval result, labeled for the prompt and carrying the
    signals the deterministic sufficiency check (below) needs - the single
    object both propose_compliance (prompt-building) and
    materialize_evidence (persistence) key off of, so the two never drift
    out of sync about what "evidence_3" actually referred to.
    """

    label: str
    result: KnowledgeSearchResult
    signals: _CandidateSignals


async def prepare_evidence_candidates(
    results: list[KnowledgeSearchResult], today: date | None = None
) -> list[PreparedEvidence]:
    today = today or today_utc()
    prepared: list[PreparedEvidence] = []
    async with UnitOfWork() as uow:
        for i, result in enumerate(results, start=1):
            signals = await _compute_candidate_signals(uow, result, today)
            prepared.append(PreparedEvidence(label=f"evidence_{i}", result=result, signals=signals))
    return prepared


def to_llm_candidates(prepared: list[PreparedEvidence]) -> list[EvidenceCandidateRef]:
    return [
        EvidenceCandidateRef(
            label=p.label,
            knowledge_item_id=p.result.knowledge_item_id,
            source_kind=p.result.item_type,
            excerpt=p.result.excerpt,
            validity_status=p.signals.validity_status,
        )
        for p in prepared
    ]


# ----------------------------------------------------------------------
# Evidence materialization
# ----------------------------------------------------------------------


@dataclass(frozen=True)
class MaterializedEvidence:
    """One cited evidence link and the signals this evaluation computed for
    its source just now (plan item 88).

    `verified` and `validity_status` are the fresh values, not the stored
    row's. A reused link keeps whatever was stored when it was made (an
    archive or a restore since then rewrites nothing), so the sufficiency
    check judges these instead, and persist_compliance_decision writes them
    onto the row in the same transaction as the bid's state-version bump.
    materialize_evidence itself never rewrites a reused row: a failure
    between it and persist (the sufficiency step, the persist transaction
    itself) must leave the stored row and the bid's version as they were.
    """

    id: uuid.UUID
    verified: bool
    validity_status: str


async def materialize_evidence(
    tender_id: uuid.UUID, prepared: list[PreparedEvidence], cited_labels: list[str]
) -> list[MaterializedEvidence]:
    """Turns the LLM's cited labels back into real, persisted evidence_link
    rows - only for what was actually cited, not every retrieval candidate
    (a compliance decision's evidence should reflect what backed it, not
    everything that was merely considered). Idempotent via
    uq_evidence_link_fingerprint: re-running compliance analysis for the
    same requirement against the same retrieval result reuses the existing
    row rather than raising or duplicating.

    A reused row is returned with this evaluation's fresh signals, not its
    stored ones (MaterializedEvidence above); the row is not written here.
    A new row is created from the fresh signals, so the two agree.

    Two checks of one bid can need the same new proof at the same moment (a
    library change is checked again on the workflow worker while a person's
    check runs on the operations worker). The second waits for the first and
    reuses its row (find_or_create_evidence_link), and every call takes its
    rows in fingerprint order, so two calls that cite the same proofs in
    different orders cannot wait for each other.
    """
    by_label = {p.label: p for p in prepared}
    # A label that was never in the model's own prompt is a
    # malformed-output-shaped failure that call_with_repair's schema
    # validation can't catch (evidence_refs is just list[str], any string is
    # schema-valid). Skipped rather than a row fabricated for something that
    # was never retrieved.
    cited = [
        (
            _fingerprint(str(tender_id), str(p.result.knowledge_item_id), str(p.result.chunk_id)),
            p,
        )
        for p in (by_label.get(label) for label in cited_labels)
        if p is not None
    ]
    link_ids: dict[str, uuid.UUID] = {}
    async with UnitOfWork() as uow:
        created_any = False
        for fingerprint, p in sorted(cited, key=lambda one: one[0]):
            if fingerprint in link_ids:
                continue
            link_ids[fingerprint], created = await uow.compliance.find_or_create_evidence_link(
                tender_id=tender_id,
                source_kind=p.result.item_type,
                content_fingerprint=fingerprint,
                knowledge_item_id=p.result.knowledge_item_id,
                source_chunk_id=p.result.chunk_id,
                excerpt=p.result.excerpt,
                confidence=p.result.rerank_score,
                verified=p.signals.verified,
                validity_status=p.signals.validity_status,
            )
            created_any = created_any or created
        if created_any:
            # Evidence links are graph nodes, with a PROVIDES edge from their
            # fact (plan item 95). In a run this is before project_graph.
            await uow.tenders.bump_state_version(tender_id)
        await uow.commit()
    # In the order the answer cited them.
    return [
        MaterializedEvidence(link_ids[fingerprint], p.signals.verified, p.signals.validity_status)
        for fingerprint, p in cited
    ]


# ----------------------------------------------------------------------
# Deterministic evidence-sufficiency enforcement (PRD 8.4)
# ----------------------------------------------------------------------


@dataclass(frozen=True)
class SufficiencyResult:
    status: str
    downgraded: bool
    reason: str


# PRD 8.4's evidence-sufficiency policy: the one place a fully_compliant/
# partially_compliant status stops being a hope about model behavior and
# becomes a fact about what actually gets persisted - unconditional, not
# advisory (unlike B6's disagreement-routing, there is no human step
# between this function and the database row).
def enforce_evidence_sufficiency(
    proposal: ComplianceProposal, materialized_evidence: list[MaterializedEvidence]
) -> SufficiencyResult:
    if proposal.status not in {"fully_compliant", "partially_compliant"}:
        return SufficiencyResult(
            status=proposal.status,
            downgraded=False,
            reason="evidence sufficiency does not apply to this compliance status",
        )

    # The fresh signals this evaluation computed (MaterializedEvidence), not
    # a reused row's stored ones (plan item 88).
    sufficient_evidence = [
        evidence
        for evidence in materialized_evidence
        if evidence.verified and evidence.validity_status == "valid"
    ]

    if not sufficient_evidence:
        if not materialized_evidence:
            reason = "no materialized supporting evidence was available"
        else:
            rejected_details = ", ".join(
                f"{e.id}: verified={e.verified}, validity={e.validity_status}"
                for e in materialized_evidence
            )
            reason = f"all supporting evidence was insufficient: {rejected_details}"

        return SufficiencyResult(status="evidence_unavailable", downgraded=True, reason=reason)

    all_evidence_sufficient = len(sufficient_evidence) == len(materialized_evidence)
    if proposal.status == "fully_compliant" and not all_evidence_sufficient:
        sufficient_ids = ", ".join(str(e.id) for e in sufficient_evidence)
        insufficient_ids = ", ".join(
            str(e.id) for e in materialized_evidence if e not in sufficient_evidence
        )
        return SufficiencyResult(
            status="partially_compliant",
            downgraded=True,
            reason=(
                f"only part of the cited evidence was verified and valid; "
                f"sufficient=[{sufficient_ids}], "
                f"insufficient=[{insufficient_ids}]"
            ),
        )
    sufficient_ids = ", ".join(str(e.id) for e in sufficient_evidence)

    return SufficiencyResult(
        status=proposal.status,
        downgraded=False,
        reason=(
            f"{len(sufficient_evidence)} verified, valid evidence item(s) "
            f"supported the compliance status: [{sufficient_ids}]"
        ),
    )


# ----------------------------------------------------------------------
# Persistence
# ----------------------------------------------------------------------


def _same_real(stored: float | None, proposed: float | None) -> bool:
    """Whether two confidences are the same value once stored.
    compliance_entries.confidence is REAL (4 bytes), so a stored 0.8 reads
    back as 0.800000011920929 and never equals the 0.8 that produced it;
    comparing both at the column's own precision avoids counting every
    re-evaluation as a change (plan item 95)."""
    if stored is None or proposed is None:
        return stored is proposed
    return struct.pack("<f", stored) == struct.pack("<f", proposed)


async def persist_compliance_decision(
    requirement_id: uuid.UUID,
    proposal: ComplianceProposal,
    sufficiency: SufficiencyResult,
    materialized_evidence: list[MaterializedEvidence],
    *,
    evaluated_text: str | None = None,
) -> ComplianceEntry:
    """Writes (or re-writes, on retry) the one compliance_entries row a
    requirement is allowed to have (requirement_id UNIQUE), makes the
    materialized evidence links the proof of TenderOS's latest answer, and
    generates a ClarificationItem when the proposal flagged one - independent
    of status per E4's own example (a partially_compliant proposal can still
    need clarification on one point). Idempotent: re-running this for the
    same requirement updates the existing row in place rather than violating
    the UNIQUE constraint, and set_latest_evidence/create_clarification_item
    are both themselves idempotent (it writes the same set again /
    fingerprint lookup), so a retry after a crash produces the same end
    state, not duplicates - satisfying the stop-gate's "retry does not
    duplicate evidence or compliance" test.

    The proof (migration 067): an answer rests on what it cites and on
    nothing an earlier one cited. When TenderOS's own answer is the one in
    effect, approved or not, the links given here become its proof and the
    older ones are let go. A person's answer keeps the proof it was given
    on: these links are then only TenderOS's latest, which the trace serves
    beside it.

    evaluated_text is the requirement's text the decision was made for
    (evaluate_compliance_for_requirement passes the text it gave the model).
    When the requirement's words have changed since (requirement_service.
    _text_changed), the entry is marked as an edit marks it, new or existing
    (plan item 127, user review 2026-11-29). None, as a caller that wrote the
    decision itself passes, compares nothing.

    PR 56 (D6): the same text's hash is stored as analysed_text_hash on
    every call (null without text), so the entry says which wording the
    analysis's answer is for. tests/unit/test_persist_callers_pass_text.py
    holds every caller outside tests to passing the text.
    """
    async with UnitOfWork() as uow:
        # Plan item 59: locked, so an approval or override committing while
        # this re-evaluation ran is seen here, and the clear rule below judges
        # the approval as it is now. Unlocked, an approval landing between
        # this read and the update survived on a status nobody approved.
        existing = await uow.compliance.get_compliance_entry_by_requirement_for_update(
            requirement_id
        )
        # Plan item 127: the requirement locked after its entry and before
        # the tender (the bump below), the order an edit keeps. An edit that
        # has written new words and not yet committed is waited for here, so
        # its words are the ones evaluated_text is compared with, not the
        # old ones. populate_existing (get_for_update) reads it afresh.
        requirement = await uow.requirements.get_for_update(requirement_id)
        if requirement is None:
            raise RequirementNotFoundError()
        tender_id = requirement.tender_id
        # Computed before either branch writes anything, so it reflects
        # "did this call actually change something" rather than "did a
        # write statement run" - a brand-new entry is always a real change;
        # a reevaluation of an existing one only is if its status differs
        # or, below, the proof the answer in effect rests on does.
        materially_changed = existing is None
        # Plan item 121: a reviewer's override stays the decision in effect;
        # only the analysis's own columns, and its own set of proof, take the
        # new answer.
        reviewer_decided = existing is not None and existing.decided_by == "reviewer"
        # PR 56 (D6): which wording this answer is for, written on every
        # call, on a new entry and an existing one, whether or not anything
        # else changes: an edit followed by a check that gives the same
        # status must still record that the new wording was analysed. None
        # when the caller gave no text, so an older hash never stays beside
        # a newer answer. It is not a material change and does not move the
        # bid's state version: no graph node carries it, and nothing reads
        # the version to decide whether readiness is recomputed (every
        # generate computes afresh, readiness_service.evaluate_readiness),
        # while a bump would make the red-team pass read as older than the
        # bid for a change no finding depends on.
        analysed_text_hash = wording_hash(evaluated_text) if evaluated_text is not None else None
        if existing is not None:
            shown_status = existing.status if reviewer_decided else sufficiency.status
            # The confidence is on the graph's Compliance node too (plan item
            # 95), and a re-evaluation rewrites it every time.
            materially_changed = existing.status != shown_status or not _same_real(
                existing.confidence, proposal.confidence
            )

        if existing is None:
            entry = await uow.compliance.create_compliance_entry(
                requirement_id=requirement_id,
                status=sufficiency.status,
                reasoning_summary=proposal.reasoning_summary,
                confidence=proposal.confidence,
                analysed_text_hash=analysed_text_hash,
            )
        else:
            update_fields: dict[str, object] = {
                "automated_status": sufficiency.status,
                "automated_reasoning_summary": proposal.reasoning_summary,
                "confidence": proposal.confidence,
                "last_evaluated_at": datetime.now(UTC),
                "analysed_text_hash": analysed_text_hash,
            }
            if not reviewer_decided:
                update_fields["status"] = sufficiency.status
                update_fields["reasoning_summary"] = proposal.reasoning_summary
            # Plan item 127 (Q7 a): requirement_changed_at is never cleared
            # here. Only a person's approve or override clears it, and this
            # answer may have been made for the words before the edit; when
            # it was (evaluated_text), it is set below.
            # A person's approval is of the decision the entry showed then;
            # proposal_service.py's _facts_from_compliance trusts
            # human_approved, so it must not outlive a change the person never
            # saw. The change that counts is the analysis's own answer moving
            # (plan item 121, Q1 a: the status after the sufficiency check),
            # judged against the analysis's previous answer, never against the
            # status shown: after an override that status is the reviewer's,
            # and the analysis repeating the answer the reviewer overrode is
            # no new information (T1, 2026-11-25: 85 overrides undone by
            # unchanged answers). An approved analysis entry that changes
            # takes the new status; an approved override keeps the reviewer's
            # status and is reopened (Q2 a), which readiness then blocks on.
            if existing.human_approved and existing.automated_status != sufficiency.status:
                update_fields["human_approved"] = False
                # The graph's Compliance node carries the approval, and a
                # reopened override's status does not move.
                materially_changed = True
                tender = await uow.tenders.get(tender_id)
                if tender is not None:
                    await uow.audit.create(
                        organization_id=tender.organization_id,
                        actor_type="system",
                        actor_id="compliance_reevaluation",
                        action="compliance_approval_cleared_on_reevaluation",
                        tender_id=tender_id,
                        target_type="compliance_entry",
                        target_id=existing.id,
                        before={
                            "status": existing.status,
                            "human_approved": True,
                            "decided_by": existing.decided_by,
                            "automated_status": existing.automated_status,
                        },
                        after={
                            "status": shown_status,
                            "human_approved": False,
                            "decided_by": existing.decided_by,
                            "automated_status": sufficiency.status,
                        },
                    )
            entry = await uow.compliance.update_compliance_entry(existing.id, **update_fields)

        # Plan item 127 (user review 2026-11-29): this answer is for words the
        # requirement no longer has, because an edit, merge or split committed
        # after the evaluation read the text. The edit marked the entry that
        # existed then; it never saw a first entry, created here, and an
        # approval given after its mark was of the decision before this
        # answer. Marked as the edit marks it (the approval cleared, with an
        # audit row), so a marked entry means one thing whoever marked it. An
        # entry still marked is left as it is.
        if (
            evaluated_text is not None
            and entry.requirement_changed_at is None
            and _text_changed(evaluated_text, requirement.requirement_text)
        ):
            tender = await uow.tenders.get(tender_id)
            if tender is not None and await _mark_decision_predates_edit(
                uow,
                entry,
                tender_id=tender_id,
                organization_id=tender.organization_id,
                cause="compliance_evaluation",
            ):
                # The graph's Compliance node carries the approval.
                materially_changed = True

        # Plan item 88 (user condition on S2): a reused link's stored signals
        # are rewritten here, in this transaction, so the refresh and the
        # state-version bump below commit together or not at all. A link
        # whose stored verified/validity_status changed is a material change
        # even when the entry's status and evidence set are the same: other
        # entries and claims in this bid may cite the same row, and the link
        # is projected into the bid's graph. The stored value now means "as
        # of the last evaluation that cited it".
        # By id, not in the order cited: the rows are shared by the bid's
        # answers, and two checks that cite the same two in opposite orders
        # would each hold one and wait for the other.
        for evidence in sorted(materialized_evidence, key=lambda one: one.id):
            if await uow.compliance.refresh_evidence_link_signals(
                evidence.id, evidence.verified, evidence.validity_status
            ):
                materially_changed = True

        # Migration 067: TenderOS's latest answer cites these and no other.
        # The answer in effect takes them too unless it is a person's. A
        # proof it no longer rests on is a change as much as a new one: the
        # graph has an edge for each.
        if await uow.compliance.set_latest_evidence(
            entry.id, {e.id for e in materialized_evidence}, in_effect=not reviewer_decided
        ):
            materially_changed = True

        # Part C's state-version invariant, same "compliance change"/
        # "evidence change" pair approve_compliance_entry/override_compliance_entry
        # already bump (KNOWN_LIMITATIONS.md: "tenders.state_version was never
        # bumped") - this is the automated origination path for that same data
        # (materialize_evidence + this function, called from
        # evaluate_compliance_for_requirement), which B8's fix never covered.
        # One bump per decision write, not per evidence link, matching that
        # same precedent. Gated on materially_changed - every consumer of
        # state_version (graph freshness, targeted-replan no-progress checks)
        # reads a bump as "something real changed," so an identical semantic
        # retry (same status, same evidence) bumping anyway would falsely
        # mark an otherwise-fresh graph stale for no actual change. Other
        # proof under a person's answer is not one either: no graph edge and
        # no reader but the trace has it.
        if materially_changed:
            await uow.tenders.bump_state_version(tender_id)
            # PR 63 (W1 of claim_regrounding's census): the status or the
            # approval may have moved, so the bid's claims citing
            # requirements are grounded again. After the bump, in this
            # transaction. An evidence-only change comes here too: harmless,
            # the regrounding then changes nothing.
            await claim_regrounding.note_compliance_answer_changed(
                uow, tender_id, [requirement_id], claim_regrounding.CAUSE_ANALYSIS
            )

        if proposal.clarification_required:
            question = proposal.clarification_question or (
                f"Please clarify: {proposal.reasoning_summary}"
            )
            fingerprint = _fingerprint(str(tender_id), str(requirement_id), question)
            existing_clarification = await uow.requirements.get_clarification_item_by_fingerprint(
                tender_id, fingerprint
            )
            if existing_clarification is None:
                await uow.requirements.create_clarification_item(
                    tender_id=tender_id,
                    question=question,
                    content_fingerprint=fingerprint,
                    requirement_id=requirement_id,
                    reason=f"Raised by compliance analysis: {sufficiency.reason}",
                )

        await uow.commit()
        return entry


async def evaluate_compliance_for_requirement(
    client: LLMClient,
    model: str,
    requirement_id: uuid.UUID,
    workflow_run_id: uuid.UUID | None = None,
    task_id: uuid.UUID | None = None,
    reanalysis_claim_id: uuid.UUID | None = None,
    today: date | None = None,
    operation_id: uuid.UUID | None = None,
    reviewer_note: str | None = None,
) -> ComplianceEntry:
    """The full per-requirement pipeline (retrieve -> propose -> materialize
    -> enforce -> persist) - what compliance_analysis_node calls once per
    requirement in a tender. Kept as one function here (rather than left for
    the orchestration node to assemble) so the same sequence is reachable
    from a test or an on-demand re-evaluation route without duplicating the
    wiring between propose_compliance, materialize_evidence,
    enforce_evidence_sufficiency, and persist_compliance_decision.

    PR 56: operation_id is the model call's owner when an operation checks
    one requirement (jobs/operations.py), as workflow_run_id and
    reanalysis_claim_id are for the other two callers.

    PR 56 (change A): two first answers for one requirement at once. Both
    writers read "no entry" and both insert; the second breaks the entry's
    one-per-requirement key. Its transaction is already rolled back when the
    error arrives here (persist_compliance_decision owns it), so the same
    answer is persisted once more: a new transaction that finds the other
    writer's entry, locks it, then the requirement, then the bid, and is
    judged like any re-evaluation. No second model call and no second
    retrieval; the evidence links were committed before the first attempt
    (materialize_evidence). Any other integrity error, and a second failure,
    are raised. Until PR 56 only the workflow queue's one worker reached
    this insert, one job at a time; an operation now runs beside it.

    PR 59 (D10): reviewer_note, on a Compliance send-back, reaches the
    model's prompt only (propose_compliance). Every step after the call is
    unchanged: the sufficiency guard, and persist's rule that a reviewer's
    decision is kept.
    """
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.get(requirement_id)
        if requirement is None:
            raise RequirementNotFoundError()
        tender = await uow.tenders.get(requirement.tender_id)
        if tender is None:
            raise RequirementNotFoundError()
        requirement_text = requirement.requirement_text
        tender_id = requirement.tender_id
        organization_id = tender.organization_id

    # selected_only is deliberately not used here - B7's vertical-slice demo
    # retrieves evidence straight from the org's knowledge base with no
    # prior "select knowledge for this tender" step in between (that's a
    # later-block concern per Part C's tender_knowledge_selections, not
    # something B7's own build list requires as a precondition). valid_only
    # is also False - compliance needs to SEE expired/invalid evidence to
    # honestly propose against it (and cite it in reasoning_summary), not
    # have it silently filtered out of the candidate pool before the model
    # ever sees it.
    results = await search_company_knowledge(organization_id, requirement_text, tender_id=tender_id)
    prepared = await prepare_evidence_candidates(results, today=today)
    llm_candidates = to_llm_candidates(prepared)

    proposal = await propose_compliance(
        client,
        model,
        requirement_text,
        llm_candidates,
        tender_id,
        workflow_run_id=workflow_run_id,
        task_id=task_id,
        reanalysis_claim_id=reanalysis_claim_id,
        operation_id=operation_id,
        reviewer_note=reviewer_note,
    )

    materialized = await materialize_evidence(tender_id, prepared, proposal.evidence_refs)
    sufficiency = enforce_evidence_sufficiency(proposal, materialized)

    try:
        return await persist_compliance_decision(
            requirement_id, proposal, sufficiency, materialized, evaluated_text=requirement_text
        )
    except IntegrityError as exc:
        if violated_constraint(exc) != _ONE_ENTRY_PER_REQUIREMENT:
            raise
        logger.info(
            "compliance: another writer created requirement %s's first entry at the same "
            "moment; persisting this answer again as a re-evaluation",
            requirement_id,
        )
    return await persist_compliance_decision(
        requirement_id, proposal, sufficiency, materialized, evaluated_text=requirement_text
    )


# ----------------------------------------------------------------------
# Human review / override (G7)
# ----------------------------------------------------------------------


async def approve_compliance_entry_in_uow(
    uow: UnitOfWork,
    compliance_entry_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    *,
    shown_status: str,
) -> ComplianceEntry:
    """The transaction-open, no-commit core of approve_compliance_entry,
    which (below) opens its own UnitOfWork, calls this and commits once. It
    was split out for the gate decision's target_updates, which composed
    several such writes in one transaction; PR 16 removed those (a decision
    decides the gate only), so G7's own route is the one caller.

    Plan item 59 (Q4): `shown_status` is the status the person's screen
    showed. It is compared under the entry's row lock, so an approval never
    lands on a status other than the one approved; a different status raises
    ComplianceEntryChangedError before anything is written. Lock order: the
    entry, then the tender (the bump).

    PR 52 (decision 0148): an entry already approved changes nothing, so it
    writes no audit row (compliance_approve is in the bid's history, where a
    second click showed a second approval) and no bump, the one condition
    for both. Already approved also means no text change is pending: the
    one writer of requirement_changed_at (requirement_service.
    _mark_decision_predates_edit) clears the approval in the same write.
    """
    entry = await uow.compliance.get_compliance_entry_for_update(compliance_entry_id)
    if entry is None:
        raise ComplianceEntryNotFoundError()
    if entry.status != shown_status:
        raise ComplianceEntryChangedError(entry.status)
    requirement = await uow.requirements.get(entry.requirement_id)
    if requirement is None:
        raise RequirementNotFoundError()
    tender = await uow.tenders.get(requirement.tender_id)
    if tender is None:
        raise RequirementNotFoundError()

    before = {"human_approved": entry.human_approved, "status": entry.status}
    # Plan item 127 (Q7 a): a person approving the decision now, with the
    # requirement's current words on the screen, is what clears an earlier
    # text change's mark (requirement_changed_at).
    updated = await uow.compliance.update_compliance_entry(
        compliance_entry_id, human_approved=True, requirement_changed_at=None
    )
    # Part C's State-version invariant: "compliance change" is one of
    # the listed graph-relevant mutations, bumped in the same
    # transaction as the write it accompanies (KNOWN_LIMITATIONS.md:
    # "[B7/B8] tenders.state_version was never bumped" - this call was
    # missing from B7 through this fix in B8). Only when it changed (plan
    # item 95), and the audit row too (PR 52, above).
    if not before["human_approved"]:
        await uow.audit.create(
            organization_id=tender.organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action="compliance_approve",
            tender_id=tender.id,
            target_type="compliance_entry",
            target_id=compliance_entry_id,
            before=before,
            after={"human_approved": True, "status": updated.status},
        )
        await uow.tenders.bump_state_version(tender.id)
        # PR 63 (W2): newly approved, so the entry joins the status map
        # grounding reads. After the bump, in this transaction.
        await claim_regrounding.note_compliance_answer_changed(
            uow, tender.id, [entry.requirement_id], claim_regrounding.CAUSE_APPROVE
        )
    return updated


async def approve_compliance_entry(
    compliance_entry_id: uuid.UUID, actor_user_id: uuid.UUID, *, shown_status: str
) -> ComplianceEntry:
    async with UnitOfWork() as uow:
        updated = await approve_compliance_entry_in_uow(
            uow, compliance_entry_id, actor_user_id, shown_status=shown_status
        )
        await uow.commit()
        return updated


async def override_compliance_entry(
    compliance_entry_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    status: str | None = None,
    reasoning_summary: str | None = None,
) -> ComplianceEntry:
    """G7's PATCH /compliance/{compliance_id} - a human directly overriding
    the proposed status and/or reasoning. Audited whenever it changes the
    entry (Build Guide test: "Human override audited") and always sets
    human_approved=True - an entry a human has just edited is, by
    definition, one they've now taken responsibility for, whether or not
    they separately call the approve route too.

    Plan item 59: the entry is read under its row lock, so the audit's
    "before" and the bump decision see the entry as it is now. No shown
    status: the person picks the status themselves. Lock order: the entry,
    then the tender.

    PR 52 (decision 0148): an override that leaves the status, the
    reasoning, the approval and who decided as they were changes nothing
    and writes no audit row (compliance_override is in the bid's history,
    where a second click showed a second override). A pending text change
    means the entry is not approved (approve's docstring), so clearing it
    is always counted as a change here.

    What the answer rests on afterwards (migration 067): what TenderOS's
    latest answer cites, when the status changes or the answer had been
    opened again (_opened_again). When the latest cites nothing, the proof
    in effect stays: a person does not lose valid proof by answering. A new
    reason alone, on an answer not opened again, leaves the proof as it is.
    """
    async with UnitOfWork() as uow:
        entry = await uow.compliance.get_compliance_entry_for_update(compliance_entry_id)
        if entry is None:
            raise ComplianceEntryNotFoundError()
        requirement = await uow.requirements.get(entry.requirement_id)
        if requirement is None:
            raise RequirementNotFoundError()
        tender = await uow.tenders.get(requirement.tender_id)
        if tender is None:
            raise RequirementNotFoundError()

        before = {
            "status": entry.status,
            "reasoning_summary": entry.reasoning_summary,
            "human_approved": entry.human_approved,
            "decided_by": entry.decided_by,
        }
        # Plan item 121: from here the status and reasoning are the
        # reviewer's, and a re-evaluation writes only the analysis's own
        # columns. An override always approves, so an entry decided by a
        # reviewer is unapproved only once a changed answer reopens it.
        # Plan item 127 (Q7 a): the override is a person's decision for the
        # requirement's current words, so it clears a text change's mark.
        fields: dict[str, object] = {
            "human_approved": True,
            "decided_by": "reviewer",
            "requirement_changed_at": None,
        }
        if status is not None:
            fields["status"] = status
        if reasoning_summary is not None:
            fields["reasoning_summary"] = reasoning_summary

        # Read before the update: it writes the approval and who decided onto
        # this same row.
        opened_again = _opened_again(entry, requirement.requirement_text)
        updated = await uow.compliance.update_compliance_entry(compliance_entry_id, **fields)
        if (
            opened_again or before["status"] != updated.status
        ) and await uow.compliance.list_latest_evidence_link_ids(entry.id):
            await uow.compliance.rest_on_latest_evidence(entry.id)
        after = {
            "status": updated.status,
            "reasoning_summary": updated.reasoning_summary,
            "human_approved": True,
            "decided_by": "reviewer",
        }
        if after != before:
            await uow.audit.create(
                organization_id=tender.organization_id,
                actor_type="user",
                actor_id=str(actor_user_id),
                action="compliance_override",
                tender_id=tender.id,
                target_type="compliance_entry",
                target_id=compliance_entry_id,
                before=before,
                after=after,
            )
        # See approve_compliance_entry's own comment - same invariant, same
        # fix. The graph's Compliance node carries the status and the
        # approval, not the reasoning, so a reasoning-only override of an
        # approved entry changes no graph (plan item 95). The proof above
        # moves only with one of the two: an answer opened again is not
        # approved.
        if before["status"] != updated.status or not before["human_approved"]:
            await uow.tenders.bump_state_version(tender.id)
            # PR 63 (W3): the status or the approval grounding reads moved.
            # After the bump, in this transaction. A reasoning-only override
            # of an approved entry bumps nothing and writes nothing here.
            await claim_regrounding.note_compliance_answer_changed(
                uow, tender.id, [entry.requirement_id], claim_regrounding.CAUSE_OVERRIDE
            )
        await uow.commit()
        return updated


async def get_compliance_entry(compliance_entry_id: uuid.UUID) -> ComplianceEntry | None:
    async with UnitOfWork() as uow:
        return await uow.compliance.get_compliance_entry(compliance_entry_id)


async def list_compliance_entries_for_tender(tender_id: uuid.UUID) -> list[ComplianceEntry]:
    async with UnitOfWork() as uow:
        return await uow.compliance.list_compliance_entries_for_tender(tender_id)


def analysed_current_wording(entry: ComplianceEntry, current_text: str | None) -> bool:
    """PR 56 (D6): whether the analysis's answer on this entry is for the
    wording its requirement has now.

    An entry that is not marked "wording changed" is: an answer written for
    other words marks its own entry (persist_compliance_decision), and an
    edit marks the entry it finds. A marked entry is only when its stored
    hash is the current wording's. A marked entry with no hash (an answer
    from before the column, or a write that gave no text) reads False:
    nothing says which wording it was for. One rule for the compliance
    responses and for readiness's blocker fact."""
    if entry.requirement_changed_at is None:
        return True
    if entry.analysed_text_hash is None or current_text is None:
        return False
    return entry.analysed_text_hash == wording_hash(current_text)


def _opened_again(entry: ComplianceEntry, current_text: str) -> bool:
    """Whether TenderOS answered again after a person did, and the person's
    answer then waits for them.

    A person's answer is always approved when it is given, so one that is not
    was reopened: by another answer of TenderOS's, or by a change of the
    requirement's words. After a change of the words it counts only once
    TenderOS has answered the words there are now. Until then its latest
    answer is for the older ones, and nothing new stands beside the
    person's."""
    return (
        entry.decided_by == "reviewer"
        and not entry.human_approved
        and analysed_current_wording(entry, current_text)
    )


async def answer_is_for_current_wording(requirement_id: uuid.UUID) -> bool:
    """PR 56 (D6), for the check's operation, just after its write: whether
    the stored analysis answer is for the wording the requirement has at
    this moment. Both rows are read afresh and the two hashes compared, with
    no shortcut for an unmarked entry: the question here is about now, and
    an edit can land between the write and this read. False when the entry
    has no hash. RequirementNotFoundError when the requirement (and with it
    the entry) is gone."""
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.get(requirement_id)
        entry = await uow.compliance.get_compliance_entry_by_requirement(requirement_id)
    if requirement is None or entry is None:
        raise RequirementNotFoundError()
    return entry.analysed_text_hash == wording_hash(requirement.requirement_text)


async def analysis_for_current_wording(entries: list[ComplianceEntry]) -> dict[uuid.UUID, bool]:
    """analysed_current_wording for each of these entries, keyed by entry
    id. The requirements' wording is read only for the marked ones, in one
    statement, so a bid with no marked entry costs no query."""
    marked = [e.requirement_id for e in entries if e.requirement_changed_at is not None]
    texts: dict[uuid.UUID, str] = {}
    if marked:
        async with UnitOfWork() as uow:
            texts = await uow.requirements.texts_by_id(marked)
    return {e.id: analysed_current_wording(e, texts.get(e.requirement_id)) for e in entries}


# ----------------------------------------------------------------------
# Traceability (G7: GET /compliance/{compliance_id}/trace)
# ----------------------------------------------------------------------


@dataclass(frozen=True)
class ComplianceTrace:
    requirement_id: uuid.UUID
    requirement_text: str
    compliance_entry_id: uuid.UUID
    status: str
    reasoning_summary: str | None
    human_approved: bool
    # PR 53: the shape both traces share (cited_sources.EvidenceSource).
    # What the answer in effect rests on.
    evidence: list[EvidenceSource]
    # Plan item 121: the analysis's own answer and whose decision is shown.
    automated_status: str
    automated_reasoning_summary: str | None
    decided_by: str
    # Migration 067: what the analysis's latest answer cites. The same as
    # `evidence` unless a person's answer is in effect and TenderOS has
    # answered since.
    automated_evidence: list[EvidenceSource]


async def get_compliance_trace(
    compliance_entry_id: uuid.UUID, *, access: TextAccess
) -> ComplianceTrace:
    """B7's own build-list wording, walked literally: requirement ->
    compliance -> evidence -> source. One evidence_link resolves to a
    source in one of two ways (Part C: knowledge_item_id and/or
    source_chunk_id) - a knowledge_item name/type, and/or the document
    chunk (page/heading) and document (filename) it was drawn from, both
    populated when both are present rather than one crowding out the other.

    PR 53 (decision 0149): `access` is the caller's, required. Each link is
    read through cited_sources.evidence_sources_in_uow, the builder the
    claim trace uses too: its excerpt by the caller's role, its item judged
    now (plan items 89 and 91, through item_validity there), and a fixed
    number of statements however many links the entry has: both sets of
    proof are read through it in one go, by the same role.
    """
    async with UnitOfWork() as uow:
        entry = await uow.compliance.get_compliance_entry(compliance_entry_id)
        if entry is None:
            raise ComplianceEntryNotFoundError()
        requirement = await uow.requirements.get(entry.requirement_id)
        if requirement is None:
            raise RequirementNotFoundError()

        link_ids = await uow.compliance.list_evidence_link_ids_for_compliance_entry(entry.id)
        latest_ids = await uow.compliance.list_latest_evidence_link_ids(entry.id)
        sources = await evidence_sources_in_uow(uow, {*link_ids, *latest_ids}, access=access)

    return ComplianceTrace(
        requirement_id=requirement.id,
        requirement_text=requirement.requirement_text,
        compliance_entry_id=entry.id,
        status=entry.status,
        reasoning_summary=entry.reasoning_summary,
        human_approved=entry.human_approved,
        evidence=[sources[link_id] for link_id in link_ids if link_id in sources],
        automated_status=entry.automated_status,
        automated_reasoning_summary=entry.automated_reasoning_summary,
        decided_by=entry.decided_by,
        automated_evidence=[sources[link_id] for link_id in latest_ids if link_id in sources],
    )
