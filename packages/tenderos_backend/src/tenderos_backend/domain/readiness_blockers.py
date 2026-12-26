"""What a readiness blocker is made of, and the report's content hash
(PR 55, decision 0151).

A blocker is stored as facts, never as a sentence:

    category      one of the eighteen below
    reason        which cause, where a category has more than one; else None
    target_type   what it is about ("requirement", "document", ...)
    target_id     that row's id, or None
    facts         machine values only: codes, flags, numbers, dates, ids
    decision_kind what a person did that is behind it ("decided", ...), or
                  "analysed" when the answer is TenderOS's own; else None
    decided_by    that person's user id (a real decision only)
    decided_at    when they did it
    analysed_at   when TenderOS last answered (decision_kind "analysed")
    added_by      who added the file (document blockers; not a decision)
    added_at      when
    labels        display values: a requirement's code, a file's name, a
                  role's name, an item's title

The sentence a person reads is built from these when the API answers
(domain/readiness_wording.py) and is stored nowhere in a report.

The hash (report_content_hash) is what makes two reports at one version the
same report: the final gate's approval refuses when readiness is no longer
the report the approver saw. It reads only HASHED_KEYS. It never reads
labels, added_by, added_at or analysed_at, and there is no sentence to read:

- wording can change in any later change and no report's identity moves;
- deleting an uploader's account (documents.uploaded_by is ON DELETE SET
  NULL) or renaming a role does not change a report's identity;
- a re-evaluation that reaches the same answer moves analysed_at only.

A fact cannot be free text: every fact key is declared in FACTS with its
kind, and blocker() refuses an undeclared key or a value of another kind.
"""

import json
import re
import uuid
from collections.abc import Mapping
from datetime import date, datetime
from typing import Any

from tenderos_backend.core.hashing import sha256_hex

# The eighteen categories, in alphabetical order (their order here means
# nothing). Each is described where readiness_service.py computes it.
CLAIMS_NOT_REGROUNDED = "claims_not_regrounded"
COMPLIANCE_DECISION_PREDATES_EDIT = "compliance_decision_predates_edit"
COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE = "compliant_decision_without_valid_evidence"
CRITICAL_REDTEAM_FINDING = "critical_redteam_finding"
DOCUMENT_NOT_EXTRACTED = "document_not_extracted"
DOCUMENT_NOT_PARSED = "document_not_parsed"
MANDATORY_REQUIREMENT_NOT_MET = "mandatory_requirement_not_met"
MISSING_MANDATORY_SUBMISSION_ITEM = "missing_mandatory_submission_item"
REANALYSIS_NOT_APPLIED = "reanalysis_not_applied"
RED_TEAM_REVIEW_INCOMPLETE = "red_team_review_incomplete"
REOPENED_COMPLIANCE_DECISION = "reopened_compliance_decision"
REQUIREMENT_SOURCE_NEEDS_REVIEW = "requirement_source_needs_review"
ROLE_WITH_NO_SELECTED_CANDIDATE = "role_with_no_selected_candidate"
SELECTED_EMPLOYEE_REMOVED = "selected_employee_removed"
STALE_GRAPH_PROJECTION = "stale_graph_projection"
SUBMISSION_ITEM_NEEDS_REVIEW = "submission_item_needs_review"
UNAPPROVED_REQUIRED_COMMERCIAL_ITEM = "unapproved_required_commercial_item"
UNRESOLVED_MANDATORY_REQUIREMENT = "unresolved_mandatory_requirement"

# Every reason a category can have. (None,) is a category with one cause.
REASONS: dict[str, tuple[str | None, ...]] = {
    UNRESOLVED_MANDATORY_REQUIREMENT: (
        "not_checked",
        "not_reviewed",
        "needs_clarification",
        "no_evidence",
    ),
    MANDATORY_REQUIREMENT_NOT_MET: (None,),
    COMPLIANCE_DECISION_PREDATES_EDIT: (None,),
    REOPENED_COMPLIANCE_DECISION: (None,),
    COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE: ("none_valid", "expired", "unverified", "withdrawn"),
    CRITICAL_REDTEAM_FINDING: (None,),
    MISSING_MANDATORY_SUBMISSION_ITEM: (None,),
    # A category of its own, not a reason of the one above: a title goes by
    # category, and "missing" would be untrue of a document that is there and
    # has to be looked at. Both reasons are states now, never what somebody
    # did: the matched document has a newer version, or the item is in
    # review for any other cause.
    SUBMISSION_ITEM_NEEDS_REVIEW: ("replaced", "marked"),
    UNAPPROVED_REQUIRED_COMMERCIAL_ITEM: (None,),
    ROLE_WITH_NO_SELECTED_CANDIDATE: (None,),
    SELECTED_EMPLOYEE_REMOVED: (None,),
    RED_TEAM_REVIEW_INCOMPLETE: (
        "never_run",
        "last_pass_failed",
        "graph_not_checked",
        "older_version",
    ),
    DOCUMENT_NOT_PARSED: ("no_documents", "failed", "not_finished"),
    DOCUMENT_NOT_EXTRACTED: ("no_text", "not_read", "partly_read"),
    REANALYSIS_NOT_APPLIED: ("item_selected", "item_deselected", "item_gone"),
    # PR 57: the reason is the requirement's stored source mark
    # (domain/requirement_source.py), a state of its source and never what
    # somebody did. PR 57b: all three, since migration 060 added the
    # columns that make replaced and text_gone true.
    REQUIREMENT_SOURCE_NEEDS_REVIEW: ("not_a_source", "replaced", "text_gone"),
    STALE_GRAPH_PROJECTION: ("behind", "unreachable"),
    # PR 63: the bid's newest claim_regrounding operation failed, and none
    # is active.
    CLAIMS_NOT_REGROUNDED: ("failed",),
}

# PR 63: the categories the sign-off's waiver cannot pass. Every other
# category is waivable, as before; a waiver over a blocker here is refused
# (routes/gates.py, READINESS_NOT_WAIVABLE), and without one the sign-off is
# refused as for any blocker (READINESS_NOT_WAIVED). claims_not_regrounded
# means the claims' grounding is unknown since a compliance change, so no
# one can judge it to waive it; its remedy is Check again.
NOT_WAIVABLE: frozenset[str] = frozenset({CLAIMS_NOT_REGROUNDED})

# The kinds a fact can be. None is always allowed.
CODE = "code"  # a short identifier from the code's own lists, never a sentence
FLAG = "flag"
NUMBER = "number"
DATES = "dates"  # a list of calendar dates
INSTANT = "instant"
ID = "id"
IDS = "ids"

# Every fact key each category may carry, with its kind. A category not
# listed here carries no facts: its category, reason and target say it all.
FACTS: dict[str, dict[str, str]] = {
    MANDATORY_REQUIREMENT_NOT_MET: {"answered_by": CODE, "approved": FLAG},
    # analysed_for_new_wording (PR 56, D6): whether TenderOS has analysed
    # the wording the requirement has now. It changes what the blocker says
    # (analyse it again, or approve the new answer), so it is a fact and is
    # hashed: a report holding this blocker gets a new identity when a check
    # of the new wording lands.
    COMPLIANCE_DECISION_PREDATES_EDIT: {
        "status": CODE,
        "requirement_changed_at": INSTANT,
        "analysed_for_new_wording": FLAG,
    },
    REOPENED_COMPLIANCE_DECISION: {"status": CODE, "automated_status": CODE},
    COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE: {
        "status": CODE,
        "evidence_item_ids": IDS,
        "expired_on": DATES,
    },
    UNAPPROVED_REQUIRED_COMMERCIAL_ITEM: {"finding_type": CODE, "severity": CODE},
    SELECTED_EMPLOYEE_REMOVED: {"employee_item_id": ID},
    RED_TEAM_REVIEW_INCOMPLETE: {"checked_version": NUMBER},
    DOCUMENT_NOT_PARSED: {"parse_status": CODE, "failure_code": CODE},
    DOCUMENT_NOT_EXTRACTED: {"parts_unread": NUMBER, "parts_total": NUMBER, "amendment": FLAG},
    # PR 57: one blocker per document and reason. requirement_count is how
    # many of the document's live requirements hold the mark; document_kind
    # is the kind the document has when readiness is generated (None for a
    # kind the code does not know: a stored kind is free text, and a fact
    # never is). Both are hashed: a requirement confirmed, or the kind moved,
    # is a different report.
    REQUIREMENT_SOURCE_NEEDS_REVIEW: {"requirement_count": NUMBER, "document_kind": CODE},
}

# What a person did that is behind a blocker, or "analysed" for TenderOS's
# own answer (no person; analysed_at holds the time, outside the hash).
ANALYSED = "analysed"
DECISION_KINDS = frozenset(
    {
        "decided",  # a reviewer's own compliance answer (an override)
        "approved",  # a person approved the analysis's answer
        "changed_wording",  # an edit, merge or split changed the requirement's words
        "selected",  # a person, or a knowledge item, was selected for the bid
        "deselected",
        "marked_missing",
        ANALYSED,
    }
)

# The only keys of a blocker the hash reads.
HASHED_KEYS = (
    "category",
    "reason",
    "target_type",
    "target_id",
    "facts",
    "decision_kind",
    "decided_by",
    "decided_at",
)

HASH_PREFIX = "v2:"

_CODE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,63}$")


def _fact(category: str, key: str, kind: str, value: Any) -> Any:
    """One fact as it is stored, or TypeError when it is not of its kind."""
    if value is None:
        return None
    ok: bool
    stored: Any
    if kind == CODE:
        ok, stored = isinstance(value, str) and bool(_CODE.match(value)), value
    elif kind == FLAG:
        ok, stored = isinstance(value, bool), value
    elif kind == NUMBER:
        ok, stored = isinstance(value, int) and not isinstance(value, bool), value
    elif kind == INSTANT:
        ok = isinstance(value, datetime) and value.tzinfo is not None
        stored = value.isoformat() if ok else None
    elif kind == ID:
        ok = isinstance(value, uuid.UUID)
        stored = str(value)
    elif kind == IDS:
        ok = isinstance(value, list) and all(isinstance(v, uuid.UUID) for v in value)
        stored = sorted(str(v) for v in value) if ok else None
    elif kind == DATES:
        ok = isinstance(value, list) and all(
            isinstance(v, date) and not isinstance(v, datetime) for v in value
        )
        stored = sorted(v.isoformat() for v in value) if ok else None
    else:
        raise TypeError(f"{category}.{key}: unknown fact kind {kind!r}")
    if not ok:
        raise TypeError(f"{category}.{key} is not a {kind}: {value!r}")
    return stored


def blocker(
    category: str,
    target_type: str,
    target_id: uuid.UUID | None,
    *,
    reason: str | None = None,
    facts: Mapping[str, Any] | None = None,
    labels: Mapping[str, Any] | None = None,
    decision_kind: str | None = None,
    decided_by: uuid.UUID | None = None,
    decided_at: datetime | None = None,
    analysed_at: datetime | None = None,
    added_by: uuid.UUID | None = None,
    added_at: datetime | None = None,
) -> dict[str, Any]:
    """One blocker as readiness_reports.blockers stores it. Refuses a
    category, reason, fact or decision kind that is not declared above, so
    the wording table (which covers exactly REASONS) always has a sentence
    for what is stored, and nothing free-form reaches the hash."""
    if category not in REASONS:
        raise ValueError(f"unknown blocker category {category!r}")
    if reason not in REASONS[category]:
        raise ValueError(f"{category} has no reason {reason!r}")
    declared = FACTS.get(category, {})
    given = dict(facts or {})
    unknown = set(given) - set(declared)
    if unknown:
        raise ValueError(f"{category} has no fact {sorted(unknown)}")
    if decision_kind is not None and decision_kind not in DECISION_KINDS:
        raise ValueError(f"unknown decision kind {decision_kind!r}")
    if decided_by is not None and decision_kind in (None, ANALYSED):
        raise ValueError("decided_by is for a person's decision")
    return {
        "category": category,
        "reason": reason,
        "target_type": target_type,
        "target_id": str(target_id) if target_id else None,
        "facts": {key: _fact(category, key, declared[key], given[key]) for key in sorted(given)},
        "decision_kind": decision_kind,
        "decided_by": str(decided_by) if decided_by else None,
        "decided_at": decided_at.isoformat() if decided_at else None,
        "analysed_at": analysed_at.isoformat() if analysed_at else None,
        "added_by": str(added_by) if added_by else None,
        "added_at": added_at.isoformat() if added_at else None,
        "labels": dict(labels or {}),
    }


def is_stored_wording(stored: Mapping[str, Any]) -> bool:
    """A blocker stored before PR 55: it holds its sentence ("message") and
    no facts. Reports and final gate payloads written before then keep that
    shape; nothing rewrites them."""
    return "facts" not in stored


def report_content_hash(ready: bool, blockers: list[dict[str, Any]], counts: dict[str, int]) -> str:
    """What makes two reports at one version the same report (plan item 93;
    this definition, v2, since PR 55).

    Canonical JSON (sorted keys, no whitespace) over ready, the counts, and
    each blocker's HASHED_KEYS only, then SHA-256, stored as "v2:" + hex so
    the definition a row was hashed under can be read off the row. A key the
    list does not name is not read, whatever a blocker carries: a label, a
    name, a sentence and who added a file can all change without the hash
    moving. Blocker order is not content.

    Rows stored before PR 55 hold a hash over their sentences (no prefix)
    or, before migration 030, 'legacy-' + id. Neither can equal a v2 value,
    so a generate after PR 55 always stores a new row beside such a row.
    """
    content = [{key: stored.get(key) for key in HASHED_KEYS} for stored in blockers]
    ordered = sorted(content, key=lambda b: json.dumps(b, sort_keys=True, ensure_ascii=False))
    canonical = json.dumps(
        {"v": 2, "ready": ready, "blockers": ordered, "counts": counts},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return HASH_PREFIX + sha256_hex(canonical.encode("utf-8"))
