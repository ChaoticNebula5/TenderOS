"""The words a person reads for a readiness blocker (PR 55, decision 0151).

readiness_service.py decides the facts and stores them
(domain/readiness_blockers.py); this module turns one stored blocker into a
title and a sentence when the API answers. It reads no database and is
stored nowhere, and the report's content hash never reads it, so any
sentence here can be reworded at any time and no report changes identity.

Rules for every title and sentence:

- no raw id, no code name and no status name: a status is said in the
  redesign's words (Met, Partly met, Not met), a finding's category or type
  through the label tables below;
- the redesign's names for the screens' work: "the final check", never
  "red team"; "sign off with a waiver";
- who decided and when is its own line (decision_line), built with the
  person's name by the API when it answers. A name can change and an
  account can go, so no name is stored in a report.

One row per (category, reason) in readiness_blockers.REASONS, no more and
no fewer (tests/unit/test_readiness_wording.py).
"""

from collections.abc import Mapping
from datetime import date, datetime
from typing import Any, NamedTuple

from tenderos_backend.core.ist import to_ist
from tenderos_backend.domain import ingestion_failures
from tenderos_backend.domain import readiness_blockers as rb


class Wording(NamedTuple):
    title: str
    message: str


TITLES: dict[str, str] = {
    rb.UNRESOLVED_MANDATORY_REQUIREMENT: "Mandatory requirement has no answer",
    rb.MANDATORY_REQUIREMENT_NOT_MET: "Mandatory requirement marked Not met",
    rb.COMPLIANCE_DECISION_PREDATES_EDIT: "Wording changed after its answer",
    rb.REOPENED_COMPLIANCE_DECISION: "Compliance answer reopened",
    rb.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE: "Answer without valid evidence",
    rb.CRITICAL_REDTEAM_FINDING: "Critical problem open in the proposal",
    rb.MISSING_MANDATORY_SUBMISSION_ITEM: "Required submission document missing",
    rb.SUBMISSION_ITEM_NEEDS_REVIEW: "Required submission document needs another look",
    rb.UNAPPROVED_REQUIRED_COMMERCIAL_ITEM: "Serious pricing issue open",
    rb.ROLE_WITH_NO_SELECTED_CANDIDATE: "Role with nobody selected",
    rb.SELECTED_EMPLOYEE_REMOVED: "Selected person left the roster",
    rb.RED_TEAM_REVIEW_INCOMPLETE: "Final check not complete",
    rb.DOCUMENT_NOT_PARSED: "Document not read",
    rb.DOCUMENT_NOT_EXTRACTED: "Requirements not taken from a document",
    rb.REANALYSIS_NOT_APPLIED: "Knowledge change not applied",
    rb.REQUIREMENT_SOURCE_NEEDS_REVIEW: "Requirements to check against their file",
    rb.STALE_GRAPH_PROJECTION: "Links out of date",
    rb.CLAIMS_NOT_REGROUNDED: "Claims not checked again",
}

# A blocker stored before PR 55 whose category this table does not know.
UNKNOWN_TITLE = "Readiness blocker"

# A compliance status in the redesign's words.
STATUS_WORDS: dict[str, str] = {
    "fully_compliant": "Met",
    "partially_compliant": "Partly met",
    "non_compliant": "Not met",
    "not_reviewed": "Not reviewed",
    "clarification_required": "Needs clarification",
    "evidence_unavailable": "No evidence",
}
UNKNOWN_STATUS = "an answer"

# A final-check finding's category, as it reads after "Open problem: ".
# These are the categories the code itself writes (redteam_checks.py and
# graph_service.GRAPH_CONTRADICTION_CATEGORIES) and the ones the model has
# been seen to write. The model's category is a free string, so any other
# value reads UNKNOWN_FINDING; the raw value is never shown.
FINDING_WORDS: dict[str, str] = {
    "deselected_fact_in_use": "a deselected knowledge item that is still used",
    "removed_employee_committed": "a person removed from the roster who is still named",
    "archived_employee_selected": "a selected person who has left the roster",
    "unsupported_claim": "a claim with no support",
    "unsupported_grounded_claim": "a claim whose support no longer holds",
    "missed_mandatory_requirement": "a mandatory requirement the proposal does not answer",
    "expired_certification": "a certification that has expired",
    "missing_mandatory_submission_item": "a required submission document that is missing",
    "pricing_mismatch": "a price that differs from the price workbook",
    "role_qualification_gap": "a selected person who does not meet a role's qualification",
    "internal_inconsistency": "a contradiction inside the proposal",
    "requirement_misalignment": "a claim that does not match its requirement",
    "vague_claim": "a claim that is too vague",
    "overstated_claim": "a claim that overstates",
}
UNKNOWN_FINDING = "a critical problem the final check found"

# A pricing finding's type (the check constraint's eight), as it starts a
# sentence.
PRICING_WORDS: dict[str, str] = {
    "missing_cell": "A missing price",
    "formula_error": "A formula error",
    "wrong_total": "A total that does not add up",
    "currency_mismatch": "A currency mismatch",
    "duplicate_cost": "A cost counted twice",
    "cross_doc_mismatch": "A price that differs between documents",
    "unpriced_requirement": "A requirement with no price",
    "needs_human_review": "A price that needs a person's check",
}
UNKNOWN_PRICING = "A pricing issue"

# PR 57: a document's kind as it reads after "It is ", for every kind
# requirement extraction does not read (core.document_kinds.
# NOT_REQUIREMENT_SOURCES; tests/unit/test_readiness_wording.py holds the two
# together). A stored kind is free text, so any other value reads
# UNKNOWN_KIND and the raw value is never shown.
KIND_WORDS: dict[str, str] = {
    "pricing_workbook": "a pricing workbook",
    "resume": "a resume",
    "certification_documents": "a certificates file",
    "employee_master": "an employee file",
    "capability_statement": "a capability statement",
    "bidder_document": "one of your own documents",
    "company_registration": "a registration",
    "company_certificate": "a company certificate",
    "company_policy": "a policy",
    "completion_certificate": "a completion certificate",
    "audited_accounts": "a set of audited accounts",
    "turnover_certificate": "a turnover certificate",
    "bank_guarantee": "a bank guarantee or bank letter",
    "tax_paper": "a tax paper",
    "company_unsorted": "a company paper that is not sorted yet",
}
UNKNOWN_KIND = "a document of a kind TenderOS does not know"

_NEW_RUN = (
    "Start a new run on the Upload page to take them. If a run is still open, first cancel "
    "it there or request changes at its review."
)
_AMENDMENT = " Then review the requirements it changes."
_NOT_REFLECTED = "so compliance answers, approvals and the proposal's support may not reflect it."
_WAIVE = "sign off with a waiver and give the reason."

_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def _day(value: date) -> str:
    return f"{value.day} {_MONTHS[value.month - 1]} {value.year}"


def _status(code: Any) -> str:
    return STATUS_WORDS.get(code, UNKNOWN_STATUS)


def _quoted(labels: Mapping[str, Any], key: str, missing: str) -> str:
    """A label in quotes, or plain words when the report has none (the row
    it named is gone)."""
    value = labels.get(key)
    return f"'{value}'" if value else missing


def _evidence_parts(reason: str, labels: Mapping[str, Any]) -> str:
    parts = []
    for item in labels.get("evidence") or []:
        name = f"'{item.get('title') or 'untitled'}'"
        if reason == "expired":
            expired_on = item.get("expired_on")
            when = f" on {_day(date.fromisoformat(expired_on))}" if expired_on else ""
            parts.append(f"{name} expired{when}")
        elif reason == "unverified":
            parts.append(f"{name} is not verified")
        else:
            parts.append(f"{name} was withdrawn")
    return " and ".join(parts)


def _sentence(stored: Mapping[str, Any]) -> str:
    category, reason = stored["category"], stored.get("reason")
    facts: Mapping[str, Any] = stored.get("facts") or {}
    labels: Mapping[str, Any] = stored.get("labels") or {}
    req = labels.get("requirement_code") or "A requirement"
    req_inline = labels.get("requirement_code") or "a requirement"
    file = _quoted(labels, "file_name", "A document")
    role = _quoted(labels, "role_name", "A role")
    # The same two inside a sentence.
    file_inline = _quoted(labels, "file_name", "a document")
    role_inline = _quoted(labels, "role_name", "a role")

    if category == rb.UNRESOLVED_MANDATORY_REQUIREMENT:
        if reason == "not_checked":
            # PR 56: one requirement can be checked by itself.
            return (
                f"{req} is mandatory and has not been checked for compliance yet. "
                "Check it on the Requirements page, or start a new run."
            )
        if reason == "needs_clarification":
            return (
                f"{req} is mandatory and is waiting on a clarification. Decide it on the "
                "Compliance page when the answer is in."
            )
        if reason == "no_evidence":
            return (
                f"{req} is mandatory and no evidence was found for it. Add evidence, or "
                "decide it on the Compliance page."
            )
        return (
            f"{req} is mandatory and has no compliance answer yet. Decide it on the "
            "Compliance page."
        )
    if category == rb.MANDATORY_REQUIREMENT_NOT_MET:
        return (
            f"{req} is mandatory and marked Not met. If that is wrong, change it on the "
            f"Compliance page. To submit without meeting it, {_WAIVE}"
        )
    if category == rb.COMPLIANCE_DECISION_PREDATES_EDIT:
        # PR 56 (D6): two cases, by whether TenderOS has analysed the
        # wording the requirement has now. Either way a person still has to
        # decide: an analysis answer is not a person's decision. A blocker
        # stored before the fact existed has none and reads as not analysed.
        if facts.get("analysed_for_new_wording"):
            return (
                f"The wording of {req_inline} changed, and TenderOS has analysed the new "
                "wording. Approve its answer on the Compliance page, or change it."
            )
        return (
            f"The wording of {req_inline} changed after its compliance answer was given. "
            "Analyse it again, or check the answer against the new wording, then approve it "
            "or change it on the Compliance page."
        )
    if category == rb.REOPENED_COMPLIANCE_DECISION:
        return (
            f"TenderOS now says {_status(facts.get('automated_status'))} for {req_inline}; the "
            f"reviewer's answer is {_status(facts.get('status'))}. Approve the answer again or "
            "change it on the Compliance page."
        )
    if category == rb.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE:
        marked = f"{req} is marked {_status(facts.get('status'))} but"
        parts = _evidence_parts(reason, labels) if reason and reason != "none_valid" else ""
        if not parts:
            return f"{marked} has no verified, currently valid evidence."
        return f"{marked} its evidence {parts}."
    if category == rb.CRITICAL_REDTEAM_FINDING:
        finding = FINDING_WORDS.get(str(labels.get("finding_category")), UNKNOWN_FINDING)
        return f"Open problem: {finding}. Resolve it on the Final check page."
    if category == rb.MISSING_MANDATORY_SUBMISSION_ITEM:
        return f"{_quoted(labels, 'item_name', 'A submission document')} is required and missing."
    if category == rb.SUBMISSION_ITEM_NEEDS_REVIEW:
        if reason == "replaced":
            item = _quoted(labels, "item_name", "a submission document")
            return f"The file chosen for {item} has a newer version. Choose its file again."
        item = _quoted(labels, "item_name", "A submission document")
        return f"{item} is required and needs another look."
    if category == rb.UNAPPROVED_REQUIRED_COMMERCIAL_ITEM:
        finding = PRICING_WORDS.get(str(facts.get("finding_type")), UNKNOWN_PRICING)
        return f"{finding} in the price workbook is not resolved."
    if category == rb.ROLE_WITH_NO_SELECTED_CANDIDATE:
        return f"{role} has nobody selected."
    if category == rb.SELECTED_EMPLOYEE_REMOVED:
        person = labels.get("person_name")
        if person:
            who = f"{person}, selected for {role_inline},"
        else:
            who = f"The person selected for {role_inline}"
        return f"{who} has left the roster. Select someone else."
    if category == rb.RED_TEAM_REVIEW_INCOMPLETE:
        if reason == "never_run":
            return "The final check has not run for this bid. Run the final check."
        if reason == "last_pass_failed":
            return "The last final check failed. Run the final check again."
        if reason == "graph_not_checked":
            return (
                "The last final check could not read the links between requirements, evidence "
                "and the proposal. Run the final check again."
            )
        return "The bid changed after the last final check. Run the final check again."
    if category == rb.DOCUMENT_NOT_PARSED:
        if reason == "no_documents":
            return "The bid has no documents."
        if reason == "failed":
            why = ingestion_failures.message_for(facts.get("failure_code"))
            return f"{file} could not be read. {why or 'Process the document again.'}"
        # Never "is still being read": a document left waiting may be stuck
        # (plan item 99), so the sentence claims no progress.
        return f"{file} has not been read yet. If this does not change, process the document again."
    if category == rb.DOCUMENT_NOT_EXTRACTED:
        if reason == "no_text":
            return (
                f"{file} has no readable text, so no requirements could be taken from it. "
                "Check the file; a scan may not have been read."
            )
        if reason == "not_read":
            sentence = f"Requirements have not been taken from {file_inline}. {_NEW_RUN}"
        else:
            sentence = (
                f"{file} changed after requirements were taken: {facts.get('parts_unread')} of "
                f"{facts.get('parts_total')} parts have not been read. {_NEW_RUN}"
            )
        return sentence + (_AMENDMENT if facts.get("amendment") else "")
    if category == rb.REANALYSIS_NOT_APPLIED:
        if reason == "item_gone":
            return (
                "A change to a knowledge item that no longer exists was not applied to this "
                f"bid, {_NOT_REFLECTED} It cannot be applied again. To go on, {_WAIVE}"
            )
        item = _quoted(labels, "item_title", "a knowledge item")
        failed = f"The change to {item} was not applied to this bid, {_NOT_REFLECTED}"
        # PR 56: the failed change can be applied again by itself (the
        # re-run), so the remedy is no longer two selection changes.
        again = "Apply the change again on the Knowledge selections page."
        if reason == "item_selected":
            return f"{failed} It is selected for this bid. {again}"
        return f"{failed} It is not selected for this bid. {again}"
    if category == rb.CLAIMS_NOT_REGROUNDED:
        # PR 63: not waivable (rb.NOT_WAIVABLE), so the sentence offers only
        # its remedy, never the waiver.
        return (
            "A compliance answer changed, and the proposal's claims could not be checked "
            "against it again, so whether each is still supported is not known. "
            "Check them again on this page."
        )
    if category == rb.REQUIREMENT_SOURCE_NEEDS_REVIEW:
        # PR 57, PR 57b. Each sentence says what is true of the source NOW,
        # and none says how it came to be: a requirement can hold the mark
        # from the event itself, from being written after it, from a
        # restore, as a split's later part, or because its mark moved from
        # another cause. "Took" holds for a split's later part too: its
        # source is the extraction's. The kind is the document's own at the
        # time readiness was generated.
        count = facts.get("requirement_count")
        one = count == 1
        took = "TenderOS took 1 requirement" if one else f"TenderOS took {count} requirements"
        if reason == "replaced":
            # "Word for word": only a requirement adoption can match is kept
            # by a new run.
            if one:
                return (
                    f"{took} from {file_inline}, which has been replaced by a newer version. "
                    "A new run keeps it if it finds it again in the newer version, word for "
                    "word. Otherwise confirm, edit or set it aside."
                )
            return (
                f"{took} from {file_inline}, which has been replaced by a newer version. A new "
                "run keeps any it finds again in the newer version, word for word. Confirm, "
                "edit or set aside the others."
            )
        act = "Confirm, edit or set it aside." if one else "Confirm, edit or set aside each one."
        if reason == "text_gone":
            return f"{took} from text it no longer finds in {file_inline}. {act}"
        kind = KIND_WORDS.get(str(facts.get("document_kind")), UNKNOWN_KIND)
        return (
            f"{took} from {file_inline}, which is {kind}. Requirements are not taken from that "
            f"kind of file. {act}"
        )
    if category == rb.STALE_GRAPH_PROJECTION:
        if reason == "unreachable":
            return (
                "The links between requirements, evidence and the proposal could not be "
                "checked: the graph store did not answer. Check readiness again."
            )
        # What rebuilds them (checked in PR 55): a run's own step, and the
        # Graph page, which asks for a rebuild when a trace it opens finds
        # them behind. A state change alone does not, and neither does
        # checking readiness again.
        return (
            "The links between requirements, evidence and the proposal are behind the bid. "
            "A run rebuilds them, and so does opening a trace on the Graph page. Then check "
            "readiness again."
        )
    raise KeyError(category)


def render(stored: Mapping[str, Any]) -> Wording:
    """The title and sentence for one stored blocker. A blocker stored
    before PR 55 holds its own sentence and no facts: it keeps that
    sentence, under its category's title."""
    title = TITLES.get(stored.get("category", ""), UNKNOWN_TITLE)
    if rb.is_stored_wording(stored):
        return Wording(title, str(stored.get("message") or ""))
    return Wording(title, _sentence(stored))


def when_ist(instant: str | datetime) -> str:
    """An instant as a person in India reads it: "3 Dec 2026, 14:05 IST"."""
    value = datetime.fromisoformat(instant) if isinstance(instant, str) else instant
    local = to_ist(value)
    return f"{_day(local.date())}, {local:%H:%M} IST"


_DECISION_VERBS: dict[str, str] = {
    "decided": "Decided",
    "approved": "Approved",
    "changed_wording": "Wording changed",
    "selected": "Selected",
    "deselected": "Deselected",
    "marked_missing": "Marked missing",
}


def decision_line(stored: Mapping[str, Any], name: str | None) -> str | None:
    """Who made the decision behind a blocker and when, as one line, or None
    when no decision is behind it. `name` is the person's name as the API
    read it now; None (the account is gone) leaves the person out and never
    shows the id."""
    kind = stored.get("decision_kind")
    if kind == rb.ANALYSED:
        at = stored.get("analysed_at")
        return f"Answered by TenderOS on {when_ist(at)}." if at else "Answered by TenderOS."
    verb = _DECISION_VERBS.get(kind or "")
    at = stored.get("decided_at")
    if verb is None or at is None:
        return None
    by = f" by {name}" if name else ""
    return f"{verb}{by} on {when_ist(at)}."


def added_line(stored: Mapping[str, Any], name: str | None) -> str | None:
    """Who added a document blocker's file and when. Not a decision, and not
    in the report's hash."""
    at = stored.get("added_at")
    if at is None:
        return None
    by = f" by {name}" if name else ""
    return f"Added{by} on {when_ist(at)}."
