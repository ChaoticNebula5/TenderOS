from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel

# reanalysis_claim.REANALYSIS_FAILURE_CODES as a type, so the OpenAPI schema
# and client.ts name the four. tests/unit/test_reanalysis_failure_codes.py
# compares it with the model's tuple.
ReanalysisFailureCode = Literal["EVALUATION_FAILED", "GRAPH_STALE", "INTERNAL_ERROR", "WORKER_LOST"]
ReanalysisClaimStatus = Literal["running", "completed", "failed"]


class ReanalysisClaimResponse(BaseModel):
    """PR 56: one attempt at applying a knowledge item's selection change to
    a bid (a reanalysis claim), as the Knowledge selections screen lists it.

    Nothing of the claim's machinery is served: no claim token, no lease,
    no reaper's rule. failure_code is one of four fixed codes and
    failure_message its fixed sentence, never an exception's name or text."""

    id: UUID
    knowledge_item_id: UUID
    # Null when the knowledge item no longer exists.
    item_title: str | None
    # The bid's state version at the selection change: the change's
    # identity, the same on every attempt at it.
    state_version: int
    # 1 for TenderOS's own attempt after the change; 2 and up for a
    # person's re-run.
    attempt: int
    status: ReanalysisClaimStatus
    started_at: datetime
    completed_at: datetime | None
    failed_at: datetime | None
    # Both null unless status is "failed".
    failure_code: ReanalysisFailureCode | None
    failure_message: str | None
    # This row is what readiness's "knowledge change not applied" blocker is
    # about: its item's last ended attempt, and it failed.
    blocks_readiness: bool
    # The caller may ask for this row to be applied again now
    # (POST /reanalysis-claims/{id}/rerun): it blocks readiness, its item
    # still exists, no re-run of it is running, and the caller's role may
    # start one.
    can_rerun: bool
    # The item's queued or running re-run, to follow, on the blocking row.
    rerun_operation_id: UUID | None


class ReanalysisClaimListResponse(BaseModel):
    claims: list[ReanalysisClaimResponse]
    # Pass back as ?cursor= for the older page; null on the last page.
    next_cursor: str | None
