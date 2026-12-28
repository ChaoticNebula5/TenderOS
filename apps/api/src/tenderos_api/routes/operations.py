"""Phase 4: reading an async operation's state, and following it live.

GET /operations/{operation_id} returns its status; the ticket and stream
routes push OperationStatusChanged events to the web app the same way a
workflow run's progress is pushed (tenderos_api/outbox_stream.py), so a
screen can keep its button busy until the operation is finished.

GET /tenders/{tender_id}/operations/active?kind=... returns the tender's
queued or running operation of that kind, or null: a screen asks it on
load, so after a reload it can show its button busy and follow the
operation it started before (Phase 4 Stage 2). PR 56: some kinds act on one
row of the bid (a check on a requirement, a re-run on a knowledge item), so
that read takes the row's id as target_id for them, and
GET /tenders/{tender_id}/operations?kind=...&status=active lists every
active operation of a kind.

Access follows the operation's (or tender's) own organization, with the
read action for what that kind of operation produces (PR 47, decision 0142:
it was the action of the route that creates the kind, so a role that could
read the proposal could not follow it being drafted); a member whose role
may not read it gets 403 ROLE_NOT_PERMITTED. A non-member is answered
differently on the two kinds of path:
- /operations/{operation_id}: 404, exactly like a missing operation, so an
  operation id alone does not reveal that another organization's operation
  exists;
- /tenders/{tender_id}/operations/active: 403 ORG_ACCESS_DENIED, like every
  other tender-scoped route (require_permission); a tender that does not
  exist is 404.
"""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.async_operation import TARGETED_OPERATION_KINDS, AsyncOperation
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.models.user import User
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import EVENT_OPERATION_STATUS_CHANGED
from tenderos_backend.domain.policies.rbac import ACTION_ROLES
from tenderos_backend.domain.services import operation_service, tender_service

from tenderos_api.dependencies import get_current_user, get_current_user_for_sse
from tenderos_api.errors import OrgAccessDeniedError, RoleNotPermittedError
from tenderos_api.outbox_stream import StreamViewer, open_outbox_event_stream
from tenderos_api.schemas.operations import OperationResponse
from tenderos_api.schemas.workflow import SSETicketResponse
from tenderos_api.sse_tickets import SCOPE_OPERATION, TICKET_TTL_SECONDS, mint_sse_ticket

router = APIRouter(tags=["operations"])

# kind -> the read action of what it produces, the same action the route
# that lists the result uses (PR 47): red-team findings and the proposal are
# view_bid, pricing findings view_pricing. Starting an operation still needs
# the creating route's own authoring action (routes/redteam.py, proposal.py,
# commercial.py); only following one is a read.
_KIND_ACTIONS = {
    "redteam_run": "view_bid",
    "proposal_generation": "view_bid",
    "commercial_validation": "view_pricing",
    # PR 56: a check writes a compliance answer and a re-run rewrites
    # compliance answers and the proposal's support, all of which every
    # member reads, so every member may follow one.
    "compliance_check": "view_bid",
    "reanalysis_rerun": "view_bid",
    # PR 61: a build produces the pack, which only view_submission_pack
    # reads (pricing and personal details inside it).
    "submission_pack": "view_submission_pack",
    # PR 63: a regrounding rewrites the proposal claims' support, which
    # every member reads, so every member may follow one (the sign-off
    # panel follows it to hold Approve back while it runs).
    "claim_regrounding": "view_bid",
    # A requirement check writes whether the requirement matched its page,
    # which every member reads. The model's own sentence is not in an
    # operation: it is served with the requirement, by the page's rule.
    "requirement_check": "view_bid",
}


# The ?kind= values the active-operation route accepts (anything else is
# 422): async_operation.OPERATION_KINDS as a type, so FastAPI validates it.
# test_operations_api.py checks the two lists stay equal.
OperationKind = Literal[
    "redteam_run",
    "proposal_generation",
    "commercial_validation",
    "submission_pack",
    "compliance_check",
    "reanalysis_rerun",
    "claim_regrounding",
    "requirement_check",
]


async def _authorize(organization_id: UUID, kind: str, user: User, not_found: str | None) -> None:
    """The one organization check for every route here. A member whose role
    may not read what this kind of operation produces gets 403
    ROLE_NOT_PERMITTED. A non-member gets 404 with `not_found` (the same
    answer as a missing resource), or, when `not_found` is None, 403
    ORG_ACCESS_DENIED as tender-scoped routes do."""
    async with UnitOfWork() as uow:
        membership = await uow.memberships.get(organization_id, user.id)
    if membership is None:
        if not_found is None:
            raise OrgAccessDeniedError()
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=not_found)
    if Role(membership.role) not in ACTION_ROLES[_KIND_ACTIONS[kind]]:
        raise RoleNotPermittedError()


async def _authorized_operation(operation_id: UUID, user: User) -> AsyncOperation:
    operation = await operation_service.get_operation(operation_id)
    if operation is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Operation not found")
    # Another organization's operation: the same answer as a missing one.
    await _authorize(operation.organization_id, operation.kind, user, "Operation not found")
    return operation


async def _authorized_tender(tender_id: UUID, kind: str, user: User) -> None:
    tender = await tender_service.get_tender(tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")
    # Another organization's tender: 403, like every other tender-scoped route.
    await _authorize(tender.organization_id, kind, user, None)


@router.get("/tenders/{tender_id}/operations/active", response_model=OperationResponse | None)
async def get_active_operation(
    tender_id: UUID,
    kind: OperationKind = Query(...),
    target_id: UUID | None = Query(default=None),
    current_user: User = Depends(get_current_user),
) -> OperationResponse | None:
    """The tender's queued or running operation of this kind, or null when
    there is none. Read on a screen's load, so a reload does not lose track
    of a run started before it.

    PR 56: a bid has one active operation of a bid-wide kind, and one per
    target of a targeted kind (a check per requirement, a re-run per
    knowledge item). So `target_id` is required for the two targeted kinds
    and refused for the other three, 422 either way: without it "the active
    check" names no one row, and with it a bid-wide kind would silently
    answer null."""
    targeted = kind in TARGETED_OPERATION_KINDS
    if targeted and target_id is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"target_id is required for kind {kind}",
        )
    if not targeted and target_id is not None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"kind {kind} takes no target_id",
        )
    await _authorized_tender(tender_id, kind, current_user)
    active = await operation_service.get_active_operation(tender_id, kind, target_id)
    return OperationResponse.from_operation(active) if active is not None else None


@router.get("/tenders/{tender_id}/operations", response_model=list[OperationResponse])
async def list_operations(
    tender_id: UUID,
    kind: OperationKind = Query(...),
    # Required and with one value: the only list there is today is the
    # active one, and a call that names it keeps meaning the same thing if
    # another is added.
    status_filter: Literal["active"] = Query(..., alias="status"),
    current_user: User = Depends(get_current_user),
) -> list[OperationResponse]:
    """PR 56: every queued or running operation of this kind on the tender,
    oldest first. A screen with a row per requirement (or per knowledge
    item) reads this once on load and marks each row whose operation is
    still going, by its target_id. Access is the active read's."""
    await _authorized_tender(tender_id, kind, current_user)
    operations = await operation_service.list_active_operations(tender_id, kind)
    return [OperationResponse.from_operation(operation) for operation in operations]


@router.get("/operations/{operation_id}", response_model=OperationResponse)
async def get_operation(
    operation_id: UUID, current_user: User = Depends(get_current_user)
) -> OperationResponse:
    operation = await _authorized_operation(operation_id, current_user)
    return OperationResponse.from_operation(operation)


@router.post("/operations/{operation_id}/events/ticket", response_model=SSETicketResponse)
async def mint_operation_events_ticket(
    operation_id: UUID, current_user: User = Depends(get_current_user)
) -> SSETicketResponse:
    """A short-lived, single-use ticket for this operation's stream, the
    same mechanism as the workflow run's (sse_tickets.py): EventSource
    cannot send an Authorization header."""
    await _authorized_operation(operation_id, current_user)
    ticket = await mint_sse_ticket(current_user.id, operation_id, SCOPE_OPERATION)
    return SSETicketResponse(ticket=ticket, expires_in_seconds=TICKET_TTL_SECONDS)


def _operation_message(event: OutboxEvent) -> dict:
    return {
        "event_type": "operation.status_changed",
        "operation_id": event.payload["operation_id"],
        "status": event.payload.get("status"),
        "timestamp": event.created_at.isoformat(),
    }


@router.get("/operations/{operation_id}/events/stream")
async def stream_operation_events(
    operation_id: UUID, current_user: User = Depends(get_current_user_for_sse)
) -> StreamingResponse:
    """Pushes one message per status the operation reaches (a wake-up
    signal: the client re-reads GET /operations/{operation_id}). Ends at the
    next poll once the caller is no longer an active member of the
    operation's organization (PR 48)."""
    operation = await _authorized_operation(operation_id, current_user)
    return StreamingResponse(
        await open_outbox_event_stream(
            event_types=[EVENT_OPERATION_STATUS_CHANGED],
            payload_key="operation_id",
            resource_id=operation_id,
            to_message=_operation_message,
            viewer=StreamViewer(user_id=current_user.id, organization_id=operation.organization_id),
        ),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
    )
