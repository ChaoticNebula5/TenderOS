"""A bid's history: which audit actions it shows, and how (PR 52, decision 0148).

Every audit action the code writes is in exactly one of two lists, and
tests/unit/test_history_actions.py fails when one is in neither, in both, or
when a list names an action nothing writes. So a new action can neither leak
into a bid's history nor go missing from it without a decision here.

- HISTORY_ACTIONS: the stored action, the key the API serves for it (a
  stable name a screen turns into a sentence; the stored strings can change
  under it), its family (rows group within a family, d below) and whether
  it is pricing (served only to roles holding view_pricing).
- NOT_SHOWN: every other action, each with its reason.

Decision 6: an entry carries keys, actors, times, counts and target labels.
The history read never selects before, after or metadata, so no value and
no person's note (a note can hold anything, figures included) can reach it.

Grouping (the read's one SQL statement, db/repositories/history.py): over
the bid's visible rows, newest first by (created_at, id), a row starts a new
entry when its actor, its family, its run (TenderOS rows only) or a gap of
more than GROUP_GAP to the newer row differs. Each break depends only on a
row and its newer neighbour, so a page that ends at the oldest row of its
last entry can be continued below that row and gives the same entries the
whole list would: no entry is split or served twice.
"""

import base64
import binascii
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from tenderos_backend.domain.run_endings import ACTION_RUN_REAPED, ACTION_RUN_TIMED_OUT

# PR 52, user: 10 minutes between adjacent rows.
GROUP_GAP = timedelta(minutes=10)
# Target labels per action key in one entry, newest first.
MAX_LABELS_PER_KEY = 3
DEFAULT_PAGE_SIZE = 20
MAX_PAGE_SIZE = 50
# A requirement's opening words, as queues show them (item 66's planner's
# calls: the code and the opening words, no short titles).
LABEL_TEXT_CHARS = 80

# Actor types that are TenderOS rather than a person. One actor: TenderOS's
# rows group together whatever the type says.
TENDEROS_ACTOR_TYPES = frozenset({"agent", "system"})

FAMILIES = (
    "bid",
    "documents",
    "run",
    "tenderos_work",
    "requirements",
    "submission_items",
    "compliance",
    "team",
    "knowledge",
    "proposal",
    "red_team",
    "reviews",
    "pricing",
)

# The bid status a PATCH set, by its new status (PR 52, user): each is its
# own action, so history reads "marked the bid submitted" from the action
# itself, never from an after value. Back to "created" is a reopening.
TENDER_STATUS_ACTIONS: dict[str, str] = {
    "submitted": "tender_status_submitted",
    "withdrawn": "tender_status_withdrawn",
    "won": "tender_status_won",
    "lost": "tender_status_lost",
    "created": "tender_status_reopened",
}
# Any other bid fact a PATCH changed (name, client, tender number, the
# estimated value, the due): one row, whichever and however many.
TENDER_DETAILS_EDIT = "tender_details_edit"
# TenderOS finished a task (WorkflowRepository.mark_task_completed).
TASK_COMPLETED = "task_completed"
# A person chose a knowledge item for a bid, or excluded it (an item never
# chosen included), written only when that changes the selection
# (knowledge_service.record_knowledge_selection_in_uow).
KNOWLEDGE_SELECT = "knowledge_select"
KNOWLEDGE_DESELECT = "knowledge_deselect"


@dataclass(frozen=True)
class Shown:
    key: str
    family: str
    pricing: bool = False


HISTORY_ACTIONS: dict[str, Shown] = {
    # The bid
    "create_tender": Shown("bid_created", "bid"),
    TENDER_STATUS_ACTIONS["submitted"]: Shown("bid_marked_submitted", "bid"),
    TENDER_STATUS_ACTIONS["withdrawn"]: Shown("bid_marked_withdrawn", "bid"),
    TENDER_STATUS_ACTIONS["won"]: Shown("bid_marked_won", "bid"),
    TENDER_STATUS_ACTIONS["lost"]: Shown("bid_marked_lost", "bid"),
    TENDER_STATUS_ACTIONS["created"]: Shown("bid_reopened", "bid"),
    # The estimated value is a bid fact (PR 50), not pricing.
    TENDER_DETAILS_EDIT: Shown("bid_details_edited", "bid"),
    # PR 61: a person asked for the bid's submission pack to be built. The
    # request, written with its operation; every member may see that a pack
    # was asked for, though only the bid manager and admin may open one.
    # Its target is the bid, so it has no label.
    "submission_pack_request": Shown("submission_pack_requested", "bid"),
    # PR 63: a person asked for the proposal's claims to be checked again
    # against the bid's compliance answers (Check again, after a regrounding
    # failed). Whether it worked is the operation's status and the readiness
    # report; this line says only that it was asked for.
    "claim_regrounding_request": Shown("claims_check_again_requested", "bid"),
    # Documents: every member's (decision 10), a workbook included. The
    # label is the file name; a document record holds no figure.
    "upload_client_docs": Shown("document_added", "documents"),
    # PR 57: processing a document again is its own line. Until then it
    # wrote the upload's action, so the history said a document was added
    # each time; rows written before PR 57 still read that way.
    "document_reprocess": Shown("document_processed_again", "documents"),
    # PR 57: a person gave a document its kind. Not pricing: the kind is on
    # the document's record, which every member reads. The two kinds are in
    # before and after, which this read never serves.
    "document_kind_change": Shown("document_kind_changed", "documents"),
    # PR 57b: a newer version of a document, and a document removed. Not
    # pricing for the same reason: a workbook's record is every member's.
    # The row of a removal names a document that is gone, so its label is
    # null, as for any target removed since (PR 52).
    "document_replace": Shown("document_replaced", "documents"),
    "document_remove": Shown("document_removed", "documents"),
    # The run
    "create_workflow_run": Shown("run_started", "run"),
    "cancel_workflow_run": Shown("run_cancelled", "run"),
    ACTION_RUN_REAPED: Shown("run_stopped_worker_lost", "run"),
    ACTION_RUN_TIMED_OUT: Shown("run_stopped_timed_out", "run"),
    # TenderOS's own work. Checking pricing is every member's (PR 52, user):
    # no figure, and the commercial review it leads to is every member's.
    TASK_COMPLETED: Shown("work_finished", "tenderos_work"),
    # PR 61: TenderOS built the bid's submission pack. That one was built,
    # never what it holds: the row's after names its state and size, which
    # this read does not serve. Its target is the bid, so no label.
    "submission_pack_built": Shown("submission_pack_built", "tenderos_work"),
    # Requirements. A confirm sent without action= is stored as an edit.
    "requirement_confirm": Shown("requirement_confirmed", "requirements"),
    "requirement_reject": Shown("requirement_set_aside", "requirements"),
    # PR 55: a set-aside requirement brought back.
    "requirement_restore": Shown("requirement_restored", "requirements"),
    "requirement_edit": Shown("requirement_edited", "requirements"),
    "requirement_merge": Shown("requirements_merged", "requirements"),
    "requirement_split": Shown("requirement_split", "requirements"),
    # A person asked for one requirement to be checked against its page
    # again. The request, not what the check found.
    "requirement_check_request": Shown("requirement_check_requested", "requirements"),
    "submission_item_status_change": Shown("submission_item_changed", "submission_items"),
    # Compliance
    "compliance_approve": Shown("compliance_approved", "compliance"),
    # Several met answers approved in one act: a row for each, so each says
    # who confirmed it, and its own key, so a page can say it was one act.
    "compliance_confirm_many": Shown("compliance_confirmed_together", "compliance"),
    "compliance_override": Shown("compliance_overridden", "compliance"),
    # A person gave up the answer in effect for TenderOS's own. Not an
    # override: the answer is TenderOS's afterwards.
    "compliance_take_tenderos_answer": Shown("compliance_tenderos_answer_taken", "compliance"),
    "compliance_approval_cleared_on_reevaluation": Shown(
        "compliance_approval_cleared_on_reevaluation", "compliance"
    ),
    "compliance_approval_cleared_on_requirement_edit": Shown(
        "compliance_approval_cleared_on_requirement_edit", "compliance"
    ),
    # PR 56: a person asked for one requirement's compliance to be checked
    # again. The request, not its result: a cleared approval has its own
    # row above, and an answer that changes nothing has nothing to say.
    "compliance_check_request": Shown("compliance_check_requested", "compliance"),
    # The team and the bid's knowledge: names and titles every member reads.
    "role_select": Shown("candidate_selected", "team"),
    "role_deselect": Shown("candidate_deselected", "team"),
    KNOWLEDGE_SELECT: Shown("knowledge_selected", "knowledge"),
    KNOWLEDGE_DESELECT: Shown("knowledge_deselected", "knowledge"),
    # PR 56: a person asked for a failed knowledge change to be applied
    # again. The shown key says what the person did; whether it worked is
    # the new attempt's status on the claims read.
    "reanalysis_rerun_request": Shown("knowledge_change_reapply_requested", "knowledge"),
    # The proposal and the red team
    "proposal_section_edit": Shown("proposal_section_edited", "proposal"),
    "redteam_finding_resolve": Shown("redteam_finding_resolved", "red_team"),
    # Reviews: every member's through the gates API, the commercial review
    # included (PR 52, user). The label is the review type and its decision.
    "record_gate_decision": Shown("review_decided", "reviews"),
    # PR 59 (B10, D16): a review sent back, its step to run again with the
    # person's note. Its own key, because unlike a decision it does not end
    # the review: the review reopens. The label is the review type and its
    # status (changes_requested). The audit row holds the note; history never
    # serves it (decision 6).
    "gate_sent_back": Shown("review_sent_back", "reviews"),
    # Pricing: a pricing finding is pricing data (view_pricing guards the
    # findings read); its existence, type and sheet say where the prices
    # are wrong.
    "pricing_finding_resolve": Shown("pricing_finding_resolved", "pricing", pricing=True),
    # PR 57: a person said whether a workbook's figures are rupees, lakhs or
    # crores. Pricing: it says how to read the prices. Its target is the
    # workbook's document, so the label is the file name.
    "pricing_unit_set": Shown("pricing_unit_set", "pricing", pricing=True),
}

NOT_SHOWN: dict[str, str] = {
    # About a person or a membership, never one bid (no tender id).
    "register": "a person signing up",
    "update_display_name": "a person's own name",
    "add_membership": "the organization's members",
    "change_member_role": "the organization's members",
    "remove_membership": "the organization's members",
    # The organization's knowledge library, shared by every bid (no tender
    # id). Choosing an item for a bid is knowledge_select, shown above.
    "upload_knowledge_docs": "the organization's knowledge library",
    "knowledge_item_edit": "the organization's knowledge library",
    "knowledge_import_item_approve": "the organization's knowledge library",
    "knowledge_import_item_reject": "the organization's knowledge library",
    "knowledge_import_item_retry": "the organization's knowledge library",
    "knowledge_import_item_project_links_retry": "the organization's knowledge library",
    "employee_master_apply": "the organization's talent library",
    "employee_resume_merge": "the organization's talent library",
    "employee_resume_replace": "the organization's talent library",
    "employee_profile_edit": "the organization's talent library",
    "employee_verify": "the organization's talent library",
    # PR 54 (decision 0150): who opened, or was refused, a need-to-know
    # file (a pricing workbook, a resume, the employee master). A workbook's
    # rows carry the bid's id, and are still not its history: the history
    # is every member's, and "the commercial reviewer opened the workbook"
    # is the organization's access record, kept for whoever audits it.
    "document_file_open": "the organization's record of who opened a need-to-know file",
    "document_file_refuse": "the organization's record of who opened a need-to-know file",
    # PR 61 (D12): who downloaded a bid's submission pack. An access record,
    # like a file opening: kept for whoever audits it, not the bid's history.
    "submission_pack_download": "an access record, like a file opening",
}

ACTION_KEYS: tuple[str, ...] = tuple(shown.key for shown in HISTORY_ACTIONS.values())


def is_tenderos(actor_type: str) -> bool:
    return actor_type in TENDEROS_ACTOR_TYPES


@dataclass(frozen=True)
class Cursor:
    """The oldest row of the last entry a page served. The next page reads
    rows strictly older than it."""

    created_at: datetime
    id: uuid.UUID


class InvalidCursorError(ValueError):
    pass


def encode_cursor(cursor: Cursor) -> str:
    raw = f"{cursor.created_at.isoformat()}|{cursor.id}".encode()
    return base64.urlsafe_b64encode(raw).decode("ascii")


def decode_cursor(value: str) -> Cursor:
    """The cursor a page gave, or InvalidCursorError (the route's 422)."""
    try:
        raw = base64.urlsafe_b64decode(value.encode("ascii")).decode()
        at, row_id = raw.split("|")
        created_at = datetime.fromisoformat(at)
        if created_at.tzinfo is None:
            raise ValueError("a cursor's time carries its offset")
        return Cursor(created_at, uuid.UUID(row_id))
    except (ValueError, UnicodeError, binascii.Error) as exc:
        raise InvalidCursorError("not a history cursor") from exc
