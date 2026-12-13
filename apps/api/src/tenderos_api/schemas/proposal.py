from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field

from tenderos_api.schemas.sources import EvidenceSourceFields

# PR 58 (D8.4): the longest section text a person's edit may save.
SECTION_CONTENT_MAX_LENGTH = 20_000


class ProposalSectionResponse(BaseModel):
    id: UUID
    tender_id: UUID
    section_name: str
    content: str
    version: int
    status: str
    created_at: datetime
    updated_at: datetime
    # PR 52 (migration 056): the person who last edited this row's content
    # and when ("Edited by you just now"), with their name (PR 49). Null for
    # a row no person has edited, a redraft's new row included.
    last_edited_by: UUID | None = None
    last_edited_by_name: str | None = None
    last_edited_at: datetime | None = None

    model_config = {"from_attributes": True}


class ProposalClaimResponse(BaseModel):
    """B13 addition: GET /proposal/sections/{section_id}/claims. Screen 13's
    only way to discover which claim ids exist in a section - see
    proposal_service.list_claims_for_section's own docstring for why this
    didn't already exist. List-item shape only (no evidence/trace fields);
    ProposalClaimTraceResponse below is what a click on one of these opens.
    """

    id: UUID
    section_id: UUID
    claim_text: str
    claim_type: str
    is_factual: bool
    claim_kind: str
    grounding_status: str
    # PR 58 (B9): where the claim is in its section's content, in code points
    # (client.ts converts for the browser). Located: the span is set. Edited:
    # a person's edit changed its text or edges, span null, "not checked
    # since the edit". Not located: no span was drafted. Not recorded:
    # drafted before positions existed. A retired claim (an in-place
    # redraft stopped returning it) has no span, and position_status is
    # what it was when it was retired: read retired_at first.
    span_start: int | None
    span_end: int | None
    position_status: str
    retired_at: datetime | None

    model_config = {"from_attributes": True}


class PatchProposalSectionRequest(BaseModel):
    """G10's PATCH /proposal/sections/{section_id} - a human editing drafted
    content. content is the only editable field: this route changes prose,
    not grounding - re-running claim enforcement is what /proposal/generate
    is for, not an editor's PATCH.

    PR 58 (D8.4): at most 20,000 code points (Python's len, the unit claim
    positions are in), refused with 422 before the route takes any lock.
    The edit's linear rule was measured at this cap.
    """

    content: str = Field(max_length=SECTION_CONTENT_MAX_LENGTH)


class ClaimEvidenceTraceResponse(EvidenceSourceFields):
    """One evidence link on the claim trace, in either list. PR 53: the
    fields are the shared set (schemas/sources.py), the same the compliance
    trace serves, so it gains the page, the headings and the sheet with the
    rest. A resolved pricing finding's note is an excerpt here: null with
    text_withheld set for a role without view_pricing."""


class ClaimPersonTraceResponse(BaseModel):
    """PR 62: one person the claim cites or names, judged now (see
    domain/services/proposal_service.py::TracePerson). Name and title only,
    which view_knowledge already shows every role that reads the trace."""

    knowledge_item_id: UUID
    name: str | None
    current_title: str | None
    selected_roles: list[str] = Field(default_factory=list)
    counts: bool
    # not_on_bid, not_selected, missing, expired, withdrawn or unverified;
    # null when the person backs the claim.
    reason: str | None
    cited: bool


class ProposalClaimTraceResponse(BaseModel):
    claim_id: UUID
    claim_text: str
    claim_type: str
    is_factual: bool
    claim_kind: str
    grounding_status: str
    section_id: UUID
    section_name: str
    requirement_ids: list[UUID] = Field(default_factory=list)
    employee_knowledge_item_ids: list[UUID] = Field(default_factory=list)
    evidence: list[ClaimEvidenceTraceResponse] = Field(default_factory=list)
    # Re-derived at view time from the claim's own section - what's
    # CURRENTLY in scope, not a record of what was available when drafting
    # ran, and never overlapping with `evidence` above. See
    # domain/services/proposal_service.py::ProposalClaimTrace for the full
    # rationale.
    currently_in_scope_evidence: list[ClaimEvidenceTraceResponse] = Field(default_factory=list)
    section_is_data_gated: bool = True
    # PR 58: as on ProposalClaimResponse, plus whether the claim is current
    # (not retired, and on the latest version of its section).
    position_status: str
    retired_at: datetime | None
    current: bool
    # PR 62: the people the claim cites or names; whether its words were
    # checked against one person's record; for a factual claim, the words
    # nothing backed.
    people: list[ClaimPersonTraceResponse] = Field(default_factory=list)
    record_checked: bool = False
    unbacked_words: list[str] = Field(default_factory=list)
