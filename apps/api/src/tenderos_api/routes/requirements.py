from collections.abc import Collection, Sequence
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from tenderos_backend.core.unset import UNSET
from tenderos_backend.db.models.requirement import Requirement, SubmissionItem
from tenderos_backend.domain.requirement_look import needs_look
from tenderos_backend.domain.services import (
    manual_analysis_service,
    requirement_service,
    tender_service,
)
from tenderos_backend.domain.services.cited_sources import CitedSource

from tenderos_api.dependencies import (
    AuthorizedActor,
    require_merge_permission,
    require_permission_with_org,
)
from tenderos_api.errors import (
    BidClosedAPIError,
    CostCheckPendingAPIError,
    ManualAnalysisLimitReachedAPIError,
    MergeComplianceConflictAPIError,
    RequirementRejectedAPIError,
    RequirementSetAsideAPIError,
    RequirementTextChangedAPIError,
    SubmissionItemDocumentNotOnBidAPIError,
)
from tenderos_api.idempotency import IdempotencyContext, get_idempotency_context
from tenderos_api.redaction import reader_for
from tenderos_api.schemas.operations import OperationResponse
from tenderos_api.schemas.requirements import (
    LastReviewResponse,
    MergeRequirementsRequest,
    PatchRequirementRequest,
    PatchSubmissionItemRequest,
    RequirementDetailResponse,
    RequirementResponse,
    SplitRequirementRequest,
    SubmissionItemResponse,
)
from tenderos_api.schemas.sources import SourceCitation, SourceLocation
from tenderos_api.user_names import display_names

router = APIRouter(tags=["requirements"])

# PR 53 (decision 0149): every route here that answers with a requirement
# takes the caller with their role and organization
# (require_permission_with_org, or the merge route's own dependency) and
# reads the citations through redaction.reader_for. The writes too: a role
# that may edit a requirement does not for that reason read the pricing
# workbook it cites.


async def _last_reviews(
    tender_id: UUID, requirement_ids: Collection[UUID] | None = None
) -> dict[UUID, LastReviewResponse]:
    """Each requirement's last review with the person's name: one statement
    for the reviews and one for the names (user_names.py), however many
    requirements. A requirement nobody has reviewed is not in the answer."""
    reviews = await requirement_service.last_reviews_for(tender_id, requirement_ids)
    names = await display_names(review.user_id for review in reviews.values())
    return {
        requirement_id: LastReviewResponse(
            what=review.what,
            user_id=review.user_id,
            display_name=names.get(review.user_id),
            at=review.at,
        )
        for requirement_id, review in reviews.items()
    }


def _check_reasoning(requirement: Requirement, cited: Sequence[CitedSource]) -> str | None:
    """The model's sentence about the last check, for a caller who reads the
    requirement's page as written, else None. The model may quote the page,
    so the sentence goes by the page's own rule (TextAccess.rule_for, as
    cited_sources_for applied it to this caller). A page shown with contact
    details hidden counts as not read: nothing hides them in the sentence.

    Only the primary source counts, the page that was judged. No such source
    among the citations is no: unknown is never open."""
    for source in cited:
        if source.chunk_id == requirement.source_chunk_id:
            return requirement.verification_reasoning if source.text_rule == "full" else None
    return None


async def _locations(
    tender_id: UUID, requirements: Sequence[Requirement], actor: AuthorizedActor
) -> list[RequirementResponse]:
    """The list: each requirement with every chunk it was found in (plan
    item 125) and where each is (PR 53), with no source text. A fixed number
    of statements for the whole list, and no text loaded."""
    ids = [r.id for r in requirements]
    reader = await reader_for(actor.organization_id, actor.role)
    cited = await requirement_service.cited_sources_for(ids, access=reader.text, with_text=False)
    # PR 55: one more statement for the whole list.
    checked = await requirement_service.compliance_checked_for(ids)
    # The bid's own rows, not named one by one: every live one is wanted.
    reviews = await _last_reviews(tender_id)
    return [
        RequirementResponse.model_validate(r, from_attributes=True).model_copy(
            update={
                "source_chunk_ids": [c.chunk_id for c in cited.get(r.id, [])],
                "citations": [
                    SourceLocation.model_validate(c, from_attributes=True)
                    for c in cited.get(r.id, [])
                ],
                "compliance_checked": r.id in checked,
                "needs_look": needs_look(r),
                "last_review": reviews.get(r.id),
            }
        )
        for r in requirements
    ]


async def _details(
    requirements: Sequence[Requirement], actor: AuthorizedActor
) -> list[RequirementDetailResponse]:
    """One requirement, or the few of one bid a write answers with: each
    citation with its text as this person may read it, and why the last
    check said what it said only for one who reads the page as written."""
    ids = [r.id for r in requirements]
    reader = await reader_for(actor.organization_id, actor.role)
    cited = await requirement_service.cited_sources_for(ids, access=reader.text, with_text=True)
    checked = await requirement_service.compliance_checked_for(ids)
    reviews = await _last_reviews(requirements[0].tender_id, ids)
    return [
        RequirementDetailResponse.model_validate(r, from_attributes=True).model_copy(
            update={
                "source_chunk_ids": [c.chunk_id for c in cited.get(r.id, [])],
                "citations": [
                    SourceCitation.model_validate(c, from_attributes=True)
                    for c in cited.get(r.id, [])
                ],
                "compliance_checked": r.id in checked,
                "needs_look": needs_look(r),
                "last_review": reviews.get(r.id),
                "check_reasoning": _check_reasoning(r, cited.get(r.id, [])),
            }
        )
        for r in requirements
    ]


async def _detail(requirement: Requirement, actor: AuthorizedActor) -> RequirementDetailResponse:
    (response,) = await _details([requirement], actor)
    return response


@router.get("/tenders/{tender_id}/requirements", response_model=list[RequirementResponse])
async def list_requirements(
    tender_id: UUID,
    include_set_aside: bool = False,
    actor: AuthorizedActor = Depends(require_permission_with_org("view_bid")),
) -> list[RequirementResponse]:
    """The bid's live requirements. `include_set_aside=true` adds the ones
    set aside (rejected_at is set on those), in the same order, so a page can
    offer to bring one back."""
    # PR 47: every member reads the requirements (talent reviewer,
    # commercial reviewer and approver could not); every write here stays
    # review_requirements. That covers the set-aside ones: the single read
    # has always served them to every member.
    requirements = await requirement_service.list_requirements_for_tender(
        tender_id, include_set_aside=include_set_aside
    )
    return await _locations(tender_id, requirements, actor)


@router.get("/requirements/{requirement_id}", response_model=RequirementDetailResponse)
async def get_requirement(
    requirement_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("view_bid")),
) -> RequirementDetailResponse:
    requirement = await requirement_service.get_requirement(requirement_id)
    if requirement is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Requirement not found")
    return await _detail(requirement, actor)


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
    return await _detail(updated, actor)


@router.post(
    "/requirements/{requirement_id}/verify",
    response_model=OperationResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def verify_requirement(
    requirement_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("review_requirements")),
    idempotency: IdempotencyContext = Depends(
        get_idempotency_context("requirement_check", required=True)
    ),
) -> OperationResponse:
    """Check one requirement against the page it was read from, again. No
    model call runs in the request: it records a requirement_check operation
    for the requirement and answers 202 with it; the worker runs the same
    check the run's extraction step runs, and the screen follows
    GET /operations/{operation_id}, then re-reads the requirement.

    No body: the worker reads the wording and the page when it starts. A
    second request while the requirement's check is queued or running gets
    that same operation, whatever has changed since, and writes no second
    history row.

    Refused, with nothing stored and the key released: 404; 409
    REQUIREMENT_SET_ASIDE; 409 BID_CLOSED; 409 COST_CHECK_PENDING; 429
    MANUAL_ANALYSIS_LIMIT_REACHED (one limit for every kind of check a
    person asks for on the bid).

    The key is allowed here (decision 0149's rule: no key on a route that
    serves text by role): an operation's body is ids, a kind, a status and
    fixed sentences, the same for every caller. Before, this answered with
    the requirement, its page's text included."""
    if idempotency.replay_response is not None:
        _, cached_body = idempotency.replay_response
        return OperationResponse.model_validate(cached_body)

    try:
        requested = await manual_analysis_service.request_requirement_check(
            requirement_id, actor.organization_id, actor.user.id
        )
    except manual_analysis_service.RequirementNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Requirement not found"
        ) from exc
    except manual_analysis_service.RequirementSetAsideError as exc:
        raise RequirementSetAsideAPIError(
            "This requirement is set aside. Restore it, then check it."
        ) from exc
    except manual_analysis_service.BidClosedError as exc:
        raise BidClosedAPIError(
            exc.status, "This bid is closed, so its requirements cannot be checked again."
        ) from exc
    except manual_analysis_service.CostCheckPendingError as exc:
        raise CostCheckPendingAPIError() from exc
    except manual_analysis_service.ManualAnalysisLimitReachedError as exc:
        raise ManualAnalysisLimitReachedAPIError(exc.limit) from exc
    response = OperationResponse.from_operation(requested.operation)
    await idempotency.finalize(202, response.model_dump(mode="json"))
    return response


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

    return await _detail(merged, actor)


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
    return await _details(created, actor)


async def _items(
    items: Sequence[SubmissionItem], actor: AuthorizedActor
) -> list[SubmissionItemResponse]:
    """Each item with where the tender asks for it: a place and no text, as
    this person may see it, the PATCH's answer included."""
    reader = await reader_for(actor.organization_id, actor.role)
    places = await requirement_service.submission_item_places(items, access=reader.text)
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
    return await _items(items, actor)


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
    (response,) = await _items([updated], actor)
    return response
