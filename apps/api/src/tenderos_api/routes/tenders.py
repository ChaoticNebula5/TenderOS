from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from tenderos_backend.core.unset import UNSET, Maybe
from tenderos_backend.db.models.user import User
from tenderos_backend.domain.services import tender_service

from tenderos_api.dependencies import require_permission
from tenderos_api.routes.organizations import tender_responses
from tenderos_api.schemas.tenders import TenderResponse, TenderUpdateRequest

router = APIRouter(prefix="/tenders", tags=["tenders"])


@router.get("/{tender_id}", response_model=TenderResponse)
async def get_tender(
    tender_id: UUID, current_user: User = Depends(require_permission("view_bid"))
) -> TenderResponse:
    # PR 47: every member reads the bid; editing it stays create_bid.
    tender = await tender_service.get_tender(tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")
    [response] = await tender_responses([tender])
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
