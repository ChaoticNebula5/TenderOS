from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator
from tenderos_backend.agents.schemas.requirements import RequirementCategory
from tenderos_backend.domain.requirement_look import NeedsLook
from tenderos_backend.domain.services.requirement_service import (
    SUBMISSION_ITEM_STATUSES_WITHOUT_FILE,
    ReviewKind,
)

from tenderos_api.schemas.sources import SourceCitation, SourceLocation


class LastReviewResponse(BaseModel):
    """What a person last did to a requirement: who, and when. "changed" is
    an edit that changed its wording, category or mandatory flag; any other
    confirm or edit is "confirmed". display_name is null for a person who no
    longer has an account."""

    what: ReviewKind
    user_id: UUID
    display_name: str | None
    at: datetime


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
    # Migration 066: the last check's two answers, whether the page says it
    # and whether the page says it is a must. Both null when there was no
    # check, for one from before the migration, and since the requirement
    # moved to another page. Every member's: they say nothing of the page's
    # own words. The model's sentence is on the single read only
    # (RequirementDetailResponse.check_reasoning).
    supported_by_source: bool | None = None
    mandatory_language_supported: bool | None = None
    # Whether it needs a person's look, and why (domain/requirement_look.py,
    # the one rule). Null: it does not. Filled by the routes.
    needs_look: NeedsLook | None = None
    # Null when nobody has reviewed it, and on a split's later parts. Filled
    # by the routes (one statement for the whole list, and one for names).
    last_review: LastReviewResponse | None = None
    human_reviewed: bool
    rejected_at: datetime | None
    # PR 55: whether the requirement has a compliance entry. False is "not
    # checked for compliance yet": compliance analysis reads live
    # requirements only, so one set aside before it ran and then restored
    # has none until a new run. Filled by the routes (one query for the
    # whole list), never read off the ORM row.
    compliance_checked: bool = False
    # PR 57: the requirement's source needs a person's review, and why. The
    # reason is a state of the source now ("not_a_source": its document is
    # of a kind TenderOS does not read requirements from), never what
    # somebody did; source_marked_at is since when TenderOS has recorded it,
    # which for a requirement marked by a migration is the migration's time
    # and not a change. Both null: not marked. A confirm, an edit or a set
    # aside clears both; readiness blocks while any live requirement holds
    # one. A requirement's text stays every member's, marked or not.
    source_marked_at: datetime | None = None
    source_mark_reason: str | None = None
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
    """One requirement: the single read, and what PATCH, merge and split
    answer with (PR 53). Each citation carries the chunk's text as the
    caller's role may read it; text from a need-to-know document is null
    with text_withheld set, on the writes too (a role that may edit a
    requirement does not for that reason read the pricing workbook)."""

    citations: list[SourceCitation] = Field(default_factory=list)
    # The sentence the model gave with its last check. It may quote the
    # page, so it is here only for a role that reads the page as written:
    # null when the page is withheld from this role or shown to it with
    # contact details hidden, and when there is no sentence. Its name is not
    # the column's (verification_reasoning), so it is null unless the route
    # that knows the caller's role fills it.
    check_reasoning: str | None = None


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
    """One submission item. The list is in the order the tender asks for
    them, and a PATCH does not move one."""

    id: UUID
    tender_id: UUID
    name: str
    mandatory: bool
    status: str
    source_chunk_id: UUID | None
    matched_document_id: UUID | None
    # Where the tender asks for it: the file, its kind, and the page, sheet
    # or headings, with no text, as the requirements list serves a citation.
    # Null when the item has no chunk, or the chunk is gone. Filled by the
    # routes (one query for the whole list), never read off the ORM row.
    location: SourceLocation | None = None

    model_config = {"from_attributes": True}


class PatchSubmissionItemRequest(BaseModel):
    """The write path readiness_service.py's missing_mandatory_submission_item
    blocker (and redteam_checks.py's identically-named finding) have both
    been waiting on since B5 - see requirement_service.patch_submission_item.

    `matched_document_id` left out leaves the item's file as it is; null
    takes it off. An item marked `missing` or `not_applicable` holds no
    file: setting either takes it off too, and a file id sent with either
    is a 422. `present` with no file is allowed: some papers go in on
    paper."""

    status: Literal["missing", "present", "needs_review", "not_applicable"]
    matched_document_id: UUID | None = None

    @model_validator(mode="after")
    def _no_file_where_none_is_held(self) -> "PatchSubmissionItemRequest":
        if (
            self.matched_document_id is not None
            and self.status in SUBMISSION_ITEM_STATUSES_WITHOUT_FILE
        ):
            raise ValueError("an item marked missing or not_applicable holds no file")
        return self
