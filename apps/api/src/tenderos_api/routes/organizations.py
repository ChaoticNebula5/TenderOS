from collections.abc import Sequence
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response, status
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.user import User
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.bid_progress import PHASE_LABELS
from tenderos_backend.domain.services import bid_list_service, membership_service, tender_service
from tenderos_backend.domain.services.bid_list_service import BidSummary, OpenGate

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
from tenderos_api.redaction import hide_member_email, reader_for
from tenderos_api.schemas.gates import GateDecider
from tenderos_api.schemas.memberships import (
    AddMembershipRequest,
    ChangeMemberRoleRequest,
    MemberResponse,
    MembershipResponse,
)
from tenderos_api.schemas.tenders import (
    BidListItemResponse,
    TenderCreateRequest,
    TenderResponse,
)
from tenderos_api.user_names import add_names, display_names

router = APIRouter(prefix="/organizations", tags=["organizations"])


async def tender_responses(
    tenders: Sequence[Tender], uow: UnitOfWork | None = None
) -> list[TenderResponse]:
    """The bids as responses, each with its creator's name (PR 49), from
    one names query for the whole list. routes/tenders.py uses it too."""
    responses = [TenderResponse.model_validate(t, from_attributes=True) for t in tenders]
    return await add_names(responses, {"created_by": "created_by_name"}, uow)


def _open_gate(open_gate: OpenGate) -> dict:
    """The open review as the response's discriminated union reads it. The
    final review's snapshot is cut to its counts (PR 51): the blocker list
    stays on the Readiness page."""
    gate = open_gate.gate
    summary = gate.summary
    if gate.gate_type == "final_readiness":
        summary = {
            "ready": bool(summary.get("ready")),
            "blocker_count": len(summary.get("blockers") or []),
            "counts": summary.get("counts") or None,
        }
    # The compliance review's only: the caller's own count, read now.
    closed = open_gate.closed_needs_judgement_count
    return {
        **({} if closed is None else {"closed_needs_judgement_count": closed}),
        "gate_id": gate.id,
        "gate_type": gate.gate_type,
        "requested_at": gate.requested_at,
        "summary": summary,
        "deciders": [
            GateDecider(user_id=user.id, display_name=user.display_name, role=role)
            for user, role in open_gate.deciders
        ],
        "can_decide": open_gate.can_decide,
    }


async def bid_items(summaries: list[BidSummary]) -> list[BidListItemResponse]:
    """PR 51 (decision 0147): the bids as the Home read and the bid read
    serve them, with every name (the creator's, the decider of how the last
    run ended) from one names query. routes/tenders.py uses it too."""
    names = await display_names(user_id for s in summaries for user_id in s.user_ids)
    items = []
    for summary in summaries:
        tender = TenderResponse.model_validate(summary.tender, from_attributes=True)
        run = summary.run
        outcome = summary.outcome
        items.append(
            BidListItemResponse.model_validate(
                {
                    **tender.model_dump(exclude={"submission_due_date"}),
                    "created_by_name": names.get(tender.created_by) if tender.created_by else None,
                    "phase": {"number": summary.phase, "label": PHASE_LABELS[summary.phase]},
                    "documents": {
                        "total": summary.documents.total,
                        "parsed": summary.documents.parsed,
                        "failed": summary.documents.failed,
                    },
                    "run": None
                    if run is None
                    else {
                        "id": run.id,
                        "status": run.status,
                        "step": run.step,
                        "revision_count": run.revision_count,
                        "max_revisions": run.max_revisions,
                        "send_back_count": summary.send_back_count,
                        "max_send_backs": run.max_send_backs,
                        "started_at": run.started_at,
                        "completed_at": run.completed_at,
                        "extraction": None
                        if summary.extraction is None or summary.extraction.progress_total is None
                        else {
                            "done": summary.extraction.progress_done,
                            "total": summary.extraction.progress_total,
                        },
                    },
                    "open_gate": None
                    if summary.open_gate is None
                    else _open_gate(summary.open_gate),
                    "outcome": None
                    if outcome is None
                    else {
                        "kind": outcome.kind,
                        "gate_type": outcome.gate_type,
                        "decided_by": outcome.decided_by,
                        "decided_by_name": names.get(outcome.decided_by)
                        if outcome.decided_by
                        else None,
                        "decided_at": outcome.decided_at,
                        "reason": None
                        if outcome.reason is None
                        else {"code": outcome.reason.code, "message": outcome.reason.message},
                    },
                }
            )
        )
    return items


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


@router.get("/{org_id}/tenders", response_model=list[BidListItemResponse])
async def list_tenders(
    org_id: UUID,
    state: Literal["open", "closed", "all"] = Query(default="open"),
    actor: AuthorizedActor = Depends(require_permission_with_org("view_bid")),
) -> list[BidListItemResponse]:
    """PR 51 (decision 0147): the one bid list, Home's and the Bids
    screen's. Open bids by default (status "created"); closed (submitted,
    withdrawn, won, lost) or all on request. Closest due first, no due last,
    then by name and id. Each bid carries its phase, its latest run, the
    review waiting on a person and how the last run ended, in a fixed number
    of queries however many bids there are (Home polls it)."""
    # PR 47: every member reads the bid list (it was create_bid, so only a
    # bid manager or admin could load Home). Creating a bid is unchanged.
    reader = await reader_for(org_id, actor.role)
    summaries = await bid_list_service.list_bids(org_id, state, actor.role, reader.text)
    return await bid_items(summaries)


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
