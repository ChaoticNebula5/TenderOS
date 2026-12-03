from collections.abc import Sequence
from uuid import UUID

from fastapi import APIRouter, Depends, Response, status
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.user import User
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import membership_service, tender_service

from tenderos_api.dependencies import (
    AuthorizedActor,
    require_permission,
    require_permission_with_org,
)
from tenderos_api.errors import (
    AlreadyMemberError,
    LastAdminError,
    MemberNotFoundError,
    UserNotFoundError,
)
from tenderos_api.idempotency import IdempotencyContext, get_idempotency_context
from tenderos_api.redaction import hide_member_email
from tenderos_api.schemas.memberships import (
    AddMembershipRequest,
    ChangeMemberRoleRequest,
    MemberResponse,
    MembershipResponse,
)
from tenderos_api.schemas.tenders import TenderCreateRequest, TenderResponse
from tenderos_api.user_names import add_names, display_names

router = APIRouter(prefix="/organizations", tags=["organizations"])


async def tender_responses(
    tenders: Sequence[Tender], uow: UnitOfWork | None = None
) -> list[TenderResponse]:
    """The bids as responses, each with its creator's name (PR 49), from
    one names query for the whole list. routes/tenders.py uses it too."""
    responses = [TenderResponse.model_validate(t, from_attributes=True) for t in tenders]
    return await add_names(responses, {"created_by": "created_by_name"}, uow)


@router.post("/{org_id}/tenders", response_model=TenderResponse, status_code=201)
async def create_tender(
    org_id: UUID,
    body: TenderCreateRequest,
    current_user: User = Depends(require_permission("create_bid")),
    idempotency: IdempotencyContext = Depends(get_idempotency_context("create_tender")),
) -> TenderResponse:
    if idempotency.replay_response is not None:
        _, cached_body = idempotency.replay_response
        return TenderResponse.model_validate(cached_body)

    # Plan item 21: this is the one idempotent route whose work a retry would
    # repeat as a second business record, so its record completes in the
    # tender's own transaction rather than in a later one.
    async def store_response(uow: UnitOfWork, tender: Tender) -> None:
        [stored] = await tender_responses([tender], uow)
        await idempotency.finalize_in(uow, 201, stored.model_dump(mode="json"))

    tender = await tender_service.create_tender(
        organization_id=org_id,
        name=body.name,
        created_by=current_user.id,
        client_name=body.client_name,
        tender_number=body.tender_number,
        estimated_value=body.estimated_value,
        due=body.submission_due_at,
        before_commit=store_response,
    )
    [response] = await tender_responses([tender])
    return response


@router.get("/{org_id}/tenders", response_model=list[TenderResponse])
async def list_tenders(
    org_id: UUID, current_user: User = Depends(require_permission("view_bid"))
) -> list[TenderResponse]:
    # PR 47: every member reads the bid list (it was create_bid, so only a
    # bid manager or admin could load Home). Creating a bid is unchanged.
    tenders = await tender_service.list_tenders(org_id)
    return await tender_responses(tenders)


@router.post("/{org_id}/memberships", response_model=MembershipResponse, status_code=201)
async def add_membership(
    org_id: UUID,
    body: AddMembershipRequest,
    current_user: User = Depends(require_permission("manage_users_roles")),
) -> MembershipResponse:
    try:
        membership = await membership_service.add_membership(
            organization_id=org_id,
            email=body.email,
            role=body.role,
            actor_user_id=current_user.id,
        )
    except membership_service.UserNotFoundError as exc:
        raise UserNotFoundError() from exc
    except membership_service.AlreadyMemberError as exc:
        raise AlreadyMemberError() from exc

    # PR 49: the added person's name beside their user id.
    names = await display_names([membership.user_id])
    return MembershipResponse(
        id=membership.id,
        organization_id=membership.organization_id,
        user_id=membership.user_id,
        display_name=names[membership.user_id],
        role=membership.role,
        created_at=membership.created_at,
    )


# PR 48 (item 66's B2a, decision 0144): who is in the organization, and the
# admin's two actions on a member. No invites: adding stays
# POST .../memberships above.


@router.get("/{org_id}/members", response_model=list[MemberResponse])
async def list_members(
    org_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("view_members")),
) -> list[MemberResponse]:
    """Every member's user id, display name and role, for every role; the
    email only for an admin."""
    members = await membership_service.list_members(org_id)
    return [
        hide_member_email(
            MemberResponse(
                user_id=user.id,
                display_name=user.display_name,
                role=membership.role,
                email=user.email,
            ),
            actor.role,
        )
        for membership, user in members
    ]


@router.patch("/{org_id}/members/{user_id}", response_model=MemberResponse)
async def change_member_role(
    org_id: UUID,
    user_id: UUID,
    body: ChangeMemberRoleRequest,
    current_user: User = Depends(require_permission("manage_users_roles")),
) -> MemberResponse:
    """Admin only, audited. 409 LAST_ADMIN when it would demote the only
    admin, the caller themself included."""
    try:
        membership, user = await membership_service.change_role(
            organization_id=org_id, user_id=user_id, role=body.role, actor_user_id=current_user.id
        )
    except membership_service.MemberNotFoundError as exc:
        raise MemberNotFoundError() from exc
    except membership_service.LastAdminError as exc:
        raise LastAdminError() from exc
    return MemberResponse(
        user_id=user.id, display_name=user.display_name, role=membership.role, email=user.email
    )


@router.delete(
    "/{org_id}/members/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
)
async def remove_member(
    org_id: UUID,
    user_id: UUID,
    current_user: User = Depends(require_permission("manage_users_roles")),
) -> Response:
    """Admin only, audited. 409 LAST_ADMIN when it would remove the only
    admin, the caller themself included. The member's next request is
    refused by the per-request membership check; their past actions keep
    their user id and name."""
    try:
        await membership_service.remove_member(
            organization_id=org_id, user_id=user_id, actor_user_id=current_user.id
        )
    except membership_service.MemberNotFoundError as exc:
        raise MemberNotFoundError() from exc
    except membership_service.LastAdminError as exc:
        raise LastAdminError() from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)
