from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from tenderos_backend.core.unset import UNSET, Maybe
from tenderos_backend.db.models.user import User
from tenderos_backend.domain.services import bid_list_service, tender_service

from tenderos_api.dependencies import (
    AuthorizedActor,
    require_permission,
    require_permission_with_org,
)
from tenderos_api.routes.organizations import bid_items, tender_responses
from tenderos_api.schemas.tenders import (
    BidListItemResponse,
    TenderResponse,
    TenderUpdateRequest,
)

router = APIRouter(prefix="/tenders", tags=["tenders"])


@router.get("/{tender_id}", response_model=BidListItemResponse)
async def get_tender(
    tender_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("view_bid")),
) -> BidListItemResponse:
    """PR 51 (decision 0147): the bid list's item for this one bid, built by
    the same code, so the bid page and Home agree on its phase, its open
    review and its last run's outcome."""
    # PR 47: every member reads the bid; editing it stays create_bid.
    summary = await bid_list_service.get_bid(tender_id, actor.role)
    if summary is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")
    [response] = await bid_items([summary])
    return response


@router.patch("/{tender_id}", response_model=TenderResponse)
async def update_tender(
    tender_id: UUID,
    body: TenderUpdateRequest,
    current_user: User = Depends(require_permission("create_bid")),
) -> TenderResponse:
    # PR 50 (decision 0146): a clearable field the client sent, even as
    # null, is passed on (null clears it); one it did not send is UNSET and
    # left alone. name and status cannot be cleared: null means no change.
    sent = body.model_fields_set

    def if_sent[Value](field: str, value: Value) -> Maybe[Value]:
        return value if field in sent else UNSET

    tender = await tender_service.update_tender(
        tender_id,
        name=body.name,
        status=body.status,
        client_name=if_sent("client_name", body.client_name),
        tender_number=if_sent("tender_number", body.tender_number),
        estimated_value=if_sent("estimated_value", body.estimated_value),
        due=if_sent("submission_due_at", body.submission_due_at),
    )
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")
    [response] = await tender_responses([tender])
    return response
