from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from tenderos_backend.core.unset import UNSET, Maybe
from tenderos_backend.db.models.user import User
from tenderos_backend.domain.history import (
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
    InvalidCursorError,
    decode_cursor,
    encode_cursor,
)
from tenderos_backend.domain.services import bid_list_service, history_service, tender_service

from tenderos_api.dependencies import (
    AuthorizedActor,
    require_permission,
    require_permission_with_org,
)
from tenderos_api.redaction import reader_for
from tenderos_api.routes.organizations import bid_items, tender_responses
from tenderos_api.schemas.history import (
    BidHistoryEntry,
    BidHistoryPage,
    HistoryActor,
    HistoryTargetLabel,
)
from tenderos_api.schemas.tenders import (
    BidListItemResponse,
    TenderResponse,
    TenderUpdateRequest,
)
from tenderos_api.user_names import display_names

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
    reader = await reader_for(actor.organization_id, actor.role)
    summary = await bid_list_service.get_bid(tender_id, actor.role, reader.text)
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
        actor_user_id=current_user.id,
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


@router.get("/{tender_id}/history", response_model=BidHistoryPage)
async def get_bid_history(
    tender_id: UUID,
    cursor: str | None = Query(default=None),
    limit: int = Query(default=DEFAULT_PAGE_SIZE, ge=1, le=MAX_PAGE_SIZE),
    actor: AuthorizedActor = Depends(require_permission_with_org("view_bid")),
) -> BidHistoryPage:
    """PR 52 (decision 0148): the bid's history, newest first, a page at a
    time. Every member reads it (view_bid); pricing rows only reach roles
    holding view_pricing. Pass a page's next_cursor back for the older
    page. Entries carry action keys, actors, times, counts and target
    labels, never a before or after value or a note."""
    try:
        after = decode_cursor(cursor) if cursor is not None else None
    except InvalidCursorError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Invalid history cursor"
        ) from exc
    page = await history_service.bid_history(
        tender_id, actor.organization_id, actor.role, after, limit
    )
    # PR 49: every person's name, from one query for the page.
    names = await display_names(entry.actor_user_id for entry in page.entries)
    return BidHistoryPage(
        entries=[
            BidHistoryEntry(
                id=entry.id,
                family=entry.family,  # type: ignore[arg-type]
                actor=HistoryActor(
                    kind="tenderos" if entry.by_tenderos else "person",
                    user_id=entry.actor_user_id,
                    display_name=names.get(entry.actor_user_id) if entry.actor_user_id else None,
                ),
                at=entry.at,
                first_at=entry.first_at,
                count=entry.count,
                counts=entry.counts,  # type: ignore[arg-type]
                labels={
                    key: [
                        HistoryTargetLabel(
                            kind=label.target_type,  # type: ignore[arg-type]
                            id=label.id,
                            name=label.name,
                            code=label.code,
                            detail=label.detail,
                        )
                        for label in labels
                    ]
                    for key, labels in entry.labels.items()
                },
            )
            for entry in page.entries
        ],
        next_cursor=encode_cursor(page.next_cursor) if page.next_cursor else None,
    )
