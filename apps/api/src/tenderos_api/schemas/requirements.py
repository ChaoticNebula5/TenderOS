from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field
from tenderos_backend.agents.schemas.requirements import RequirementCategory

from tenderos_api.schemas.sources import SourceCitation, SourceLocation


class RequirementBase(BaseModel):
    """A requirement's own fields. The two responses below add its
    citations: places only, or places with text (PR 53)."""

    id: UUID
    tender_id: UUID
    display_code: str
    requirement_text: str
    category: str
    mandatory: bool
    source_chunk_id: UUID
    # Plan item 125: every chunk the requirement was found in, the primary
    # citation (source_chunk_id) first. A requirement the chunker's overlap
    # put in two neighbouring chunks has both. Filled by the routes'
    # _responses, never read off the ORM row.
    source_chunk_ids: list[UUID] = Field(default_factory=list)
    confidence: float | None
    verified: bool
    # Plan item 59, Q5 (PR 21): when the last verdict was written. With
    # verified false, null is "not verified yet" and a time is "verification
    # failed".
    verification_checked_at: datetime | None
    human_reviewed: bool
    rejected_at: datetime | None
    # PR 55: whether the requirement has a compliance entry. False is "not
    # checked for compliance yet": compliance analysis reads live
    # requirements only, so one set aside before it ran and then restored
    # has none until a new run. Filled by the routes (one query for the
    # whole list), never read off the ORM row.
    compliance_checked: bool = False
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class RequirementResponse(RequirementBase):
    """The requirements list (PR 53, decision 0149). Each citation is a
    place with no text: the file, its kind, and the page, sheet or headings,
    in the order of source_chunk_ids. A screen that shows the source text
    reads the single requirement."""

    citations: list[SourceLocation] = Field(default_factory=list)


class RequirementDetailResponse(RequirementBase):
    """One requirement: the single read, and what PATCH, verify, merge and
    split answer with (PR 53). Each citation carries the chunk's text as the
    caller's role may read it; text from a need-to-know document is null
    with text_withheld set, on the writes too (a role that may edit a
    requirement does not for that reason read the pricing workbook)."""

    citations: list[SourceCitation] = Field(default_factory=list)


class PatchRequirementRequest(BaseModel):
    """G5's PATCH /requirements/{id} - covers confirm/edit/reject (PRD 10.3)
    in one body shape, and since PR 55 restore. `action=None` with no field
    edits is a bare confirm; `action="reject"` sets the requirement aside
    and `action="restore"` brings a set-aside one back. Both ignore any
    field edits sent with them.

    PR 55: a request that changes nothing and has no `notes` writes nothing
    and answers with the requirement as it is; with `notes`, the note is
    recorded."""

    requirement_text: str | None = None
    category: RequirementCategory | None = None
    mandatory: bool | None = None
    action: str | None = Field(default=None, pattern="^(confirm|reject|restore)$")
    notes: str | None = None


class MergeRequirementsRequest(BaseModel):
    requirement_ids: list[UUID] = Field(min_length=2)
    merged_text: str
    category: RequirementCategory
    mandatory: bool


class SplitItemRequest(BaseModel):
    requirement_text: str
    category: RequirementCategory | None = None
    mandatory: bool | None = None


class SplitRequirementRequest(BaseModel):
    """POST /requirements/{id}/split.

    PR 55: `expected_text` is required: the requirement's wording as the
    person saw it, sent back unchanged. The server compares it with the
    stored wording, exactly, and answers 409 REQUIREMENT_TEXT_CHANGED when
    they differ (a second click of the same split, or an edit in between),
    writing nothing."""

    expected_text: str
    new_items: list[SplitItemRequest] = Field(min_length=2)


class SubmissionItemResponse(BaseModel):
    id: UUID
    tender_id: UUID
    name: str
    mandatory: bool
    status: str
    source_chunk_id: UUID | None
    matched_document_id: UUID | None

    model_config = {"from_attributes": True}


class PatchSubmissionItemRequest(BaseModel):
    """The write path readiness_service.py's missing_mandatory_submission_item
    blocker (and redteam_checks.py's identically-named finding) have both
    been waiting on since B5 - see requirement_service.patch_submission_item.
    """

    status: Literal["missing", "present", "needs_review", "not_applicable"]
    matched_document_id: UUID | None = None
