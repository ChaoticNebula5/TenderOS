"""The counts a gate's panel shows, computed one way for both of its uses.

Plan item 73, decision 3 (user, 2026-11-13). A gate's summary used to be
computed only inside its node, once, when the gate opened, and stored in the
gate's request_payload. The panel showed that snapshot beside tables that had
moved on ("Pending approval 2" next to two approved rows). Now:

- the gate nodes call these functions to write the snapshot, as before;
- the gates API calls the same functions, through live_summary, for a
  pending gate, so the panel can show the counts as they are now, with the
  snapshot under them as "When this gate opened".

One function per gate type, so a snapshot and a live reading of the same
data can never disagree because two copies of a count drifted.

One count is not in the snapshot: how many of the answers that need a person
are closed to whoever asks (closed_answers). It is a member's own and the
snapshot is everybody's, so live_summary adds it.

The final readiness gate has no live summary: its counts are a readiness
report's, and the Readiness page shows the latest report itself.

Lives in domain, not orchestration: the API calls it, and the dependency
direction is orchestration -> domain services, never the reverse.
"""

import uuid

from tenderos_backend.core.config import settings
from tenderos_backend.core.document_kinds import TextAccess
from tenderos_backend.db.models.compliance import COMPLIANCE_ENTRY_STATUSES
from tenderos_backend.db.models.workflow import ApprovalGate
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import compliance_look
from tenderos_backend.domain.requirement_look import needs_look
from tenderos_backend.domain.services.closed_answers import closed_that_need_a_person
from tenderos_backend.domain.services.compliance_proof import proof_in_effect

# "High risk" means a status PRD 8.4 would never let stand unapproved
# without evidence: not a separate ML-scored risk tier, just the two statuses
# that most need a human's eyes before the tender proceeds (moved here from
# compliance_gate_node with its count, plan item 73).
_HIGH_RISK_COMPLIANCE = ("evidence_unavailable", "non_compliant")
# The finding gate counts open findings of these severities.
FINDING_GATE_SEVERITIES = ("critical", "major")


async def requirement_review_summary(uow: UnitOfWork, tender_id: uuid.UUID) -> dict:
    """`unverified_mandatory_count` stays the total of the two counts beside
    it (plan item 59, Q5, PR 21): mandatory requirements not checked yet (no
    check time) and those whose check failed (false, with a time). A
    snapshot taken before the two existed has only the total, and the panel
    shows no line for them.

    `needs_look_count`: the requirements that need a person's look, by the
    one rule (domain/requirement_look.py). Not one of the counts above: a
    failed check a person has looked at needs none, and a requirement whose
    source changed does, mandatory or not. A snapshot taken before this key
    existed has none."""
    requirements = await uow.requirements.list_for_tender(tender_id)
    submission_items = await uow.requirements.list_submission_items_for_tender(tender_id)
    clarifications = await uow.requirements.list_clarification_items_for_tender(tender_id)
    mandatory = [r for r in requirements if r.mandatory]
    unverified = [r for r in mandatory if not r.verified]
    return {
        "requirement_count": len(requirements),
        "mandatory_count": len(mandatory),
        "unverified_mandatory_count": len(unverified),
        "mandatory_not_verified_yet_count": len(
            [r for r in unverified if r.verification_checked_at is None]
        ),
        "mandatory_verification_failed_count": len(
            [r for r in unverified if r.verification_checked_at is not None]
        ),
        "needs_look_count": len([r for r in requirements if needs_look(r) is not None]),
        "submission_item_count": len(submission_items),
        "clarification_count": len(clarifications),
    }


async def compliance_review_summary(uow: UnitOfWork, tender_id: uuid.UUID) -> dict:
    """`status_counts` (PR 51): every entry by status, each status present
    with 0 when none has it, for the tally Home and the review show ("34
    met, 2 partly met, 1 no evidence, 1 clarification needed"). A snapshot
    taken before PR 51 has none, and the tally is not shown.

    `needs_judgement_count`: the answers that need a person, by the one rule
    (domain/compliance_look.py), which is what "four answers need you" on the
    bid's page counts. The statuses cannot say it: approving an answer leaves
    its status as it was, so a count made from them never goes down while a
    person works through the review.
    `met_needs_judgement_count`: those of them that are met (opened again, or
    given for older words), so a page can say how many are met and need
    nobody. A tally by status alone would count them twice.
    `not_checked_count`: requirements with no answer yet. Nobody can judge
    those until they are checked.
    `blocking_count`: requirements whose answer, or missing answer, blocks
    the sign-off, by the same rule the readiness report goes by. One can need
    nobody and block: a met answer whose certificate has run out.

    A snapshot taken before a key existed has none; one from before migration
    068 counted needs_judgement_count without the met answers."""
    requirements = await uow.requirements.list_for_tender(tender_id)
    answers = await uow.compliance.list_compliance_entries_by_requirement_ids(
        [r.id for r in requirements]
    )
    entries = list(answers.values())
    proof = await proof_in_effect(uow, [e.id for e in entries])
    pending = [e for e in entries if not e.human_approved]
    status_counts = dict.fromkeys(COMPLIANCE_ENTRY_STATUSES, 0)
    for entry in entries:
        status_counts[entry.status] += 1
    need_a_person = [
        answers[r.id]
        for r in requirements
        if r.id in answers and compliance_look.needs_look(r, answers[r.id]) is not None
    ]
    blocking = [
        r
        for r in requirements
        if compliance_look.blocks(
            r,
            answers.get(r.id),
            has_valid_proof=r.id in answers and proof.has_valid(answers[r.id].id),
        )
    ]
    return {
        "compliance_entry_count": len(entries),
        "pending_count": len(pending),
        "high_risk_count": len([e for e in pending if e.status in _HIGH_RISK_COMPLIANCE]),
        "status_counts": status_counts,
        "needs_judgement_count": len(need_a_person),
        "met_needs_judgement_count": len(
            [e for e in need_a_person if e.status == compliance_look.MET]
        ),
        "not_checked_count": len(requirements) - len(entries),
        "blocking_count": len(blocking),
    }


async def resource_selection_summary(uow: UnitOfWork, tender_id: uuid.UUID) -> dict:
    """`candidate_count` and `unselected_count` count (role, candidate)
    matches, not people or roles: one role scored against four candidates is
    four. That is what made the panel read "Unselected roles 4" for one role
    (item 79's C3). `unselected_role_count` is what the panel now shows: the
    roles with no human-selected candidate. The two match counts stay in the
    payload, so every snapshot keeps the same keys.

    `archived_selected_count` (plan item 86): selected matches whose employee
    is archived now, read from the knowledge item at this call, so a pending
    gate's live counts follow an archive made after the gate opened. A
    snapshot taken before this key existed has none, and the panel shows no
    line for it."""
    roles = await uow.talent.list_role_requirements_for_tender(tender_id)
    matches_by_role = [await uow.talent.list_role_matches_for_role(role.id) for role in roles]
    all_matches = [m for matches in matches_by_role for m in matches]
    selected = [m for m in all_matches if m.human_selected]
    archived = await uow.knowledge.archived_item_ids(m.employee_knowledge_item_id for m in selected)
    return {
        "archived_selected_count": len(
            [m for m in selected if m.employee_knowledge_item_id in archived]
        ),
        "role_count": len(roles),
        "candidate_count": len(all_matches),
        "unselected_count": len([m for m in all_matches if not m.human_selected]),
        "unselected_role_count": len(
            [matches for matches in matches_by_role if not any(m.human_selected for m in matches)]
        ),
    }


async def commercial_approval_summary(uow: UnitOfWork, tender_id: uuid.UUID) -> dict:
    findings = await uow.commercial.list_pricing_findings_for_tender(tender_id)
    pending = [f for f in findings if not f.resolved]
    return {
        "finding_count": len(findings),
        "pending_count": len(pending),
        "critical_count": len([f for f in pending if f.severity == "critical"]),
    }


async def finding_resolution_summary(uow: UnitOfWork, tender_id: uuid.UUID) -> dict:
    findings = await uow.redteam.list_open_for_tender(tender_id, severities=FINDING_GATE_SEVERITIES)
    return {
        "open_finding_count": len(findings),
        "critical_count": len([f for f in findings if f.severity == "critical"]),
    }


async def cost_budget_summary(uow: UnitOfWork, workflow_run_id: uuid.UUID) -> dict:
    # float, not Decimal: settings.max_tender_cost_usd is a float, and a
    # Decimal cannot be subtracted from one (cost_budget.py's own note).
    accumulated = float(await uow.agent_traces.sum_cost_for_run(workflow_run_id))
    return {
        "accumulated_cost_usd": accumulated,
        "budget_usd": settings.max_tender_cost_usd,
        "overage_usd": accumulated - settings.max_tender_cost_usd,
    }


async def live_summary(gate: ApprovalGate, access: TextAccess) -> dict | None:
    """The gate's counts as they are now, or None: for a decided gate (its
    snapshot is the record of what was decided on) and for the final
    readiness gate (see the module docstring).

    `access` is the reader's. The compliance review has one count more than
    its snapshot, `closed_needs_judgement_count`: those of the answers that
    need a person that this reader may not read, and so cannot answer."""
    if gate.status != "pending":
        return None
    async with UnitOfWork() as uow:
        if gate.gate_type == "requirement_review":
            return await requirement_review_summary(uow, gate.tender_id)
        if gate.gate_type == "compliance_review":
            closed = await closed_that_need_a_person(uow, [gate.tender_id], access=access)
            return {
                **await compliance_review_summary(uow, gate.tender_id),
                "closed_needs_judgement_count": closed[gate.tender_id],
            }
        if gate.gate_type == "resource_selection":
            return await resource_selection_summary(uow, gate.tender_id)
        if gate.gate_type == "commercial_approval":
            return await commercial_approval_summary(uow, gate.tender_id)
        if gate.gate_type == "finding_resolution":
            return await finding_resolution_summary(uow, gate.tender_id)
        if gate.gate_type == "cost_budget":
            return await cost_budget_summary(uow, gate.workflow_run_id)
    return None
