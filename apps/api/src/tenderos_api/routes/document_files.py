"""GET /documents/{document_id}/file: a document's file, streamed (PR 54,
item 66's B5b, decision 0150).

The one route that sends a file's bytes. Apart from the JSON document routes
(routes/documents.py) because it is the only streamed response in the API
and carries its own header rules (file_headers.py).

The checks, in order, for a bid's document and a library document alike:

1. The token (401), in get_current_user.
2. The document exists (404), and
3. the caller is a member of its organization (403 ORG_ACCESS_DENIED): both
   in require_permission_with_org, which reads the membership row in this
   request, so a role changed a moment ago is the role used here.
4. The rule for the document's kind (redaction.reader_for): a pricing
   workbook for the pricing roles, a resume and the employee master for the
   personal-details roles, a company's money papers for the roles that open
   those, a kind no rule names for nobody. Refused
   with 403 DOCUMENT_RESTRICTED and details.restricted_to, which says who
   can open it. A member already reads the document's record, so the
   refusal tells them nothing new.

An opening or a refusal of a need-to-know file is recorded
(document_file_service); a file every member opens is not.

One request is one opening: the web app fetches the file with its token and
opens it from memory, so there are no Range requests to group. A Range
header is ignored and the whole file is sent with 200, which HTTP allows.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse
from tenderos_backend.domain.services import document_file_service, document_service

from tenderos_api import file_headers
from tenderos_api.dependencies import AuthorizedActor, require_permission_with_org
from tenderos_api.errors import DocumentRestrictedError
from tenderos_api.redaction import document_restricted_to, reader_for

router = APIRouter(tags=["documents"])


@router.get("/documents/{document_id}/file", response_class=StreamingResponse)
async def read_document_file(
    document_id: UUID,
    # view_bid: the membership check every document read makes. Every role
    # holds it; the kind's own rule is applied below, where the document is
    # known.
    actor: AuthorizedActor = Depends(require_permission_with_org("view_bid")),
) -> StreamingResponse:
    document = await document_service.get_document(document_id)
    if document is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")

    restricted_to = document_restricted_to(document.doc_type)
    reader = await reader_for(actor.organization_id, actor.role)
    if not reader.may_open(document.doc_type):
        # may_open refused, so the kind is need-to-know and restricted_to is
        # set; "nobody" covers a rule that ever disagrees.
        word = restricted_to or "nobody"
        await document_file_service.record_refusal(
            document, actor.organization_id, actor.user.id, word
        )
        raise DocumentRestrictedError(word)

    try:
        opened = await document_file_service.open_document_file(
            document, actor.organization_id, actor.user.id, restricted_to=restricted_to
        )
    except document_file_service.DocumentFileMissingError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="The document's file was not found"
        ) from exc

    inline = file_headers.is_inline_pdf(document.mime_type, opened.first_piece)
    return StreamingResponse(
        opened.pieces(),
        media_type=file_headers.served_content_type(document.mime_type),
        headers={
            "Content-Length": str(opened.length),
            "Content-Disposition": file_headers.content_disposition(
                document.filename, inline=inline
            ),
            # Beside the default policy main.py appends to every response:
            # a browser enforces both, so this can only tighten it.
            "Content-Security-Policy": file_headers.FILE_CONTENT_SECURITY_POLICY,
            # A role change takes effect at the next opening, and no shared
            # cache keeps a need-to-know file.
            "Cache-Control": "private, no-store",
            "Accept-Ranges": "none",
        },
    )
