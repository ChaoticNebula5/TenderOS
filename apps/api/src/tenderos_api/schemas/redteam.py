from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel


class FindingClaimResponse(BaseModel):
    """PR 58 (D11): where the claim a finding points at is. The span is in
    code points into the section row's content (client.ts converts). Read
    `retired` first: a retired claim has no span, and its position_status is
    what it was when it was retired. `current` is false for a retired claim
    and for one on an earlier version of its section; such a finding is
    closed by the next full red-team pass."""

    claim_id: UUID
    section_id: UUID
    section_name: str
    section_version: int
    span_start: int | None
    span_end: int | None
    position_status: str
    retired: bool
    current: bool

    model_config = {"from_attributes": True}


class RedteamFindingResponse(BaseModel):
    id: UUID
    tender_id: UUID
    target_type: str
    target_id: UUID | None
    finding_category: str
    severity: str
    finding_text: str
    rebuttal: str | None
    evidence_refs: list[Any]
    violated_condition: str
    resolved: bool
    resolution_note: str | None
    created_at: datetime
    # PR 58 (D11): set for a finding on a proposal claim whose row exists;
    # null otherwise.
    claim: FindingClaimResponse | None = None

    model_config = {"from_attributes": True}


class ResolveFindingRequest(BaseModel):
    resolution_note: str | None = None
