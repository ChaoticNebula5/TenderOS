"""A bid's history (PR 52, decision 0148): GET /tenders/{tender_id}/history.

An entry is rows grouped on the server: one actor, one family, close in
time (domain/history.py). It carries action keys, the actor, times, counts
and target labels a screen can show. Never a before or after value, a
metadata field or a person's note: the read never selects them.

The key and family lists are written out here, and
tests/unit/test_history_schema.py holds them equal to domain/history.py and
to apps/web/src/api/client.ts.
"""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel

HistoryFamily = Literal[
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
]

HistoryActionKey = Literal[
    "bid_created",
    "bid_marked_submitted",
    "bid_marked_withdrawn",
    "bid_marked_won",
    "bid_marked_lost",
    "bid_reopened",
    "bid_details_edited",
    "submission_pack_requested",
    "claims_check_again_requested",
    "document_added",
    "document_processed_again",
    "document_kind_changed",
    "document_replaced",
    "document_removed",
    "run_started",
    "run_cancelled",
    "run_stopped_worker_lost",
    "run_stopped_timed_out",
    "work_finished",
    "submission_pack_built",
    "requirement_confirmed",
    "requirement_set_aside",
    "requirement_restored",
    "requirement_edited",
    "requirements_merged",
    "requirement_split",
    "requirement_check_requested",
    "submission_item_changed",
    "compliance_approved",
    "compliance_confirmed_together",
    "compliance_overridden",
    "compliance_tenderos_answer_taken",
    "compliance_approval_cleared_on_reevaluation",
    "compliance_approval_cleared_on_requirement_edit",
    "compliance_check_requested",
    "candidate_selected",
    "candidate_deselected",
    "knowledge_selected",
    "knowledge_deselected",
    "knowledge_change_reapply_requested",
    "proposal_section_edited",
    "redteam_finding_resolved",
    "review_decided",
    "review_sent_back",
    "pricing_finding_resolved",
    "pricing_unit_set",
]

# What a label names, by target:
# - document: name = file name
# - requirement, compliance_entry: code = the requirement's code, name = its
#   opening words
# - proposal_section: name = the section's name
# - approval_gate: name = the review type, detail = its decision (the
#   gate's status, as the gates API serves it)
# - role_match: name = the role, detail = the person chosen
# - redteam_finding: name = its category
# - submission_item: name = the item
# - pricing_finding: name = its type, detail = the sheet (pricing roles only)
# - knowledge_item: name = its title, detail = its type
# - workflow_task: name = the task type ("compliance_analysis")
# A target since removed has its kind and id and no name.
HistoryTargetKind = Literal[
    "document",
    "requirement",
    "compliance_entry",
    "proposal_section",
    "approval_gate",
    "role_match",
    "redteam_finding",
    "submission_item",
    "pricing_finding",
    "knowledge_item",
    "workflow_task",
]


class HistoryActor(BaseModel):
    """A person (user_id and display_name, PR 49) or TenderOS (both null)."""

    kind: Literal["person", "tenderos"]
    user_id: UUID | None
    display_name: str | None


class HistoryTargetLabel(BaseModel):
    kind: HistoryTargetKind
    id: UUID
    name: str | None
    code: str | None
    detail: str | None


class BidHistoryEntry(BaseModel):
    # The entry's newest row: stable across reads.
    id: UUID
    family: HistoryFamily
    actor: HistoryActor
    # The newest and the oldest row's time.
    at: datetime
    first_at: datetime
    count: int
    counts: dict[HistoryActionKey, int]
    # Per key, up to three targets, newest first.
    labels: dict[HistoryActionKey, list[HistoryTargetLabel]]


class BidHistoryPage(BaseModel):
    entries: list[BidHistoryEntry]
    # Pass back as ?cursor= for the next, older page; null on the last.
    next_cursor: str | None
