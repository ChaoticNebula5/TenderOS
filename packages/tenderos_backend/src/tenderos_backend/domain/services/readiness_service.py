import logging
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from tenderos_backend.core.document_kinds import (
    DOCUMENT_KINDS,
    EXTRACTION_STATES_BLOCKING,
    extraction_state,
)
from tenderos_backend.core.evidence_validity import (
    REASON_EXPIRED,
    REASON_UNVERIFIED,
    REASON_WITHDRAWN,
    ItemValidity,
    today_utc,
)
from tenderos_backend.db.models.proposal import CLAIM_POSITION_EDITED
from tenderos_backend.db.unit_of_work import UnitOfWork

# PR 55: what a blocker is made of and the report's hash are
# domain/readiness_blockers.py; the words are domain/readiness_wording.py.
# The category names and report_content_hash are imported here by name
# because callers and tests have always read them from this module.
from tenderos_backend.domain.readiness_blockers import (
    ANALYSED,
    CLAIMS_NOT_REGROUNDED,
    COMPLIANCE_DECISION_PREDATES_EDIT,
    COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE,
    CRITICAL_REDTEAM_FINDING,
    DOCUMENT_NOT_EXTRACTED,
    DOCUMENT_NOT_PARSED,
    MANDATORY_REQUIREMENT_NOT_MET,
    MISSING_MANDATORY_SUBMISSION_ITEM,
    REANALYSIS_NOT_APPLIED,
    RED_TEAM_REVIEW_INCOMPLETE,
    REOPENED_COMPLIANCE_DECISION,
    REQUIREMENT_SOURCE_NEEDS_REVIEW,
    ROLE_WITH_NO_SELECTED_CANDIDATE,
    SELECTED_EMPLOYEE_REMOVED,
    STALE_GRAPH_PROJECTION,
    SUBMISSION_ITEM_NEEDS_REVIEW,
    UNAPPROVED_REQUIRED_COMMERCIAL_ITEM,
    UNRESOLVED_MANDATORY_REQUIREMENT,
    report_content_hash,
)
from tenderos_backend.domain.readiness_blockers import blocker as _blocker
from tenderos_backend.domain.services.claim_regrounding import CLAIM_REGROUNDING_KIND
from tenderos_backend.domain.services.compliance_service import analysed_current_wording
from tenderos_backend.domain.services.graph_service import (
    GraphStaleError,
    check_freshness_with_retry,
)

logger = logging.getLogger(__name__)

# Bounded retry for the state_version race documented on evaluate_readiness
# itself below - not arbitrary, matches the same "bounded, not infinite"
# posture B11's revision loop already established for a different race.
_MAX_READINESS_ATTEMPTS = 3


class TenderNotFoundError(Exception):
    # Same catchable-class convention graph_service.TenderNotFoundError
    # already establishes - routes/readiness.py catches this specifically
    # rather than letting a bare ValueError surface as an unhandled 500.
    pass


# The eighteen blocker categories are named in domain/readiness_blockers.py:
# the seven required ones plus red_team_review_incomplete (a failed final
# check must never read as "nothing open"), selected_employee_removed (plan
# item 86), document_not_parsed (99: a document that is not parsed has had no
# requirements taken, and a new run is refused until it is),
# document_not_extracted (104: a parsed document no completed extraction has
# read in full, or with no readable text), reopened_compliance_decision
# (121), reanalysis_not_applied (124: a knowledge selection change whose
# reanalysis failed, with no later completed one for the item),
# compliance_decision_predates_edit (127), mandatory_requirement_not_met
# (131: decided Not met, approved or not; only a change of the decision or of
# the mandatory flag clears it, otherwise the final gate's waiver is the
# recorded choice to go ahead), requirement_source_needs_review (PR 57),
# claims_not_regrounded (PR 63) and submission_item_needs_review (a required
# document that is there, but whose file was replaced or which is in review:
# before it, such a bid could be signed off and the pack left the file out).

_COMPLIANT_STATUSES = ("fully_compliant", "partially_compliant")
_UNRESOLVED_COMPLIANCE_STATUSES = ("not_reviewed", "clarification_required", "evidence_unavailable")
# Blocker 1's reason for each unresolved status (no entry is "not_checked").
_UNRESOLVED_REASONS = {
    "not_reviewed": "not_reviewed",
    "clarification_required": "needs_clarification",
    "evidence_unavailable": "no_evidence",
}

# PR 55: the audit rows that say which person made the decision behind a
# blocker. The rows readiness blocks on do not store the person.
_OVERRIDE = "compliance_override"
_APPROVE = "compliance_approve"
_ROLE_SELECT = "role_select"
_SUBMISSION_STATUS = "submission_item_status_change"
_APPROVAL_CLEARED = "compliance_approval_cleared_on_requirement_edit"
_WORDING_ACTIONS = ("requirement_edit", "requirement_merge", "requirement_split")
_DECISION_ACTIONS = (_OVERRIDE, _APPROVE, _ROLE_SELECT, _SUBMISSION_STATUS, _APPROVAL_CLEARED)


def _person(row: Any) -> uuid.UUID | None:
    """The user an audit row names, or None for a row no person wrote."""
    if row is None or row.actor_type != "user":
        return None
    try:
        return uuid.UUID(row.actor_id)
    except ValueError:
        return None


def _decided(kind: str, row: Any) -> dict[str, Any]:
    """blocker()'s decision arguments for a person's audit row; none when
    the row is missing (data older than the row's writer) or names no
    person."""
    person = _person(row)
    if person is None:
        return {}
    return {"decision_kind": kind, "decided_by": person, "decided_at": row.created_at}


def _compliance_decision(entry: Any, people: dict[tuple[str, uuid.UUID], Any]) -> dict[str, Any]:
    """Who gave the compliance answer in effect. A reviewer's own answer is
    their newest override; an approved analysis answer is its newest
    approval; otherwise the answer is TenderOS's, at its last evaluation.
    That time is kept outside the report's hash (analysed_at): a
    re-evaluation that reaches the same answer changes nothing a person
    decided."""
    if entry.decided_by == "reviewer":
        return _decided("decided", people.get((_OVERRIDE, entry.id)))
    if entry.human_approved:
        return _decided("approved", people.get((_APPROVE, entry.id)))
    if entry.status == "not_reviewed":
        # An entry nobody has answered, TenderOS included: no decision is
        # behind it, so its blocker says none.
        return {}
    return {"decision_kind": ANALYSED, "analysed_at": entry.last_evaluated_at}


_OPEN_COMMERCIAL_SEVERITIES = ("critical", "major")
_OPEN_REDTEAM_SEVERITIES = ("critical", "major")


@dataclass(frozen=True)
class ReadinessResult:
    report_id: uuid.UUID
    tender_id: uuid.UUID
    tender_state_version: int
    ready: bool
    generated_at: datetime
    blockers: list[dict[str, Any]] = field(default_factory=list)
    counts: dict[str, int] = field(default_factory=dict)
    # When this content was last computed (plan item 93: a reuse moves it).
    # PR 31: the final gate's refusal line names it for both reports W2
    # compared. Not in the API response.
    last_generated_at: datetime | None = None
    # Plan item 120: the report's place in its tender's order, which decides
    # the current report (the highest is current). The refusal line names it
    # beside last_generated_at (Q4 a). Not in the API response.
    generation: int | None = None


def _result_from_report(report: Any) -> ReadinessResult:
    return ReadinessResult(
        report_id=report.id,
        tender_id=report.tender_id,
        tender_state_version=report.tender_state_version,
        ready=report.ready,
        generated_at=report.generated_at,
        blockers=report.blockers,
        counts=report.counts,
        last_generated_at=report.last_generated_at,
        generation=report.generation,
    )


def _evidence_counts(link: Any, live: dict[uuid.UUID, ItemValidity]) -> bool:
    """Whether one evidence link counts now (plan items 89 and 91): a link
    with a knowledge item counts when that item does, judged now; a document
    excerpt (no item) by its stored values."""
    if link.knowledge_item_id is not None:
        return live[link.knowledge_item_id].counts
    return bool(link.verified and link.validity_status == "valid")


# Blocker 2's reason for each way a knowledge item stops counting.
_EVIDENCE_REASONS = {
    REASON_EXPIRED: "expired",
    REASON_UNVERIFIED: "unverified",
    REASON_WITHDRAWN: "withdrawn",
}


def _no_valid_evidence(
    links: list, live: dict[uuid.UUID, ItemValidity]
) -> tuple[str, dict[str, Any], list[dict[str, Any]]]:
    """Blocker 2's reason, its evidence facts and the evidence labels.

    When every link of the entry has a knowledge item and all fail for the
    same reason, the reason is that one and the labels name each item once,
    sorted by title, with the day it expired. Otherwise the reason is
    "none_valid" and no item is named, as the message this replaced did.
    The facts are the items' ids and expiry days, so which items they are
    and a changed date are part of the report's identity, and a renamed
    item is not."""
    item_ids = sorted({link.knowledge_item_id for link in links if link.knowledge_item_id})
    facts: dict[str, Any] = {"evidence_item_ids": item_ids}
    if not links or any(link.knowledge_item_id is None for link in links):
        return "none_valid", facts, []
    judged = [live[item_id] for item_id in item_ids]
    reasons = {v.reason for v in judged}
    if len(reasons) != 1:
        return "none_valid", facts, []
    (reason,) = reasons
    if reason not in _EVIDENCE_REASONS:
        return "none_valid", facts, []
    named = sorted({(v.title or "untitled", v.expired_on) for v in judged}, key=str)
    if reason == REASON_EXPIRED:
        facts["expired_on"] = [v.expired_on for v in judged if v.expired_on is not None]
    labels = [
        {
            "title": title,
            "expired_on": expired_on.isoformat() if expired_on is not None else None,
        }
        for title, expired_on in named
    ]
    return _EVIDENCE_REASONS[reason], facts, labels


async def _log_stale_projection_blocker(stale: GraphStaleError) -> None:
    """PR 30, plan item 113: one WARNING each time readiness adds the
    stale-projection blocker, naming the tender, the state version the
    freshness check read, why it was stale ("stale": no completed projection
    at that version; "damaged": one completed but the graph is incomplete),
    and whether a projection at that version is recorded as running. Item
    113's watch is the "damaged" case read while a re-projection at the same
    version is still writing; these lines count it. The same facts go in
    `extra`, so the JSON line can be filtered on them. A failure to look the
    projection up never changes the report: it is logged as unknown."""
    version = stale.current_state_version
    running: bool | None
    try:
        async with UnitOfWork() as uow:
            running = await uow.graph_projection.has_running_run(stale.tender_id, version)
    except Exception:
        logger.exception("readiness: could not read projection runs for tender %s", stale.tender_id)
        running = None
    logger.warning(
        "readiness: stale graph projection blocker added for tender %s at state version %s "
        "(reason %s, latest completed projection %s); a projection at this version is "
        "running: %s",
        stale.tender_id,
        version,
        stale.reason,
        stale.projected_state_version,
        "unknown" if running is None else running,
        extra={
            "state_version": version,
            "stale_reason": stale.reason,
            "projection_running": running,
        },
    )


async def evaluate_readiness(tender_id: uuid.UUID) -> ReadinessResult:
    """B12's deterministic readiness policy - the Build Guide makes readiness
    a deterministic function of the current records: an LLM can describe the
    blockers in words, but never sets ready=true. No LLM call anywhere in
    this function.

    Public entry point - a thin bounded-retry wrapper around
    _evaluate_readiness_once. The retry exists for a real race that
    single-attempt code can't avoid: tender.state_version is read at the
    START of computation (so blockers/counts reflect a specific version)
    but the report is only persisted at the END, after several separate
    reads across Postgres and Neo4j - if something bumps state_version in
    between, what was just computed no longer describes the tender's
    current state and must not be persisted as if it does.
    _evaluate_readiness_once returns None exactly in that case (detected by
    re-reading state_version immediately before persisting); this wrapper
    then retries the WHOLE computation fresh against whatever the tender's
    state now is, up to _MAX_READINESS_ATTEMPTS times. Chose "recompute and
    retry" over "compute once and abort" specifically because this function
    has no natural way to hand a caller a half-finished result - readiness_
    generation_node and the manual POST /readiness/generate route both
    expect one real ReadinessResult back, not a "try again yourself" signal.
    A true single cross-store transaction (Postgres + Neo4j together) isn't
    possible here, so bounded retry is the practical alternative to a
    genuine distributed transaction.
    """
    for _attempt in range(_MAX_READINESS_ATTEMPTS):
        result = await _evaluate_readiness_once(tender_id)
        if result is not None:
            return result
    raise RuntimeError(
        f"readiness evaluation for tender {tender_id} did not converge after "
        f"{_MAX_READINESS_ATTEMPTS} attempts - tender.state_version kept "
        "changing while blockers were being computed"
    )


async def _evaluate_readiness_once(tender_id: uuid.UUID) -> ReadinessResult | None:
    """One attempt. Returns None (signaling "retry me") if tender.state_
    version moved between the read at the top and the persist at the
    bottom, rather than persisting a report whose contents may already be
    stale relative to the version it would claim to represent.

    Blockers 1-7 are the Build Guide's own required list, verbatim
    categories; blocker 8 (red_team_review_incomplete) is this block's own
    addition - see the module docstring above and the B12 plan's Q5 answer
    for why.
    """
    blockers: list[dict[str, Any]] = []
    counts: dict[str, int] = {}

    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
        if tender is None:
            raise TenderNotFoundError(f"Tender {tender_id} not found")
        state_version = tender.state_version

        # ------------------------------------------------------------
        # 1. Unresolved mandatory requirement. Deliberately inline rather
        # than calling redteam_checks.check_missing_mandatory_requirements
        # (the B12 plan's original reuse idea): that function only covers
        # "zero compliance_entries at all," but this blocker is broader -
        # a requirement WITH an entry stuck at not_reviewed/clarification_
        # required/evidence_unavailable is just as unresolved. Both cases
        # fall out of one pass here instead of composing two separate
        # requirement-iteration queries and unioning their results.
        #
        # CodeRabbit review: this used to call get_compliance_entry_by_
        # requirement once PER requirement inside the loop -
        # O(requirements) sequential round-trips, invisible on the small
        # synthetic tender this block was built and tested against, real
        # cost on a tender with hundreds of requirements - paid TWICE per
        # check, since evaluate_readiness runs both from the manual POST
        # /readiness/generate route and from readiness_generation_node.
        # One batched query up front (list_compliance_entries_by_
        # requirement_ids), then the loop below reads from the resulting
        # dict in memory instead of awaiting per item.
        # ------------------------------------------------------------
        # PR 55: who made the decision behind a blocker, read once for the
        # bid: the newest row per action and target (AuditRepository.
        # latest_per_target), through idx_audit_tender_time.
        people = await uow.audit.latest_per_target(tender_id, _DECISION_ACTIONS)

        requirements = await uow.requirements.list_for_tender(tender_id)
        # PR 55: every live requirement's entry, not only the mandatory
        # ones', so a requirement with no entry is counted whether or not it
        # is mandatory (requirements_not_checked). A requirement set aside
        # before compliance ran and then restored has none: compliance
        # analysis reads live requirements only.
        entries_by_requirement = await uow.compliance.list_compliance_entries_by_requirement_ids(
            [r.id for r in requirements]
        )
        mandatory_unresolved = 0
        mandatory_not_met = 0
        requirements_completed = 0
        requirements_not_checked = 0
        for requirement in requirements:
            if requirement.human_reviewed:
                requirements_completed += 1
            entry = entries_by_requirement.get(requirement.id)
            if entry is None:
                requirements_not_checked += 1
            if not requirement.mandatory:
                continue
            labels: dict[str, Any] = {"requirement_code": requirement.display_code}
            if entry is None:
                mandatory_unresolved += 1
                blockers.append(
                    _blocker(
                        UNRESOLVED_MANDATORY_REQUIREMENT,
                        "requirement",
                        requirement.id,
                        reason="not_checked",
                        labels=labels,
                    )
                )
            elif entry.status in _UNRESOLVED_COMPLIANCE_STATUSES:
                mandatory_unresolved += 1
                blockers.append(
                    _blocker(
                        UNRESOLVED_MANDATORY_REQUIREMENT,
                        "requirement",
                        requirement.id,
                        reason=_UNRESOLVED_REASONS[entry.status],
                        labels=labels,
                        **_compliance_decision(entry, people),
                    )
                )
            # Blocker 14 (plan item 131, Q1 a): a decision was made, and it
            # says the bid does not meet the requirement. Approved or not
            # (Q3 a): an approval says the decision is right, and going ahead
            # without the requirement is the final gate's choice, recorded by
            # its waiver. partially_compliant is not one (Q2 a): it is an
            # affirmative answer everywhere else, and blocker 2 asks it for
            # valid evidence. A marked or reopened entry keeps its blocker 13
            # or 11 beside this one (Q4 a): they clear differently.
            elif entry.status == "non_compliant":
                mandatory_not_met += 1
                blockers.append(
                    _blocker(
                        MANDATORY_REQUIREMENT_NOT_MET,
                        "requirement",
                        requirement.id,
                        facts={
                            "answered_by": entry.decided_by,
                            "approved": bool(entry.human_approved),
                        },
                        labels=labels,
                        **_compliance_decision(entry, people),
                    )
                )
        counts["requirements_total"] = len(requirements)
        counts["requirements_completed"] = requirements_completed
        counts["requirements_not_checked"] = requirements_not_checked
        counts["mandatory_requirements_unresolved"] = mandatory_unresolved
        counts["mandatory_requirements_not_met"] = mandatory_not_met

        # ------------------------------------------------------------
        # 2. Compliant decision without valid evidence
        #
        # Deliberately a plain Postgres query, NOT graph_service's
        # evaluate_evidence_coverage - that function reads Neo4j-projected
        # facts (deselection/knowledge-item status), which couples it to
        # graph freshness. This blocker asks a narrower, graph-independent
        # question - does this compliance decision rest on ANY evidence_links
        # row that is itself verified+valid - and must stay answerable even
        # when blocker 7 (stale graph) is already true, not be silently
        # entangled with it. Rest on: a valid proof that only an earlier
        # answer cited, or only TenderOS's newer one, does not count.
        #
        # Same batching fix as blocker 1 above, for the sibling N+1: one
        # list_evidence_for_compliance_entries call for every compliance
        # entry at once, instead of list_evidence_for_compliance_entry
        # once per entry inside the loop.
        # ------------------------------------------------------------
        compliance_entries = await uow.compliance.list_compliance_entries_for_tender(tender_id)
        evidence_by_entry = await uow.compliance.list_evidence_for_compliance_entries(
            [e.id for e in compliance_entries]
        )
        # Plan items 89 and 91: a link's stored verified/validity_status are
        # as of the last evaluation that cited it, and nothing rewrites them
        # when its item is archived, its date passes or its profile review
        # changes. So a link with a knowledge item counts only if the item
        # does now (core/evidence_validity.py), read for every link at once
        # (one query), the same judgment the proposal's evidence filter and
        # both traces make. A document excerpt has no item and keeps its
        # stored values. Every generate computes this afresh (plan item 93),
        # so a date passing needs no bump to reach it.
        live = await uow.knowledge.item_validity(
            (
                link.knowledge_item_id
                for links in evidence_by_entry.values()
                for link in links
                if link.knowledge_item_id is not None
            ),
            today_utc(),
        )
        awaiting_approval = 0
        without_valid_evidence = 0
        reopened = 0
        predates_edit = 0
        display_codes = {r.id: r.display_code for r in requirements}
        wording = {r.id: r.requirement_text for r in requirements}
        # PR 55: who changed the wording, for blocker 13. The row that
        # cleared the approval is the system's; the person's own row (the
        # edit, merge or split) was written in the same transaction, so it
        # has the same created_at. Read only when an entry is marked.
        marked = [e for e in compliance_entries if e.requirement_changed_at is not None]
        wording_rows = await uow.audit.list_for_targets(
            tender_id, _WORDING_ACTIONS, {e.requirement_id for e in marked}
        )
        for entry in compliance_entries:
            if not entry.human_approved:
                awaiting_approval += 1
            # No label when the requirement is not in the live list: the
            # sentence then says "a requirement" and never shows an id.
            labels = {"requirement_code": display_codes.get(entry.requirement_id)}
            # Blocker 13 (plan item 127, Q1 a): the decision was made for
            # words the requirement no longer has. It blocks whoever decided
            # it: an analysis decision that is not approved blocks nothing
            # else (plan item 121's finding), and the final gate recomputes
            # this report. Only a person's approve or override clears it.
            # It takes the place of blocker 11 for a reviewer's decision, so
            # the entry has one blocker with the reason that applies.
            if entry.requirement_changed_at is not None:
                predates_edit += 1
                cleared = people.get((_APPROVAL_CLEARED, entry.id))
                changed_by = next(
                    (
                        row
                        for row in wording_rows
                        if cleared is not None
                        and row.target_id == entry.requirement_id
                        and row.created_at == cleared.created_at
                    ),
                    None,
                )
                blockers.append(
                    _blocker(
                        COMPLIANCE_DECISION_PREDATES_EDIT,
                        "compliance_entry",
                        entry.id,
                        facts={
                            "status": entry.status,
                            "requirement_changed_at": entry.requirement_changed_at,
                            # PR 56 (D6): from the stored hash and the
                            # live wording, the rule the compliance
                            # responses serve.
                            "analysed_for_new_wording": analysed_current_wording(
                                entry, wording.get(entry.requirement_id)
                            ),
                        },
                        labels=labels,
                        **_decided("changed_wording", changed_by),
                    )
                )
            # Blocker 11 (plan item 121, Q2 a): a reviewer's decision that a
            # changed analysis answer reopened. An override always approves
            # (compliance_service.override_compliance_entry), so a reviewer's
            # decision is unapproved only once a re-evaluation reopened it; a
            # reviewer part-way through a review has no such entry. Unlike a
            # plain unapproved decision (only counted above), it blocks: its
            # status is the reviewer's, so blockers 1 and 2 may not see it.
            elif entry.decided_by == "reviewer" and not entry.human_approved:
                reopened += 1
                blockers.append(
                    _blocker(
                        REOPENED_COMPLIANCE_DECISION,
                        "compliance_entry",
                        entry.id,
                        facts={
                            "status": entry.status,
                            "automated_status": entry.automated_status,
                        },
                        labels=labels,
                        **_decided("decided", people.get((_OVERRIDE, entry.id))),
                    )
                )
            if entry.status not in _COMPLIANT_STATUSES:
                continue
            evidence = evidence_by_entry.get(entry.id, [])
            has_valid = any(_evidence_counts(e, live) for e in evidence)
            if not has_valid:
                without_valid_evidence += 1
                reason, evidence_facts, evidence_labels = _no_valid_evidence(evidence, live)
                blockers.append(
                    _blocker(
                        COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE,
                        "compliance_entry",
                        entry.id,
                        reason=reason,
                        facts={"status": entry.status, **evidence_facts},
                        labels={**labels, "evidence": evidence_labels},
                        **_compliance_decision(entry, people),
                    )
                )
        counts["compliance_decisions_awaiting_approval"] = awaiting_approval
        counts["requirements_lacking_valid_evidence"] = without_valid_evidence
        counts["compliance_decisions_reopened"] = reopened
        counts["compliance_decisions_predating_edit"] = predates_edit

        # ------------------------------------------------------------
        # 3. Critical red-team finding (reuses B11's own repository query)
        # ------------------------------------------------------------
        open_redteam = await uow.redteam.list_open_for_tender(tender_id, _OPEN_REDTEAM_SEVERITIES)
        for finding in open_redteam:
            if finding.severity == "critical":
                blockers.append(
                    _blocker(
                        CRITICAL_REDTEAM_FINDING,
                        "redteam_finding",
                        finding.id,
                        # A label, not a fact: the model writes its own
                        # categories, so the value is free text, and the
                        # finding's id already says which finding it is.
                        labels={"finding_category": finding.finding_category},
                    )
                )
        counts["critical_major_redteam_findings"] = len(open_redteam)

        # ------------------------------------------------------------
        # 4. Missing mandatory submission item, and 18. a mandatory item that
        # needs another look. One blocker per item, never both.
        #
        # 18 has two reasons, read from the state now. "replaced": the item's
        # document has a newer version, whether the replace sent the item to
        # review or it still says present (a row from before a replace did
        # that, or a match and a replace that crossed). The pack leaves such
        # a file out, so without this blocker a bid could be signed off with
        # a required document not in it. "marked": in review for any other
        # cause; nothing says a person did it.
        #
        # The bid's documents are read here, every version, and used by
        # blockers 9, 10 and 16 too. After the items: a replace that commits
        # between the two reads then shows as "replaced", its true cause.
        # ------------------------------------------------------------
        submission_items = await uow.requirements.list_submission_items_for_tender(tender_id)
        every_version = await uow.documents.list_for_tender(tender_id, include_superseded=True)
        superseded_ids = {doc.id for doc in every_version if doc.superseded_at is not None}
        missing_items = 0
        items_need_review = 0
        for item in submission_items:
            if item.mandatory and item.status in ("needs_review", "present"):
                replaced = item.matched_document_id in superseded_ids
                if replaced or item.status == "needs_review":
                    items_need_review += 1
                    blockers.append(
                        _blocker(
                            SUBMISSION_ITEM_NEEDS_REVIEW,
                            "submission_item",
                            item.id,
                            reason="replaced" if replaced else "marked",
                            labels={"item_name": item.name},
                        )
                    )
            if item.mandatory and item.status == "missing":
                missing_items += 1
                # A decision is behind it only when a person marked the item
                # missing; an item never touched has none.
                status_row = people.get((_SUBMISSION_STATUS, item.id))
                marked_missing = (
                    status_row is not None and (status_row.after or {}).get("status") == "missing"
                )
                blockers.append(
                    _blocker(
                        MISSING_MANDATORY_SUBMISSION_ITEM,
                        "submission_item",
                        item.id,
                        labels={"item_name": item.name},
                        **(_decided("marked_missing", status_row) if marked_missing else {}),
                    )
                )
        counts["missing_submission_artefacts"] = missing_items
        counts["submission_items_need_review"] = items_need_review

        # ------------------------------------------------------------
        # 5. Unapproved required commercial item
        # ------------------------------------------------------------
        pricing_findings = await uow.commercial.list_pricing_findings_for_tender(tender_id)
        open_commercial = 0
        for pf in pricing_findings:
            if pf.resolved:
                continue
            open_commercial += 1
            if pf.severity in _OPEN_COMMERCIAL_SEVERITIES:
                blockers.append(
                    _blocker(
                        UNAPPROVED_REQUIRED_COMMERCIAL_ITEM,
                        "pricing_finding",
                        pf.id,
                        facts={"finding_type": pf.finding_type, "severity": pf.severity},
                    )
                )
        counts["commercial_findings_open"] = open_commercial

        # ------------------------------------------------------------
        # 6. Required role with no human-selected candidate
        # ------------------------------------------------------------
        role_requirements = await uow.talent.list_role_requirements_for_tender(tender_id)
        role_matches_by_role = [
            await uow.talent.list_role_matches_for_role(role.id) for role in role_requirements
        ]
        resource_gaps = 0
        for role, matches in zip(role_requirements, role_matches_by_role, strict=True):
            if not any(m.human_selected for m in matches):
                resource_gaps += 1
                blockers.append(
                    _blocker(
                        ROLE_WITH_NO_SELECTED_CANDIDATE,
                        "role_requirement",
                        role.id,
                        labels={"role_name": role.role_name},
                    )
                )
        counts["resource_gaps"] = resource_gaps

        # ------------------------------------------------------------
        # 6b. A role filled by an employee removed from the roster (plan
        # item 86). Read from the knowledge item now: archiving writes
        # nothing else a report could see. Its own blocker, not a step 6
        # gap, which would tell the user the role has no candidate.
        # ------------------------------------------------------------
        selected = [
            (role, match)
            for role, matches in zip(role_requirements, role_matches_by_role, strict=True)
            for match in matches
            if match.human_selected
        ]
        archived = await uow.knowledge.archived_item_ids(
            match.employee_knowledge_item_id for _, match in selected
        )
        # PR 55: the person's name, asked for only when someone selected has
        # left (archived is empty on most bids, and then this queries
        # nothing).
        removed_names = await uow.knowledge.employee_names(archived)
        removed_selected = 0
        for role, match in selected:
            if match.employee_knowledge_item_id not in archived:
                continue
            removed_selected += 1
            blockers.append(
                _blocker(
                    SELECTED_EMPLOYEE_REMOVED,
                    "role_match",
                    match.id,
                    facts={"employee_item_id": match.employee_knowledge_item_id},
                    labels={
                        "role_name": role.role_name,
                        "person_name": removed_names.get(match.employee_knowledge_item_id),
                    },
                    **_decided("selected", people.get((_ROLE_SELECT, match.id))),
                )
            )
        counts["selected_employees_removed"] = removed_selected

        # ------------------------------------------------------------
        # Proposal claims requiring review (PRD count, not a Build Guide
        # blocker) and open clarifications - both plain counts.
        # ------------------------------------------------------------
        # PR 58 (D7, D9): current claims only, and a second count: factual
        # claims a person's edit cleared, read "as drafted, not checked since
        # the edit" until a redraft. A count, not a blocker. Narrative claims
        # are left out: they were never checked, so "since the edit" says
        # nothing about them.
        current_claims = await uow.proposal.list_current_claims_for_tender(tender_id)
        counts["proposal_claims_needing_review"] = sum(
            1 for c in current_claims if c.grounding_status in ("needs_review", "unsupported")
        )
        counts["proposal_claims_unchecked_since_edit"] = sum(
            1 for c in current_claims if c.is_factual and c.position_status == CLAIM_POSITION_EDITED
        )

        clarifications = await uow.requirements.list_clarification_items_for_tender(tender_id)
        counts["open_clarifications"] = sum(1 for c in clarifications if c.status == "open")

        # ------------------------------------------------------------
        # 8. Red-team review (plan items 94 and 96). Read from the passes
        # recorded by run_red_team, never from the caller: the Readiness
        # page, the run's node and the final gate's approval all ask the same
        # question, so they agree. The question: has a complete pass, graph
        # checks included, seen this state version? A later failed attempt
        # does not undo a complete pass at this version (user decision, Q1):
        # it wrote no findings, so that pass's findings are still current.
        # Otherwise the reason says why, from the newest pass.
        # ------------------------------------------------------------
        if not await uow.redteam.has_complete_pass_at(tender_id, state_version):
            latest_pass = await uow.redteam.latest_pass(tender_id)
            checked_version: int | None = None
            if latest_pass is None:
                reason = "never_run"
            elif latest_pass.outcome == "failed":
                reason = "last_pass_failed"
            elif latest_pass.graph_checks == "skipped":
                reason = "graph_not_checked"
            else:
                # The bid's own version is the report's; the version the
                # pass checked is the fact that differs.
                reason = "older_version"
                checked_version = latest_pass.graph_state_version
            blockers.append(
                _blocker(
                    RED_TEAM_REVIEW_INCOMPLETE,
                    "tender",
                    tender_id,
                    reason=reason,
                    facts={"checked_version": checked_version},
                )
            )

        # ------------------------------------------------------------
        # 9. Documents not parsed (plan item 99). Every current tender
        # document counts. PR 57b: the bid's documents are read once, every
        # version (at blocker 4), and split here: blockers 9 and 10 are over
        # the current ones, and blocker 16 labels a replaced document's
        # requirements from its own (superseded) row. A failed parse says how
        # to retry it.
        # Any other unfinished status is named as it is, never as "still
        # being processed": a document left
        # in uploaded or queued may be stuck. A bid with no documents is
        # blocked too, as a new run is (user decision, Q4).
        # ------------------------------------------------------------
        documents = [doc for doc in every_version if doc.superseded_at is None]
        if not documents:
            blockers.append(
                _blocker(DOCUMENT_NOT_PARSED, "tender", tender_id, reason="no_documents")
            )
        not_parsed = [doc for doc in documents if doc.parse_status != "parsed"]
        # PR 55: a failed document's sentence is its failure code's own (PR
        # 54's six codes), read for the failed ones in one query.
        failure_codes = await uow.documents.failure_codes_for(
            [doc.id for doc in not_parsed if doc.parse_status == "failed"]
        )
        for doc in not_parsed:
            failed = doc.parse_status == "failed"
            blockers.append(
                _blocker(
                    DOCUMENT_NOT_PARSED,
                    "document",
                    doc.id,
                    reason="failed" if failed else "not_finished",
                    facts={
                        "parse_status": doc.parse_status,
                        "failure_code": failure_codes.get(doc.id) if failed else None,
                    },
                    labels={"file_name": doc.filename},
                    # Who added the file is not a decision and is outside
                    # the report's hash: documents.uploaded_by is set null
                    # when the account is deleted, and that must not change
                    # a report's identity.
                    added_by=doc.uploaded_by,
                    added_at=doc.created_at,
                )
            )
        counts["documents_not_parsed"] = len(not_parsed)

        # ------------------------------------------------------------
        # 10. Documents no extraction has read (plan item 104). Each parsed
        # chunk records the extraction task that read it, set when that
        # task completed (migration 033); readiness never guesses from
        # times. Only parsed documents: one not parsed has blocker 9 alone.
        # Only the file's own (parsed) chunks: a synthetic chunk is never
        # extracted. A parsed document with no parsed chunks blocks too
        # (user decision, Q6): a scan whose OCR found nothing looks exactly
        # like an empty file. doc_type picks the wording only, never whether
        # a document blocks (Q4): a renamed amendment must not slip through.
        #
        # One named exception to Q4 (PR 47b, decision 0143): a kind
        # extraction never reads cannot block here, since nothing will ever
        # read it. Since PR 57 that is every kind outside REQUIREMENT_SOURCES
        # (the pricing workbook, a resume, a certificates file, the employee
        # file, the bidder's own document, and any kind the code does not
        # know), where it was the pricing workbook alone. The skip is never
        # silent: each parsed document skipped by kind is counted in
        # documents_skipped_by_kind, which the final gate copies with the
        # other counts. The classifier calls any unrecognised .xlsx a
        # pricing workbook, so a client's spreadsheet of requirements would
        # be skipped too; the count is what shows it, the bid's document
        # list names each document's kind, and a person can now correct it
        # (PATCH /documents/{id}). Blocker 9 (not parsed) still applies to
        # these kinds.
        # ------------------------------------------------------------
        coverage = await uow.documents.extraction_coverage_for_tender(tender_id)
        not_extracted = 0
        skipped_by_kind = 0
        # PR 54: the if-chain that stood here is extraction_state(), which
        # the document reads serve too, so the Documents screen and this
        # blocker cannot disagree (tests/integration/
        # test_readiness_unchanged.py pins which documents block and why).
        for doc in documents:
            total, unread = coverage.get(doc.id, (0, 0))
            state = extraction_state(doc.parse_status, doc.doc_type, total, unread)
            if state == "not_a_requirement_source":
                skipped_by_kind += 1
                continue
            if state not in EXTRACTION_STATES_BLOCKING:
                continue
            # The blocking states are the blocker's reasons, by the same
            # names (no_text, not_read, partly_read). The parts counted are
            # facts for partly_read only, the one sentence that says them.
            # An amendment's sentence ends on reviewing what it changes;
            # never for no_text, which has no requirements to review.
            partly = state == "partly_read"
            not_extracted += 1
            blockers.append(
                _blocker(
                    DOCUMENT_NOT_EXTRACTED,
                    "document",
                    doc.id,
                    reason=state,
                    facts={
                        "parts_unread": unread if partly else None,
                        "parts_total": total if partly else None,
                        "amendment": state != "no_text" and doc.doc_type == "amendment",
                    },
                    labels={"file_name": doc.filename},
                    added_by=doc.uploaded_by,
                    added_at=doc.created_at,
                )
            )
        counts["documents_not_extracted"] = not_extracted
        counts["documents_skipped_by_kind"] = skipped_by_kind

        # ------------------------------------------------------------
        # 16. Requirements whose source needs a person's review (PR 57). A
        # requirement holds a source mark while something is true of its
        # primary source that means it may not belong to the bid as written
        # (domain/requirement_source.py). In PR 57 one such state exists:
        # the source's document is of a kind extraction does not read
        # (not_a_source), because a person gave it that kind after the
        # requirement was read, or because it was read from a workbook
        # before workbooks stopped being read (migration 059 marked those).
        # The requirement is kept; a person confirms, edits or sets aside
        # each one, and that clears its mark.
        #
        # One blocker per document and reason, not per requirement: a
        # workbook can hold dozens, and the cause is the document's. The
        # reason is the stored mark. The kind is the document's now, read
        # here and not stored with the mark, so the sentence stays true if
        # the kind moves between two kinds that are both not sources. A kind
        # the code does not know is stored as no kind: a stored kind is free
        # text, and a blocker's fact never is.
        #
        # Mandatory or not, reviewed before or not: every marked live
        # requirement counts. Set-aside requirements hold no mark.
        # ------------------------------------------------------------
        documents_by_id = {doc.id: doc for doc in every_version}
        source_needs_review = 0
        source_marks = await uow.requirements.source_marks_by_document(tender_id)
        for document_id, mark_reason, requirement_count in source_marks:
            source_needs_review += requirement_count
            source_doc = documents_by_id.get(document_id)
            kind = source_doc.doc_type if source_doc is not None else None
            blockers.append(
                _blocker(
                    REQUIREMENT_SOURCE_NEEDS_REVIEW,
                    "document",
                    document_id,
                    reason=mark_reason,
                    facts={
                        "requirement_count": requirement_count,
                        "document_kind": kind if kind in DOCUMENT_KINDS else None,
                    },
                    labels={"file_name": source_doc.filename if source_doc is not None else None},
                    added_by=source_doc.uploaded_by if source_doc is not None else None,
                    added_at=source_doc.created_at if source_doc is not None else None,
                )
            )
        counts["requirements_source_needs_review"] = source_needs_review

        # ------------------------------------------------------------
        # 12. A knowledge change not applied (plan item 124, the user's
        # addition). A selection change's reanalysis re-evaluates the
        # compliance decisions and claims the item touches and looks for
        # graph contradictions; one that failed left them not reflecting
        # the change, with nothing on screen. Blocks while the item's latest
        # failed claim has no completed claim at a later state version: a
        # later change of the same item, completed, re-ran it. A claim
        # failing moves no state version, and needs none: the final gate's
        # approval recomputes readiness (plan item 93, W2), so a blocker
        # that appears after the last report reaches the gate.
        #
        # The sentence (readiness_wording) says the item's selection now and both steps of a
        # re-run in order (PR 40's review): "change it again" would leave a
        # person who deselected the item with it selected. The selection is
        # read as the Knowledge selections page reads it: selected only
        # where the bid's row says so, no row being not selected.
        # ------------------------------------------------------------
        not_applied = await uow.reanalysis_claims.items_not_applied(tender_id)
        not_applied_items = await uow.knowledge.get_knowledge_items(not_applied)
        # PR 55: every selection row of the bid, not only the selected ones,
        # so the blocker can say who made the change and when. "Selected
        # now" is still only where the row says so, no row being not
        # selected. selected_by and deselected_by are plain foreign keys
        # (no ON DELETE), so they never change under a report.
        selection_rows = (
            await uow.knowledge.list_selections_for_tender(tender_id) if not_applied else []
        )
        selections = {s.knowledge_item_id: s for s in selection_rows}
        for knowledge_item_id in not_applied:
            known = not_applied_items.get(knowledge_item_id)
            selection = selections.get(knowledge_item_id)
            selected_now = selection is not None and selection.selected
            decision: dict[str, Any] = {}
            if selection is not None and selected_now and selection.selected_by is not None:
                decision = {
                    "decision_kind": "selected",
                    "decided_by": selection.selected_by,
                    "decided_at": selection.selected_at,
                }
            elif selection is not None and not selected_now and selection.deselected_by is not None:
                decision = {
                    "decision_kind": "deselected",
                    "decided_by": selection.deselected_by,
                    "decided_at": selection.deselected_at,
                }
            if known is None:
                # The item no longer exists: it cannot be selected again, so
                # the sentence offers only the waiver and names nothing.
                reason = "item_gone"
            else:
                reason = "item_selected" if selected_now else "item_deselected"
            blockers.append(
                _blocker(
                    REANALYSIS_NOT_APPLIED,
                    "knowledge_item",
                    knowledge_item_id,
                    reason=reason,
                    labels={"item_title": known.title if known is not None else None},
                    **decision,
                )
            )

        # ------------------------------------------------------------
        # 17. Claims not grounded again after a compliance change (PR 63).
        # A compliance answer's change leaves the bid's claim_regrounding
        # operation queued (claim_regrounding.py); while one is queued or
        # running nothing is shown here (the sign-off refuses with
        # CLAIMS_REGROUNDING instead, so this list does not flicker for the
        # second a pass takes). The newest one failed, with none active: the
        # claims' grounding is unknown since the change, so this blocks, and
        # it is not waivable (readiness_blockers.NOT_WAIVABLE): its remedy
        # is Check again. A later operation that succeeds clears it; a
        # failure moves no state version and needs none, as for item 12.
        latest_regrounding = await uow.operations.latest(tender_id, CLAIM_REGROUNDING_KIND)
        if latest_regrounding is not None and latest_regrounding.status == "failed":
            blockers.append(_blocker(CLAIMS_NOT_REGROUNDED, "tender", tender_id, reason="failed"))

    # ------------------------------------------------------------
    # 7. Stale graph projection (reuses graph_service.check_freshness
    # directly - "when graph checks are required" reads as "whenever
    # project_graph sits in this run's fixed path," true unconditionally
    # in the current topology; see the B12 plan's Q5/design notes).
    # ------------------------------------------------------------
    # Plan item 85 (folded into 93): through check_freshness_with_retry, so a
    # TransientError (a read overlapping a projection) is retried instead of
    # becoming "could not be verified"; an outage still fails fast. Since
    # item 93 that blocker is not stored for good at this version either:
    # the next generate after Neo4j recovers stores a new report.
    try:
        await check_freshness_with_retry(tender_id)
    except GraphStaleError as stale:
        blockers.append(_blocker(STALE_GRAPH_PROJECTION, "tender", tender_id, reason="behind"))
        await _log_stale_projection_blocker(stale)
    except Exception:
        # check_freshness reaches Neo4j - a driver error, connection
        # failure, or timeout is a different failure mode than a
        # genuinely-stale-but-reachable graph, and previously wasn't
        # caught at all: it would propagate out of this function, losing
        # every blocker already computed from Postgres (1-6, 8) along with
        # it, and readiness_generation_node would fail the whole run over
        # an outage in a store readiness only asks ONE narrow question of.
        # Fail closed instead - same posture as a genuinely stale graph
        # (this tender is not ready), distinct wording so a reader can tell
        # "confirmed stale" from "couldn't check." The neo4j driver
        # (graph_projection/driver.py) has explicit timeouts since B16:
        # connection_timeout=5 for the TCP connect and
        # connection_acquisition_timeout=10, which since driver 6 spans
        # getting a connection from the pool or opening a new one, so an
        # outage surfaces here in about 10 s (read in code, not measured).
        logger.exception("graph freshness check failed for tender %s", tender_id)
        blockers.append(_blocker(STALE_GRAPH_PROJECTION, "tender", tender_id, reason="unreachable"))

    ready = not blockers

    async with UnitOfWork() as uow:
        # Re-read state_version right before persisting - the value
        # captured at the top of this function is now potentially minutes
        # old (Postgres reads, then a separate Neo4j round-trip, all
        # awaited in between). If something bumped it in the meantime,
        # what was just computed no longer describes the tender's CURRENT
        # state - returning None tells evaluate_readiness's own retry
        # wrapper to recompute fresh against the new version, rather than
        # this function silently persisting a report under a version
        # number that may already be behind reality.
        #
        # Plan item 120 (Q2 a): read under the tender's row lock (FOR NO KEY
        # UPDATE, the lock a state-version bump takes), held to the commit.
        # A second generate for this tender waits here, so its generation
        # comes after this one commits: one tender's generations follow
        # commit order, and "latest" is the last report committed. A bump in
        # flight finishes first, so the version compared is the committed
        # one. Only the version read, the upsert and its read-back run under
        # it; the reads above are outside. No caller holds this lock in
        # another session meanwhile (the route, the run's node and the
        # final gate's approval each call this with no session open).
        current_tender = await uow.tenders.get_for_update(tender_id)
        if current_tender is None:
            raise TenderNotFoundError(f"Tender {tender_id} not found")
        if current_tender.state_version != state_version:
            return None

        # Plan item 93: computed on every generate, and stored as one row
        # per distinct content at this version. The upsert reuses the row
        # that already has this content, or appends one, and either way
        # makes it the newest, so the current report always describes what
        # was just computed. Two concurrent generates of the same content
        # meet on uq_readiness_report_content and end on one row.
        report = await uow.readiness.upsert_report(
            tender_id,
            state_version,
            report_content_hash(ready, blockers, counts),
            counts,
            blockers,
            ready,
        )
        await uow.commit()
        return _result_from_report(report)


async def get_report(report_id: uuid.UUID) -> ReadinessResult | None:
    # final_gate_node's own read - the EXACT report readiness_generation_
    # node just persisted this run (state["readiness_report_id"]), not
    # possibly a newer one, though in the current single-threaded-per-run
    # topology those are always the same report anyway.
    async with UnitOfWork() as uow:
        report = await uow.readiness.get(report_id)
    return _result_from_report(report) if report is not None else None


async def get_latest_readiness(tender_id: uuid.UUID) -> ReadinessResult | None:
    # The current report: the newest generated or reused (plan item 93,
    # ordered by generation since plan item 120). Read by GET
    # /tenders/{id}/readiness (the Readiness page) and by the final gate's
    # approval in routes/gates.py, which reads it before its own generate
    # and refuses when the generate lands on a different report. None means
    # no report was ever generated for this tender.
    async with UnitOfWork() as uow:
        report = await uow.readiness.get_latest_for_tender(tender_id)
    return _result_from_report(report) if report is not None else None


async def final_check_is_current(tender_id: uuid.UUID) -> bool:
    """Whether a complete final check has seen the bid as it is now: the
    question blocker 8 asks, at the bid's state version now and not at any
    report's. It says nothing about what the check found.

    Asked on every answer and never stored with a report: a report describes
    the version it was generated at, and the bid moves on without it. So it
    is not in the report's content hash either."""
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
        if tender is None:
            return False
        return await uow.redteam.has_complete_pass_at(tender_id, tender.state_version)
