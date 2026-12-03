from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, computed_field
from tenderos_backend.domain import import_failures


class KnowledgeItemResponse(BaseModel):
    id: UUID
    organization_id: UUID
    item_type: str
    title: str
    status: str
    valid_from: date | None
    valid_until: date | None
    source_document_id: UUID | None
    source_chunk_id: UUID | None
    created_at: datetime
    updated_at: datetime
    # PR 47: true when the item's source is a resume and the caller does not
    # hold view_personal_details; both source fields above are then null
    # (tenderos_api.redaction). False otherwise, including when the item has
    # no source at all, so null alone never has to mean "hidden".
    personal_details_hidden: bool = False

    model_config = {"from_attributes": True}


class ProjectLinkFailureResponse(BaseModel):
    """Plan item 128: one resume whose projects were not linked
    (knowledge_service.ProjectLinkFailure). `source_ref` is the item's (the
    screen shows its file name); `retryable` is false for an archived
    employee, whom the retry refuses."""

    import_item_id: UUID
    source_ref: str
    error_code: str | None
    reason: str | None
    retryable: bool

    model_config = {"from_attributes": True}


class EmployeeResponse(BaseModel):
    knowledge_item_id: UUID
    organization_id: UUID
    employee_code: str | None
    name: str
    email: str | None
    current_title: str | None
    years_experience: float | None
    professional_location: str | None
    availability_status: str
    availability_as_of: date | None
    eligible_for_bid: bool
    profile_review_status: str
    profile_last_verified_at: datetime | None
    profile_verified_by: UUID | None
    # PR 49: the verifier's display name (tenderos_api.user_names).
    profile_verified_by_name: str | None = None
    resume_document_id: UUID | None
    # Plan item 128 (Q6 a): the resumes whose projects were not linked to
    # this employee, for the employee page's notice. Set by the routes that
    # answer with one employee (read, edit, verify, replace resume); null on
    # the bid-eligible list, which does not read them.
    project_link_failures: list[ProjectLinkFailureResponse] | None = None
    # PR 47 (user, 2026-12-02): email, professional_location and
    # resume_document_id are personal details. For a caller without
    # view_personal_details they are null and this is true, so the screen can
    # tell "hidden" from "not on file" (tenderos_api.redaction).
    personal_details_hidden: bool = False

    # parsed_profile is deliberately absent: it carries the raw LLM
    # extraction (certification_mentions/project_mentions and everything
    # else the model produced), which is review-queue detail, not the
    # steady-state profile shape most callers of this response need.
    model_config = {"from_attributes": True}


class ImportBatchResponse(BaseModel):
    id: UUID
    organization_id: UUID
    import_type: str
    source_document_id: UUID | None
    status: str
    total_items: int
    completed_items: int
    failed_items: int
    created_at: datetime

    model_config = {"from_attributes": True}


class ImportItemResponse(BaseModel):
    id: UUID
    batch_id: UUID
    source_ref: str
    status: str
    target_knowledge_item_id: UUID | None
    error_code: str | None
    error_message: str | None
    created_at: datetime
    updated_at: datetime
    # Plan item 128: whether this resume's projects were linked to its
    # employee (null for an item that never settled into one, and for items
    # from before migration 051), and the code when they were not.
    project_links_status: Literal["pending", "linked", "failed"] | None = None
    project_links_error_code: str | None = None

    @computed_field  # type: ignore[prop-decorator]
    @property
    def project_links_message(self) -> str | None:
        """The fixed sentence for the stored code, never the exception's
        text (import_failures.PROJECT_LINK_REASONS); null unless failed."""
        if self.project_links_status != "failed":
            return None
        return import_failures.project_link_reason(self.project_links_error_code)

    # extracted_payload is deliberately absent from the list/summary shape
    # used elsewhere - it is exposed only where a reviewer actually needs
    # to see what was parsed (the item detail view), not on every list row.
    model_config = {"from_attributes": True}


class ImportItemFieldChangeResponse(BaseModel):
    """Plan item 80: one profile field as the merge sees it
    (knowledge_service.ResumeMergeField), in the merge's own field order."""

    field: str
    on_file: str | float | None
    from_resume: str | float | None
    changes: bool
    # Plan item 111: the resume's email belongs to another employee, so the
    # merge keeps this one's.
    held_by_other: bool = False

    model_config = {"from_attributes": True}


class ImportItemTargetResponse(BaseModel):
    """Plan item 80: the employee a resume item names, as the review panel
    shows it (knowledge_service.ImportItemTarget). `fingerprint` is what
    Approve sends back; approval refuses it once the employee's values
    differ (409 IMPORT_ITEM_TARGET_CHANGED)."""

    knowledge_item_id: UUID
    name: str
    email: str | None
    current_title: str | None
    professional_location: str | None
    years_experience: float | None
    resume_document_id: UUID | None
    profile_review_status: str
    fingerprint: str
    merged_into_existing: bool
    # What approving writes, field by field; null when the item's extracted
    # payload is not a valid profile (approval then answers 409
    # IMPORT_ITEM_PAYLOAD_INVALID).
    changes: list[ImportItemFieldChangeResponse] | None

    model_config = {"from_attributes": True}


class ImportItemCandidateResponse(BaseModel):
    """Plan item 111: one employee a resume item in review matches
    (knowledge_service.ImportItemCandidate). A pick sends its id and its
    `fingerprint` back."""

    knowledge_item_id: UUID
    name: str
    email: str | None
    current_title: str | None
    professional_location: str | None
    years_experience: float | None
    resume_document_id: UUID | None
    profile_review_status: str
    archived: bool
    signals: list[str]
    fingerprint: str
    changes: list[ImportItemFieldChangeResponse]

    model_config = {"from_attributes": True}


class ImportItemCandidatesResponse(BaseModel):
    """Plan item 111: a resume item's candidates. `fingerprint` goes back with
    a pick or an import as a new person; `strong_match` means import as a new
    person is refused (409 IMPORT_ITEM_STRONG_MATCH)."""

    fingerprint: str
    candidates: list[ImportItemCandidateResponse]
    strong_match: bool

    model_config = {"from_attributes": True}


class MasterApplyFieldResponse(BaseModel):
    """Plan item 112: one field as the master apply sees it
    (knowledge_service.MasterApplyField), in the apply's own order: name,
    employee_code, current_title, status."""

    field: str
    on_file: str | None
    from_sheet: str | None
    changes: bool
    # The sheet's code belongs to another employee, so it is not written.
    held_by_other: bool = False

    model_config = {"from_attributes": True}


class MasterTargetResponse(BaseModel):
    """Plan item 112: the employee a master item names, as the review panel
    shows it (knowledge_service.MasterTarget). `fingerprint` goes back with
    Approve; `archived` means the employee stays archived (Q6)."""

    knowledge_item_id: UUID
    name: str
    employee_code: str | None
    current_title: str | None
    status: str
    archived: bool
    fingerprint: str
    # What approving writes; null when the item's payload is not a master row
    # (approval then answers 409 IMPORT_ITEM_PAYLOAD_INVALID).
    changes: list[MasterApplyFieldResponse] | None

    model_config = {"from_attributes": True}


class MasterCandidateResponse(BaseModel):
    """Plan item 112: one employee a master item in review matches (the code,
    the name). A pick sends its id and `fingerprint` back."""

    knowledge_item_id: UUID
    name: str
    employee_code: str | None
    current_title: str | None
    status: str
    archived: bool
    signals: list[str]
    fingerprint: str
    changes: list[MasterApplyFieldResponse]

    model_config = {"from_attributes": True}


class MasterCandidatesResponse(BaseModel):
    """Plan item 112: a master item's candidates; as ImportItemCandidatesResponse."""

    fingerprint: str
    candidates: list[MasterCandidateResponse]
    strong_match: bool

    model_config = {"from_attributes": True}


class CertificateHolderResponse(BaseModel):
    """Plan item 112: a live employee a certification item can be given to.
    Approve sends `knowledge_item_id` as target_employee_id and
    `fingerprint` as target_fingerprint."""

    knowledge_item_id: UUID
    name: str
    employee_code: str | None
    email: str | None
    current_title: str | None
    fingerprint: str

    model_config = {"from_attributes": True}


class ImportItemDetailResponse(ImportItemResponse):
    extracted_payload: dict
    # Plan item 80: set for a resume item that names an employee; null
    # for every other item.
    target_employee: ImportItemTargetResponse | None = None
    # Plan item 111: set for a resume item in review whose resume can be
    # read; null for every other item.
    candidates: ImportItemCandidatesResponse | None = None
    # Plan item 112: set for an employee-master item that names an employee,
    # and for one in review whose row can be read; null for every other item.
    master_target: MasterTargetResponse | None = None
    master_candidates: MasterCandidatesResponse | None = None


class KnowledgeSelectionResponse(BaseModel):
    id: UUID
    tender_id: UUID
    knowledge_item_id: UUID
    selected: bool
    selected_at: datetime | None
    selected_by: UUID | None
    deselected_at: datetime | None
    deselected_by: UUID | None
    change_reason: str | None
    # PR 49: the two people's display names (tenderos_api.user_names). A
    # default, because the change's idempotent replay answers with the body
    # stored before PR 49 added them.
    selected_by_name: str | None = None
    deselected_by_name: str | None = None

    model_config = {"from_attributes": True}


class PatchKnowledgeItemRequest(BaseModel):
    title: str | None = None
    status: str | None = Field(default=None, pattern="^(active|expired|archived|unverified)$")


class PatchEmployeeProfileRequest(BaseModel):
    """G6's PATCH /employees/{id}/profile - correction, not approval. See
    knowledge_service.patch_employee_profile for why eligible_for_bid is
    deliberately not a field here."""

    name: str | None = None
    email: str | None = None
    current_title: str | None = None
    professional_location: str | None = None
    years_experience: float | None = None
    availability_status: str | None = Field(
        default=None, pattern="^(available|partially_available|unavailable|unknown)$"
    )
    availability_as_of: date | None = None


class VerifyEmployeeRequest(BaseModel):
    """G6's POST /employees/{id}/verify - the reviewer must explicitly
    decide bid-eligibility as part of approving, not as a separate step."""

    eligible_for_bid: bool


class RejectImportItemRequest(BaseModel):
    reason: str | None = None


class ApproveImportItemRequest(BaseModel):
    # Plan item 80, Q1: the target_employee.fingerprint the reviewer was
    # shown. Required to approve a resume merge (422 without it); plan item
    # 112: and an employee-master or certification item (the
    # master_target's, a master candidate's, or the chosen holder's). The
    # body itself is optional (other import types ignore it).
    target_fingerprint: str | None = None
    # Plan item 111: the candidate to merge into, instead of the one the
    # item names, with that candidate's fingerprint as target_fingerprint
    # and the candidates.fingerprint the reviewer was shown. Plan item 112:
    # the same for a master item; for a certification item, the holder
    # chosen from GET /knowledge/import-batches/{id}/holders (no
    # candidates_fingerprint).
    target_employee_id: UUID | None = None
    candidates_fingerprint: str | None = None


class ImportAsNewEmployeeRequest(BaseModel):
    # Plan item 111: the candidates.fingerprint the reviewer was shown
    # (plan item 112: master_candidates.fingerprint for a master item).
    candidates_fingerprint: str | None = None


class SetKnowledgeSelectionRequest(BaseModel):
    selected: bool
    change_reason: str | None = None
