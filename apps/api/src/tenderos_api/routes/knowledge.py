import uuid
from uuid import UUID

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from tenderos_backend.db.models.knowledge import Employee, KnowledgeImportItem
from tenderos_backend.db.models.user import User
from tenderos_backend.domain.services import document_service, knowledge_service, tender_service

from tenderos_api.dependencies import (
    AuthorizedActor,
    require_manage_import_permission,
    require_manage_item_permission,
    require_permission,
    require_permission_with_org,
)
from tenderos_api.errors import (
    ImportItemDecisionError,
    RoleNotPermittedError,
    UseCompanyPapersAPIError,
)
from tenderos_api.idempotency import IdempotencyContext, get_idempotency_context
from tenderos_api.redaction import (
    hide_employee_personal_details,
    hide_resume_sources,
    reader_for,
)
from tenderos_api.routes.documents import (
    EMPLOYEE_MASTER_TYPES,
    UPLOAD_TYPES,
    _read_and_validate_upload,
    validated_content_type,
)
from tenderos_api.schemas.knowledge import (
    ApproveImportItemRequest,
    CertificateHolderResponse,
    EmployeeResponse,
    ImportAsNewEmployeeRequest,
    ImportBatchResponse,
    ImportItemCandidatesResponse,
    ImportItemDetailResponse,
    ImportItemResponse,
    ImportItemTargetResponse,
    KnowledgeItemResponse,
    KnowledgeSelectionResponse,
    MasterCandidatesResponse,
    MasterTargetResponse,
    PatchEmployeeProfileRequest,
    PatchKnowledgeItemRequest,
    ProjectLinkFailureResponse,
    RejectImportItemRequest,
    SetKnowledgeSelectionRequest,
    VerifyEmployeeRequest,
)
from tenderos_api.user_names import add_names

router = APIRouter(tags=["knowledge"])

# Who changes the library goes by what an item is about
# (knowledge_service.manage_action_for). A route about people's records or
# papers names that action, and the capability statement's upload the
# company's. A route that takes any item, or any import, asks by what it
# finds: require_manage_item_permission, require_manage_import_permission.
_PEOPLE = knowledge_service.MANAGE_PEOPLE_RECORDS
_COMPANY = knowledge_service.MANAGE_COMPANY_PAPERS
# PR 47 (item 66, decision 0142): the talent library and the bid's knowledge
# selections are read by every member, with personal details hidden from the
# roles that do not hold view_personal_details (tenderos_api.redaction). The
# import queue's reads stay with those who decide on it (user, 2026-12-02:
# import review is unchanged). The writes answer unredacted, which is safe
# only while every role that manages people's records or the company's
# ordinary papers also reads personal details;
# test_personal_details_routes.py fails the day that stops being true.
_VIEW = "view_knowledge"
# PR 49 (decision 0145): the names each response carries beside its user ids
# (tenderos_api.user_names).
_EMPLOYEE_NAMES = {"profile_verified_by": "profile_verified_by_name"}
_SELECTION_NAMES = {"selected_by": "selected_by_name", "deselected_by": "deselected_by_name"}


@router.post(
    "/organizations/{org_id}/knowledge/import-batches/employee-master",
    response_model=ImportBatchResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def upload_employee_master(
    org_id: UUID,
    file: UploadFile = File(...),
    current_user: User = Depends(require_permission(_PEOPLE)),
) -> ImportBatchResponse:
    """G6's bulk employee-master upload. 202: the actual row parsing runs on
    the worker (process_knowledge_document_import), never inside this
    request (line 538) - re-poll GET .../import-batches/{id} for progress.
    """
    filename = file.filename or "employee_master.xlsx"
    # The one route that takes a .csv: only this import can read one.
    content = await _read_and_validate_upload(
        file, filename, file.content_type, EMPLOYEE_MASTER_TYPES
    )

    document, _is_new = await document_service.create_document(
        organization_id=org_id,
        actor_user_id=current_user.id,
        filename=filename,
        content=content,
        mime_type=validated_content_type(filename),
        side="company",
        doc_type="employee_master",
    )
    # G6: "Employee-master imports accept CSV or XLSX" - import_type has to
    # reflect which one was actually uploaded, not assume xlsx always.
    # process_knowledge_document_import (the worker) branches on this value
    # to pick the matching parser.
    import_type = (
        "employee_master_csv" if filename.lower().endswith(".csv") else "employee_master_xlsx"
    )
    batch = await knowledge_service.create_import_batch(
        org_id, import_type, document.id, current_user.id
    )
    # B13, found by route testing: two files with identical content in one
    # bulk-resumes upload dedup to the same document (create_document's own
    # org+hash dedup), and with no request_id both events built the same
    # idempotency key and the second outbox insert 500'd (caught by
    # tests/route/test_knowledge_routes.py::
    # test_upload_resumes_creates_one_batch_for_multiple_files). The resume
    # upload now writes its events in knowledge_service.
    # _queue_resume_import_in_uow, with a fresh request id each. The same
    # shape here - queue_knowledge_document_import's idempotency key is
    # built from document_id alone when request_id is omitted, not
    # document_id+batch_id, so re-uploading this exact file a second
    # time (a genuinely ordinary action - starting a fresh import batch
    # from the same spreadsheet) dedups to the same document.id and
    # collides with the FIRST upload's outbox event, even though this is
    # a different batch. A fresh request_id every call is what actually
    # scopes the event to this call, not just this document.
    await knowledge_service.queue_knowledge_document_import(
        document.id, batch.id, request_id=uuid.uuid4()
    )
    return ImportBatchResponse.model_validate(batch, from_attributes=True)


@router.post(
    "/organizations/{org_id}/knowledge/import-batches/certifications",
    response_model=ImportBatchResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def upload_certifications(
    org_id: UUID,
    file: UploadFile = File(...),
    current_user: User = Depends(require_permission(_PEOPLE)),
) -> ImportBatchResponse:
    filename = file.filename or "certifications.xlsx"
    content = await _read_and_validate_upload(file, filename, file.content_type, UPLOAD_TYPES)

    document, _is_new = await document_service.create_document(
        organization_id=org_id,
        actor_user_id=current_user.id,
        filename=filename,
        content=content,
        mime_type=validated_content_type(filename),
        side="company",
        doc_type="certification_documents",
    )
    batch = await knowledge_service.create_import_batch(
        org_id, "certification_documents", document.id, current_user.id
    )
    # B13: same fix as upload_employee_master above - see that route's
    # own comment for the mechanism (a fresh request_id scopes this
    # outbox event to THIS call, not just this document_id).
    await knowledge_service.queue_knowledge_document_import(
        document.id, batch.id, request_id=uuid.uuid4()
    )
    return ImportBatchResponse.model_validate(batch, from_attributes=True)


@router.post(
    "/organizations/{org_id}/knowledge/import-batches/resumes",
    response_model=ImportBatchResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def upload_resumes(
    org_id: UUID,
    files: list[UploadFile] = File(...),
    current_user: User = Depends(require_permission(_PEOPLE)),
) -> ImportBatchResponse:
    """G6's bulk resume upload - "one import item per file" (B6 build
    list). One batch, one document + one KnowledgeDocumentUploaded event
    per resume - each resume is processed (and can fail/retry)
    independently of the others in the same batch.

    Plan item 122 (Q7 a): each file is validated and stored in turn, one at
    a time, as before (no upload holds every file in memory at once); then
    the batch, one pending import item per resume and their events are
    written in one transaction at the end
    (knowledge_service.create_resume_import_batch). A file refused part-way
    (empty, the wrong type, too large) stops the request before that
    transaction, so no batch, item or event exists. The documents already
    stored stay, referenced by nothing; a re-upload of the same files reuses
    them (create_document deduplicates by organization and content hash).
    The answer is the batch's computed progress: total N, processing.

    How many files one upload may carry is not limited here; Starlette's
    multipart parser's own default applies (recorded under plan item 67).
    """
    documents: list[tuple[UUID, str]] = []
    for file in files:
        filename = file.filename or "resume.docx"
        content = await _read_and_validate_upload(file, filename, file.content_type, UPLOAD_TYPES)
        document, _is_new = await document_service.create_document(
            organization_id=org_id,
            actor_user_id=current_user.id,
            filename=filename,
            content=content,
            mime_type=validated_content_type(filename),
            side="company",
            doc_type="resume",
        )
        # The document row's name, not this file's: a reused document keeps
        # its first upload's name, and the import job builds the item's
        # source_ref from document.filename, so both must use the same one.
        documents.append((document.id, document.filename))
    progress = await knowledge_service.create_resume_import_batch(
        org_id, current_user.id, documents
    )
    return ImportBatchResponse.model_validate(progress, from_attributes=True)


@router.post(
    "/organizations/{org_id}/knowledge/documents",
    response_model=ImportBatchResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def upload_knowledge_document(
    org_id: UUID,
    file: UploadFile = File(...),
    current_user: User = Depends(require_permission(_COMPANY)),
) -> ImportBatchResponse:
    """G6's generic org-knowledge document upload - the capability
    statement's route (Part C's import_type enum has no dedicated value
    for it, so this uses "manual", same as knowledge_service's own
    create_import_batch call sites for it). 202: extraction runs on the
    worker. Plan item 78: returns the import batch, as the other upload
    routes do (it answered with no body before), so the talent library
    can follow GET /knowledge/import-batches/{id} and re-read
    GET /organizations/{org_id}/knowledge once the batch has finished.
    The statement is the company's own paper, so a role that manages only
    people's records can neither send one nor read its import.
    """
    filename = file.filename or "document.docx"
    content = await _read_and_validate_upload(file, filename, file.content_type, UPLOAD_TYPES)

    document, _is_new = await document_service.create_document(
        organization_id=org_id,
        actor_user_id=current_user.id,
        filename=filename,
        content=content,
        mime_type=validated_content_type(filename),
        side="company",
        doc_type="capability_statement",
    )
    batch = await knowledge_service.create_import_batch(
        org_id, "manual", document.id, current_user.id
    )
    # B13: same fix as upload_employee_master above - see that route's
    # own comment for the mechanism.
    await knowledge_service.queue_knowledge_document_import(
        document.id, batch.id, request_id=uuid.uuid4()
    )
    return ImportBatchResponse.model_validate(batch, from_attributes=True)


@router.get(
    "/organizations/{org_id}/knowledge/import-batches", response_model=list[ImportBatchResponse]
)
async def list_import_batches(
    org_id: UUID, actor: AuthorizedActor = Depends(require_permission_with_org(_PEOPLE))
) -> list[ImportBatchResponse]:
    """The imports this member may decide on. The capability statement's is
    left out for a role that does not manage the company's papers: opening it
    would be refused."""
    reader = await reader_for(org_id, actor.role)
    batches = await knowledge_service.list_import_batches(org_id, actions=reader.actions)
    return [ImportBatchResponse.model_validate(b, from_attributes=True) for b in batches]


@router.get("/knowledge/import-batches/{batch_id}", response_model=ImportBatchResponse)
async def get_import_batch(
    batch_id: UUID, actor: AuthorizedActor = Depends(require_manage_import_permission)
) -> ImportBatchResponse:
    batch = await knowledge_service.get_import_batch(batch_id)
    if batch is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Import batch not found")
    return ImportBatchResponse.model_validate(batch, from_attributes=True)


@router.get(
    "/knowledge/import-batches/{batch_id}/items", response_model=list[ImportItemDetailResponse]
)
async def list_import_items(
    batch_id: UUID, actor: AuthorizedActor = Depends(require_manage_import_permission)
) -> list[ImportItemDetailResponse]:
    rows = await knowledge_service.list_import_items_with_targets(batch_id)
    candidates = await knowledge_service.list_resume_candidates(batch_id)
    master_targets, master_candidates = await knowledge_service.list_master_review(batch_id)
    responses = []
    for item, target in rows:
        response = ImportItemDetailResponse.model_validate(item, from_attributes=True)
        if target is not None:
            response.target_employee = ImportItemTargetResponse.model_validate(
                target, from_attributes=True
            )
        if item.id in candidates:
            response.candidates = ImportItemCandidatesResponse.model_validate(
                candidates[item.id], from_attributes=True
            )
        if item.id in master_targets:
            response.master_target = MasterTargetResponse.model_validate(
                master_targets[item.id], from_attributes=True
            )
        if item.id in master_candidates:
            response.master_candidates = MasterCandidatesResponse.model_validate(
                master_candidates[item.id], from_attributes=True
            )
        responses.append(response)
    return responses


@router.get(
    "/knowledge/import-batches/{batch_id}/holders",
    response_model=list[CertificateHolderResponse],
)
async def list_certificate_holders(
    batch_id: UUID, actor: AuthorizedActor = Depends(require_manage_import_permission)
) -> list[CertificateHolderResponse]:
    """Plan item 112: the employees a certification batch's items can be
    given to (the organization's live employees); [] for other batches."""
    holders = await knowledge_service.list_certificate_holders(batch_id)
    if holders is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Import batch not found")
    return [CertificateHolderResponse.model_validate(h, from_attributes=True) for h in holders]


async def _import_item_organization_id(item_id: UUID) -> tuple[KnowledgeImportItem, UUID]:
    """Resolves (item, organization_id) for an import item - organization_id
    lives on the batch, not the item itself, so approve/reject need this
    extra hop before they can write an audit event."""
    item = await knowledge_service.get_import_item(item_id)
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Import item not found")
    batch = await knowledge_service.get_import_batch(item.batch_id)
    if batch is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Import batch not found")
    return item, batch.organization_id


@router.post("/knowledge/import-items/{item_id}/approve", response_model=ImportItemResponse)
async def approve_import_item(
    item_id: UUID,
    body: ApproveImportItemRequest | None = None,
    actor: AuthorizedActor = Depends(require_manage_import_permission),
) -> ImportItemResponse:
    """Plan item 80: a resume item merges into its employee
    (knowledge_service.approve_import_item); the refusals are coded. Plan
    item 112: an employee-master item applies its row to its employee, and a
    certification item becomes a certificate under the chosen holder."""
    _item, org_id = await _import_item_organization_id(item_id)
    try:
        updated = await knowledge_service.approve_import_item(
            item_id,
            org_id,
            actor.user.id,
            target_fingerprint=body.target_fingerprint if body is not None else None,
            target_employee_id=body.target_employee_id if body is not None else None,
            candidates_fingerprint=body.candidates_fingerprint if body is not None else None,
        )
    except knowledge_service.ImportItemNotInReviewError as exc:
        raise ImportItemDecisionError.not_in_review(exc.status) from exc
    except knowledge_service.ImportItemNoTargetError as exc:
        raise ImportItemDecisionError.no_target() from exc
    except knowledge_service.ImportItemSourceMissingError as exc:
        raise ImportItemDecisionError.source_missing() from exc
    except knowledge_service.ImportItemFingerprintRequiredError as exc:
        raise ImportItemDecisionError.fingerprint_required() from exc
    except knowledge_service.ImportItemTargetChangedError as exc:
        raise ImportItemDecisionError.target_changed() from exc
    except knowledge_service.ImportItemPayloadInvalidError as exc:
        raise ImportItemDecisionError.payload_invalid() from exc
    except knowledge_service.EmployeeArchivedError as exc:
        raise ImportItemDecisionError.target_archived() from exc
    except knowledge_service.ImportItemCandidatesChangedError as exc:
        raise ImportItemDecisionError.candidates_changed() from exc
    except knowledge_service.ImportItemNotACandidateError as exc:
        raise ImportItemDecisionError.not_a_candidate() from exc
    except knowledge_service.ImportItemTypeUnsupportedError as exc:
        raise ImportItemDecisionError.type_unsupported() from exc
    return ImportItemResponse.model_validate(updated, from_attributes=True)


@router.post("/knowledge/import-items/{item_id}/import-as-new", response_model=ImportItemResponse)
async def import_item_as_new_employee(
    item_id: UUID,
    body: ImportAsNewEmployeeRequest,
    actor: AuthorizedActor = Depends(require_manage_import_permission),
) -> ImportItemResponse:
    """Plan item 111: a resume item in review becomes a new employee
    (knowledge_service.import_item_as_new_employee); the refusals are coded."""
    _item, org_id = await _import_item_organization_id(item_id)
    try:
        updated = await knowledge_service.import_item_as_new_employee(
            item_id, org_id, actor.user.id, body.candidates_fingerprint
        )
    except knowledge_service.ImportItemNotInReviewError as exc:
        raise ImportItemDecisionError.not_in_review(exc.status) from exc
    except knowledge_service.ImportItemSourceMissingError as exc:
        raise ImportItemDecisionError.source_missing() from exc
    except knowledge_service.ImportItemFingerprintRequiredError as exc:
        raise ImportItemDecisionError.fingerprint_required() from exc
    except knowledge_service.ImportItemPayloadInvalidError as exc:
        raise ImportItemDecisionError.payload_invalid() from exc
    except knowledge_service.ImportItemCandidatesChangedError as exc:
        raise ImportItemDecisionError.candidates_changed() from exc
    except knowledge_service.ImportItemStrongMatchError as exc:
        raise ImportItemDecisionError.strong_match() from exc
    except knowledge_service.ImportItemTypeUnsupportedError as exc:
        raise ImportItemDecisionError.type_unsupported() from exc
    return ImportItemResponse.model_validate(updated, from_attributes=True)


@router.post("/knowledge/import-items/{item_id}/retry", response_model=ImportItemResponse)
async def retry_import_item(
    item_id: UUID,
    actor: AuthorizedActor = Depends(require_manage_import_permission),
) -> ImportItemResponse:
    """Plan item 122 (Q1 a): re-queue one failed resume. The item goes back
    to pending under a new import event (knowledge_service.retry_import_item);
    the refusals are coded, and none writes anything. Only a failed item is
    accepted, so a second click, or a retry of an imported item, never
    queues a second paid call."""
    _item, org_id = await _import_item_organization_id(item_id)
    try:
        updated = await knowledge_service.retry_import_item(item_id, org_id, actor.user.id)
    except knowledge_service.ImportItemNotFailedError as exc:
        raise ImportItemDecisionError.not_failed(exc.status) from exc
    except knowledge_service.ImportItemTypeUnsupportedError as exc:
        raise ImportItemDecisionError.retry_unsupported() from exc
    except knowledge_service.ImportItemSourceMissingError as exc:
        raise ImportItemDecisionError.source_missing() from exc
    return ImportItemResponse.model_validate(updated, from_attributes=True)


@router.post(
    "/knowledge/import-items/{item_id}/project-links/retry", response_model=ImportItemResponse
)
async def retry_project_links(
    item_id: UUID,
    actor: AuthorizedActor = Depends(require_manage_import_permission),
) -> ImportItemResponse:
    """Plan item 128 (Q3 a): link an imported resume's employee to the
    organization's past projects again, after the WORKED_ON call failed. The
    links go back to pending under a new ResumeMergeApproved event
    (knowledge_service.retry_project_links), whose job makes that call alone;
    the profile call and the import are not repeated. The same permission as
    the item's Retry. The refusals are coded, and none writes anything: only
    failed links are accepted, so a second click never queues a second paid
    call."""
    _item, org_id = await _import_item_organization_id(item_id)
    try:
        updated = await knowledge_service.retry_project_links(item_id, org_id, actor.user.id)
    except knowledge_service.ImportItemTypeUnsupportedError as exc:
        raise ImportItemDecisionError.retry_unsupported() from exc
    except knowledge_service.ProjectLinksNotFailedError as exc:
        raise ImportItemDecisionError.project_links_not_failed(exc.status) from exc
    except knowledge_service.ImportItemNoTargetError as exc:
        raise ImportItemDecisionError.no_target() from exc
    except knowledge_service.EmployeeArchivedError as exc:
        raise ImportItemDecisionError.target_archived() from exc
    except knowledge_service.ImportItemSourceMissingError as exc:
        raise ImportItemDecisionError.source_missing() from exc
    except knowledge_service.ImportItemPayloadInvalidError as exc:
        raise ImportItemDecisionError.payload_invalid() from exc
    return ImportItemResponse.model_validate(updated, from_attributes=True)


@router.post("/knowledge/import-items/{item_id}/reject", response_model=ImportItemResponse)
async def reject_import_item(
    item_id: UUID,
    body: RejectImportItemRequest,
    actor: AuthorizedActor = Depends(require_manage_import_permission),
) -> ImportItemResponse:
    _item, org_id = await _import_item_organization_id(item_id)
    try:
        updated = await knowledge_service.reject_import_item(
            item_id, org_id, actor.user.id, body.reason
        )
    except knowledge_service.ImportItemNotInReviewError as exc:
        raise ImportItemDecisionError.not_in_review(exc.status) from exc
    return ImportItemResponse.model_validate(updated, from_attributes=True)


@router.get("/organizations/{org_id}/knowledge", response_model=list[KnowledgeItemResponse])
async def list_organization_knowledge(
    org_id: UUID,
    item_type: str | None = None,
    actor: AuthorizedActor = Depends(require_permission_with_org(_VIEW)),
) -> list[KnowledgeItemResponse]:
    items = await knowledge_service.list_knowledge_for_org(org_id, item_type)
    return await hide_resume_sources(
        [KnowledgeItemResponse.model_validate(i, from_attributes=True) for i in items], actor.role
    )


@router.get("/organizations/{org_id}/employees", response_model=list[EmployeeResponse])
async def list_bid_eligible_employees(
    org_id: UUID, actor: AuthorizedActor = Depends(require_permission_with_org(_VIEW))
) -> list[EmployeeResponse]:
    """B6's smoke test: a candidate search for a new tender finds only profiles
    that are verified and bid-eligible - the ONLY employee-listing route, and it is
    bid-eligible-only by construction (see
    KnowledgeRepository.list_bid_eligible_employees). There is no route
    that lists every employee regardless of review state; a reviewer works
    the import-batch/item queue instead (GET .../import-batches/{id}/items),
    which is where unreviewed profiles are actually visible.

    PR 47: every member reads it; personal details are hidden by role.
    """
    employees = await knowledge_service.list_bid_eligible_employees(org_id)
    # PR 49: each verifier's name, from one names query for the list.
    responses = await add_names(
        [EmployeeResponse.model_validate(e, from_attributes=True) for e in employees],
        _EMPLOYEE_NAMES,
    )
    return [hide_employee_personal_details(r, actor.role) for r in responses]


@router.get("/knowledge/{knowledge_item_id}", response_model=KnowledgeItemResponse)
async def get_knowledge_item(
    knowledge_item_id: UUID, actor: AuthorizedActor = Depends(require_permission_with_org(_VIEW))
) -> KnowledgeItemResponse:
    item = await knowledge_service.get_knowledge_item(knowledge_item_id)
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge item not found"
        )
    [response] = await hide_resume_sources(
        [KnowledgeItemResponse.model_validate(item, from_attributes=True)], actor.role
    )
    return response


@router.patch("/knowledge/{knowledge_item_id}", response_model=KnowledgeItemResponse)
async def patch_knowledge_item(
    knowledge_item_id: UUID,
    body: PatchKnowledgeItemRequest,
    actor: AuthorizedActor = Depends(require_manage_item_permission),
) -> KnowledgeItemResponse:
    """The title or the status of a person's record, a certificate, a project
    or a capability, by a role that manages that kind of item. A company
    document is refused here for every role, with USE_COMPANY_PAPERS."""
    item = await knowledge_service.get_knowledge_item(knowledge_item_id)
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge item not found"
        )
    try:
        updated = await knowledge_service.patch_knowledge_item(
            knowledge_item_id,
            item.organization_id,
            actor.user.id,
            title=body.title,
            status=body.status,
        )
    except knowledge_service.CompanyPaperEditError as exc:
        raise UseCompanyPapersAPIError() from exc
    return KnowledgeItemResponse.model_validate(updated, from_attributes=True)


@router.get("/employees/{knowledge_item_id}", response_model=EmployeeResponse)
async def get_employee(
    knowledge_item_id: UUID, actor: AuthorizedActor = Depends(require_permission_with_org(_VIEW))
) -> EmployeeResponse:
    """B13 (screen 4, profile detail/verification): Part G's own G6 list
    never named this route - GET /knowledge/{id} (generic, title/status
    only) and GET /organizations/{org_id}/employees (bid-eligible-only,
    excludes exactly the unverified profiles a reviewer needs to inspect)
    were the only two GETs. knowledge_service.get_employee and
    EmployeeResponse both already existed (patch_employee_profile/
    verify_employee/replace_employee_resume below all fetch through the
    same function before mutating) - this exposes them as their own read,
    it does not add a capability.

    B13 kept it with those who manage the library because the response is
    personnel data. PR 47 (user, 2026-12-02) splits that: the profile
    (name, title, experience, availability) is every member's, and only the
    personal details in it (email, professional location, resume file) stay
    need-to-know, hidden by role in tenderos_api.redaction.
    """
    employee = await knowledge_service.get_employee(knowledge_item_id)
    if employee is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found")
    return hide_employee_personal_details(await _employee_response(employee), actor.role)


async def _employee_response(employee: Employee) -> EmployeeResponse:
    """One employee, with plan item 128's project link failures (the
    resumes whose projects were not linked), for every route that answers
    with one employee: the page replaces what it shows with the answer, so a
    route leaving them out would hide the notice after an edit."""
    [response] = await add_names(
        [EmployeeResponse.model_validate(employee, from_attributes=True)], _EMPLOYEE_NAMES
    )
    failures = await knowledge_service.list_project_link_failures(employee.knowledge_item_id)
    response.project_link_failures = [
        ProjectLinkFailureResponse.model_validate(f, from_attributes=True) for f in failures
    ]
    return response


@router.patch("/employees/{knowledge_item_id}/profile", response_model=EmployeeResponse)
async def patch_employee_profile(
    knowledge_item_id: UUID,
    body: PatchEmployeeProfileRequest,
    current_user: User = Depends(require_permission(_PEOPLE)),
) -> EmployeeResponse:
    employee = await knowledge_service.get_employee(knowledge_item_id)
    if employee is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found")
    updated = await knowledge_service.patch_employee_profile(
        knowledge_item_id,
        employee.organization_id,
        current_user.id,
        name=body.name,
        email=body.email,
        current_title=body.current_title,
        professional_location=body.professional_location,
        years_experience=body.years_experience,
        availability_status=body.availability_status,
        availability_as_of=body.availability_as_of,
    )
    return await _employee_response(updated)


@router.post("/employees/{knowledge_item_id}/verify", response_model=EmployeeResponse)
async def verify_employee(
    knowledge_item_id: UUID,
    body: VerifyEmployeeRequest,
    current_user: User = Depends(require_permission(_PEOPLE)),
) -> EmployeeResponse:
    employee = await knowledge_service.get_employee(knowledge_item_id)
    if employee is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found")
    try:
        updated = await knowledge_service.verify_employee_profile(
            knowledge_item_id, employee.organization_id, current_user.id, body.eligible_for_bid
        )
    except knowledge_service.EmployeeArchivedError as exc:
        # Plan item 79, C1: a removed employee cannot be verified into the
        # candidate pool. Restoring the knowledge item's status (the talent
        # library's status edit) is the way back.
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Employee is archived (removed from the roster); restore it before verifying",
        ) from exc
    return await _employee_response(updated)


@router.post(
    "/employees/{knowledge_item_id}/resume",
    response_model=EmployeeResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def replace_employee_resume(
    knowledge_item_id: UUID,
    file: UploadFile = File(...),
    current_user: User = Depends(require_permission(_PEOPLE)),
) -> EmployeeResponse:
    employee = await knowledge_service.get_employee(knowledge_item_id)
    if employee is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Employee not found")

    filename = file.filename or "resume.docx"
    content = await _read_and_validate_upload(file, filename, file.content_type, UPLOAD_TYPES)

    updated = await knowledge_service.replace_employee_resume(
        knowledge_item_id,
        employee.organization_id,
        current_user.id,
        filename,
        content,
        # PR 54: the type the bytes were checked against, not the client's.
        validated_content_type(filename),
    )
    return await _employee_response(updated)


@router.get(
    "/tenders/{tender_id}/knowledge-selections", response_model=list[KnowledgeSelectionResponse]
)
async def list_knowledge_selections(
    tender_id: UUID,
    selected_only: bool = False,
    current_user: User = Depends(require_permission(_VIEW)),
) -> list[KnowledgeSelectionResponse]:
    selections = await knowledge_service.list_knowledge_selections(tender_id, selected_only)
    return await add_names(
        [KnowledgeSelectionResponse.model_validate(s, from_attributes=True) for s in selections],
        _SELECTION_NAMES,
    )


@router.put(
    "/tenders/{tender_id}/knowledge-selections/{knowledge_item_id}",
    response_model=KnowledgeSelectionResponse,
)
async def set_knowledge_selection(
    tender_id: UUID,
    knowledge_item_id: UUID,
    body: SetKnowledgeSelectionRequest,
    actor: AuthorizedActor = Depends(require_manage_item_permission),
    idempotency: IdempotencyContext = Depends(
        get_idempotency_context("knowledge_selection_change", required=True)
    ),
) -> KnowledgeSelectionResponse:
    """No impact-preview/state-version-bump/projection wiring here - see
    knowledge_service.set_knowledge_selection's docstring for why (B7/B10
    dependencies not built yet in B6). This persists the selection row
    itself, the piece B6 owns.

    Fetches tender only for this route's own 404 - set_knowledge_selection
    no longer takes organization_id as a parameter at all (an earlier
    version of both this route and that function did; removed because
    every caller only ever had one way to produce that value - re-deriving
    it from this same tender_id - making the comparison it fed vacuous).
    The function verifies actor_user_id's own membership internally instead
    - see its own docstring. This route call previously still passed the
    old 6-argument shape after that signature changed underneath it (a real
    bug: the route raised TypeError on every call, caught only because no
    test in this codebase exercises the route layer directly) - fixed here.

    B13 (§3c): Idempotency-Key added - Part I1 names "knowledge selection
    change" as one of its six required-Idempotency-Key operations
    verbatim; this route never had it wired in, the last of the six left
    missing. Same required=True shape select_candidate/decide_gate/
    create_workflow_run already use.
    """
    if idempotency.replay_response is not None:
        _, cached_body = idempotency.replay_response
        return KnowledgeSelectionResponse.model_validate(cached_body)

    tender = await tender_service.get_tender(tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")

    try:
        updated = await knowledge_service.set_knowledge_selection(
            tender_id,
            knowledge_item_id,
            body.selected,
            actor.user.id,
            body.change_reason,
        )
    except knowledge_service.RoleMayNotManageItemError as exc:
        # The item's kind changed since the dependency asked.
        raise RoleNotPermittedError() from exc
    except (
        knowledge_service.TenderNotFoundError,
        knowledge_service.CrossOrganizationTenderError,
    ) as exc:
        # Same generic 404 for both, same reasoning as the knowledge-item
        # pair below: a caller must not be able to tell "gone since I
        # fetched it" apart from "belongs to another organization."
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found"
        ) from exc
    except (
        knowledge_service.KnowledgeItemNotFoundError,
        knowledge_service.CrossOrganizationKnowledgeItemError,
    ) as exc:
        # Same generic 404 for both - a caller must not be able to tell
        # "this knowledge_item_id doesn't exist" apart from "it exists,
        # but in another organization." Distinguishing the two in the
        # response would let a caller enumerate valid knowledge-item ids
        # across organizations by watching which error comes back. The
        # real reason is still logged at the service layer (knowledge_
        # service.set_knowledge_selection), which is the point - the
        # CALLER can't tell them apart, not that nobody can.
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Knowledge item not found"
        ) from exc
    [response] = await add_names(
        [KnowledgeSelectionResponse.model_validate(updated, from_attributes=True)],
        _SELECTION_NAMES,
    )
    await idempotency.finalize(200, response.model_dump(mode="json"))
    return response
