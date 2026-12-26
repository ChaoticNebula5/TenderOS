from collections.abc import Sequence
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from tenderos_backend.core.enums import Role
from tenderos_backend.core.unset import UNSET
from tenderos_backend.db.models.requirement import Requirement, SubmissionItem
from tenderos_backend.domain.services import requirement_service, tender_service

from tenderos_api.dependencies import (
    AuthorizedActor,
    require_merge_permission,
    require_permission_with_org,
)
from tenderos_api.errors import (
    MergeComplianceConflictAPIError,
    RequirementRejectedAPIError,
    RequirementTextChangedAPIError,
    SubmissionItemDocumentNotOnBidAPIError,
)
from tenderos_api.redaction import text_access
from tenderos_api.schemas.requirements import (
    MergeRequirementsRequest,
    PatchRequirementRequest,
    PatchSubmissionItemRequest,
    RequirementDetailResponse,
    RequirementResponse,
    SplitRequirementRequest,
    SubmissionItemResponse,
)
from tenderos_api.schemas.sources import SourceCitation, SourceLocation

router = APIRouter(tags=["requirements"])

# PR 53 (decision 0149): every route here that answers with a requirement
# takes the caller's role (require_permission_with_org, or the merge route's
# own dependency) and reads the citations through text_access(role). The
# writes too: a role that may edit a requirement does not for that reason
# read the pricing workbook it cites.


async def _locations(requirements: Sequence[Requirement], role: Role) -> list[RequirementResponse]:
    """The list: each requirement with every chunk it was found in (plan
    item 125) and where each is (PR 53), with no source text. Two statements
    for the whole list, and no text loaded."""
    ids = [r.id for r in requirements]
    cited = await requirement_service.cited_sources_for(
        ids, access=text_access(role), with_text=False
    )
    # PR 55: one more statement for the whole list.
    checked = await requirement_service.compliance_checked_for(ids)
    return [
        RequirementResponse.model_validate(r, from_attributes=True).model_copy(
            update={
                "source_chunk_ids": [c.chunk_id for c in cited.get(r.id, [])],
                "citations": [
                    SourceLocation.model_validate(c, from_attributes=True)
                    for c in cited.get(r.id, [])
                ],
                "compliance_checked": r.id in checked,
            }
        )
        for r in requirements
    ]


async def _details(
    requirements: Sequence[Requirement], role: Role
) -> list[RequirementDetailResponse]:
    """One requirement, or the few a write answers with: each citation with
    its text as this role may read it."""
    ids = [r.id for r in requirements]
    cited = await requirement_service.cited_sources_for(
        ids, access=text_access(role), with_text=True
    )
    checked = await requirement_service.compliance_checked_for(ids)
    return [
        RequirementDetailResponse.model_validate(r, from_attributes=True).model_copy(
            update={
                "source_chunk_ids": [c.chunk_id for c in cited.get(r.id, [])],
                "citations": [
                    SourceCitation.model_validate(c, from_attributes=True)
                    for c in cited.get(r.id, [])
                ],
                "compliance_checked": r.id in checked,
            }
        )
        for r in requirements
    ]


async def _detail(requirement: Requirement, role: Role) -> RequirementDetailResponse:
    (response,) = await _details([requirement], role)
    return response


@router.get("/tenders/{tender_id}/requirements", response_model=list[RequirementResponse])
async def list_requirements(
    tender_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("view_bid")),
) -> list[RequirementResponse]:
    # PR 47: every member reads the requirements (talent reviewer,
    # commercial reviewer and approver could not); every write here stays
    # review_requirements.
    requirements = await requirement_service.list_requirements_for_tender(tender_id)
    return await _locations(requirements, actor.role)


@router.get("/requirements/{requirement_id}", response_model=RequirementDetailResponse)
async def get_requirement(
    requirement_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("view_bid")),
) -> RequirementDetailResponse:
    requirement = await requirement_service.get_requirement(requirement_id)
    if requirement is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Requirement not found")
    return await _detail(requirement, actor.role)


@router.patch("/requirements/{requirement_id}", response_model=RequirementDetailResponse)
async def patch_requirement(
    requirement_id: UUID,
    body: PatchRequirementRequest,
    actor: AuthorizedActor = Depends(require_permission_with_org("review_requirements")),
) -> RequirementDetailResponse:
    requirement = await requirement_service.get_requirement(requirement_id)
    if requirement is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Requirement not found")
    tender = await tender_service.get_tender(requirement.tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")

    updated = await requirement_service.patch_requirement(
        requirement_id,
        tender.organization_id,
        actor.user.id,
        requirement_text=body.requirement_text,
        category=body.category,
        mandatory=body.mandatory,
        action=body.action,
        notes=body.notes,
    )
    return await _detail(updated, actor.role)


@router.post(
    "/requirements/{requirement_id}/verify",
    response_model=RequirementDetailResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def verify_requirement(
    requirement_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("review_requirements")),
) -> RequirementDetailResponse:
    """202: the real verification call happens later, on the worker (line
    538 forbids it inside this request) - the response reflects the
    requirement's state at request time, not a post-verification one that
    doesn't exist yet. Re-poll GET /requirements/{id} for the result."""
    requirement = await requirement_service.get_requirement(requirement_id)
    if requirement is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Requirement not found")

    await requirement_service.request_verification(requirement_id)
    return await _detail(requirement, actor.role)


@router.post("/requirements/merge", response_model=RequirementDetailResponse)
async def merge_requirements(
    body: MergeRequirementsRequest,
    actor: AuthorizedActor = Depends(require_merge_permission),
) -> RequirementDetailResponse:
    first = await requirement_service.get_requirement(body.requirement_ids[0])
    if first is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Requirement not found")
    tender = await tender_service.get_tender(first.tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")

    try:
        merged = await requirement_service.merge_requirements(
            body.requirement_ids,
            body.merged_text,
            body.category,
            body.mandatory,
            tender.organization_id,
            actor.user.id,
        )
    except requirement_service.CrossTenderOperationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="All requirement_ids must belong to the same tender",
        ) from exc
    except requirement_service.RepeatedRequirementError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Each requirement_id may be given once",
        ) from exc
    except requirement_service.RequirementNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Requirement not found"
        ) from exc
    except requirement_service.RequirementRejectedError as exc:
        raise RequirementRejectedAPIError(exc.display_codes) from exc
    except requirement_service.MergeComplianceConflictError as exc:
        raise MergeComplianceConflictAPIError(
            {
                d.display_code: (
                    f"{d.status}, decided by {d.decided_by}, "
                    f"{'approved' if d.human_approved else 'not approved'}"
                )
                for d in exc.decisions
            }
        ) from exc

    return await _detail(merged, actor.role)


@router.post("/requirements/{requirement_id}/split", response_model=list[RequirementDetailResponse])
async def split_requirement(
    requirement_id: UUID,
    body: SplitRequirementRequest,
    actor: AuthorizedActor = Depends(require_permission_with_org("review_requirements")),
) -> list[RequirementDetailResponse]:
    requirement = await requirement_service.get_requirement(requirement_id)
    if requirement is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Requirement not found")
    tender = await tender_service.get_tender(requirement.tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")

    new_items = [item.model_dump(exclude_none=True) for item in body.new_items]
    try:
        created = await requirement_service.split_requirement(
            requirement_id,
            new_items,
            tender.organization_id,
            actor.user.id,
            expected_text=body.expected_text,
        )
    except requirement_service.RequirementNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Requirement not found"
        ) from exc
    except requirement_service.RequirementRejectedError as exc:
        raise RequirementRejectedAPIError(exc.display_codes) from exc
    except requirement_service.RequirementTextChangedError as exc:
        raise RequirementTextChangedAPIError() from exc
    return await _details(created, actor.role)


async def _items(items: Sequence[SubmissionItem], role: Role) -> list[SubmissionItemResponse]:
    """Each item with where the tender asks for it: a place and no text, as
    this role may see it, the PATCH's answer included."""
    places = await requirement_service.submission_item_places(items, access=text_access(role))
    return [
        SubmissionItemResponse.model_validate(i, from_attributes=True).model_copy(
            update={
                "location": (
                    SourceLocation.model_validate(places[i.id], from_attributes=True)
                    if i.id in places
                    else None
                )
            }
        )
        for i in items
    ]


# review_requirements, not a dedicated action: Part H's RBAC matrix never
# named submission items at all (the same gap B13 already found for the
# whole 17-screen list) - reused deliberately, not inherited by default.
# A reviewer editing/confirming a requirement and a reviewer marking a
# submission item received are the same trust tier: both are "a human
# with review authority over this tender's extracted checklist confirms
# what's actually true," not a different kind of decision. If submission-
# item handling ever needs its own escalation path (e.g. an approver-only
# override once items feed into a formal sign-off), that's the point to
# split this into a dedicated RBAC row - not assumed necessary now.
# PR 47: that reasoning covers the PATCH below; reading the list is view_bid,
# every member's, like the requirements themselves.
@router.get("/tenders/{tender_id}/submission-items", response_model=list[SubmissionItemResponse])
async def list_submission_items(
    tender_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("view_bid")),
) -> list[SubmissionItemResponse]:
    items = await requirement_service.list_submission_items_for_tender(tender_id)
    return await _items(items, actor.role)


@router.patch("/submission-items/{submission_item_id}", response_model=SubmissionItemResponse)
async def patch_submission_item(
    submission_item_id: UUID,
    body: PatchSubmissionItemRequest,
    actor: AuthorizedActor = Depends(require_permission_with_org("review_requirements")),
) -> SubmissionItemResponse:
    # Path param is submission_item_id, not item_id - dependencies.py's
    # _resolve_organization_id already has an item_id branch wired to
    # knowledge_import_items (B6), an unrelated resource; item_id here
    # would have silently resolved organization from the wrong table.
    item = await requirement_service.get_submission_item(submission_item_id)
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Submission item not found"
        )
    tender = await tender_service.get_tender(item.tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")

    try:
        updated = await requirement_service.patch_submission_item(
            submission_item_id,
            tender.organization_id,
            actor.user.id,
            status=body.status,
            # Sent as null takes the file off; not sent leaves it.
            matched_document_id=(
                body.matched_document_id
                if "matched_document_id" in body.model_fields_set
                else UNSET
            ),
        )
    except requirement_service.SubmissionItemDocumentNotOnBidError as exc:
        raise SubmissionItemDocumentNotOnBidAPIError() from exc
    (response,) = await _items([updated], actor.role)
    return response
