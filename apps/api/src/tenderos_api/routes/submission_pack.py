"""PR 61 (item 66's B11): the bid's submission pack.

- POST /tenders/{tender_id}/submission-pack asks for the pack to be built,
  as an async operation (kind submission_pack); the web app follows it
  through the operations routes, which need view_submission_pack for this
  kind.
- GET /tenders/{tender_id}/submission-pack: the bid's newest pack (what it
  is, its state against the sign-off, its entries), or null, and whether a
  pack built now would be the same.
- GET /tenders/{tender_id}/submission-pack/file: the zip, streamed under
  PR 54's file-route rules, its download recorded before any byte is sent.

Every action is the bid manager's and the admin's only: the pack carries the
pricing workbooks and the selected people's résumés as uploaded, so it needs
both need-to-know reads (domain/policies/rbac.py).
"""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse
from tenderos_backend.core.ist import ist_date
from tenderos_backend.db.models.submission_pack import PACK_SIGNED_OFF
from tenderos_backend.domain.services import submission_pack_service, tender_service
from tenderos_backend.submission_pack.names import slug

from tenderos_api import file_headers
from tenderos_api.dependencies import AuthorizedActor, require_permission_with_org
from tenderos_api.errors import SubmissionPackNotFoundAPIError
from tenderos_api.schemas.operations import OperationResponse
from tenderos_api.schemas.submission_pack import SubmissionPackResponse

router = APIRouter(tags=["submission-pack"])

_BUILD = "build_submission_pack"
_VIEW = "view_submission_pack"


@router.post(
    "/tenders/{tender_id}/submission-pack",
    response_model=OperationResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def request_submission_pack(
    tender_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org(_BUILD)),
) -> OperationResponse:
    """Records a submission_pack operation and answers 202 with it; the
    worker builds the pack. A second request while a build is queued or
    running answers with that same operation and writes nothing, so no
    Idempotency-Key, as the other operation requests.

    While the build is queued or running, the bid's documents may not be
    removed, replaced or given another kind (409 SUBMISSION_PACK_BUILDING
    on those routes): the build lists them and then copies them.

    404 when there is no such bid (the permission check's own lookup, before
    any role is read); 403 for a member whose role may not build it."""
    requested = await submission_pack_service.request_submission_pack(
        tender_id, actor.organization_id, actor.user.id
    )
    return OperationResponse.from_operation(requested.operation)


@router.get(
    "/tenders/{tender_id}/submission-pack",
    response_model=SubmissionPackResponse | None,
)
async def read_submission_pack(
    tender_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org(_VIEW)),
) -> SubmissionPackResponse | None:
    """The bid's pack, or null before the first build. Reads the bid now as
    well (one snapshot), for up_to_date."""
    view = await submission_pack_service.get_pack_view(tender_id)
    return SubmissionPackResponse.from_view(view) if view is not None else None


@router.get("/tenders/{tender_id}/submission-pack/file", response_class=StreamingResponse)
async def download_submission_pack(
    tender_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org(_VIEW)),
) -> StreamingResponse:
    """The zip. Its name is TenderOS's own: the tender number's slug (else
    the bid name's), the state unless signed off, the day it was built (IST).
    404 SUBMISSION_PACK_NOT_FOUND with no pack, or its object gone."""
    tender = await tender_service.get_tender(tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")
    try:
        opened = await submission_pack_service.open_pack_file(
            tender_id, actor.organization_id, actor.user.id
        )
    except submission_pack_service.SubmissionPackNotFoundError as exc:
        raise SubmissionPackNotFoundAPIError() from exc

    pack = opened.pack
    stem = slug(tender.tender_number or tender.name, "bid")
    state = "" if pack.state == PACK_SIGNED_OFF else f"-{pack.state.replace('_', '-')}"
    filename = f"{stem}-submission-pack{state}-{ist_date(pack.built_at).isoformat()}.zip"
    return StreamingResponse(
        opened.file.pieces(),
        media_type=submission_pack_service.ZIP_CONTENT_TYPE,
        headers={
            "Content-Length": str(opened.file.length),
            "Content-Disposition": file_headers.content_disposition(filename, inline=False),
            # Beside the default policy main.py appends to every response.
            "Content-Security-Policy": file_headers.FILE_CONTENT_SECURITY_POLICY,
            "Cache-Control": "private, no-store",
            "Accept-Ranges": "none",
        },
    )
