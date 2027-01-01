import io
import zipfile
from collections.abc import Callable
from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)
from tenderos_backend.core.config import settings
from tenderos_backend.db.models.user import User
from tenderos_backend.domain.services import document_service, tender_service

from tenderos_api.dependencies import (
    AuthorizedActor,
    require_permission,
    require_permission_with_org,
)
from tenderos_api.errors import (
    DocumentBeingReadAPIError,
    DocumentDuplicateAPIError,
    DocumentInUseAPIError,
    DocumentKindInvalidAPIError,
    DocumentRestrictedError,
    DocumentSupersededAPIError,
    PricingCheckRunningAPIError,
    SubmissionPackBuildingAPIError,
)
from tenderos_api.redaction import document_restricted_to, reader_for
from tenderos_api.schemas.documents import (
    DocumentKindRequest,
    DocumentResponse,
    document_response,
)
from tenderos_api.user_names import add_names

router = APIRouter(tags=["documents"])

# B15 owns hardening ("maximum document sizes", archive-bomb defenses); B4
# only needs a working limit so G2 step 1 ("validate type and maximum size")
# is real. Extension AND content-type must both be acceptable - checking one
# alone lets a mislabelled file through to a parser that cannot read it.
# Content-types that carry no information about the actual file - treated as
# "not asserted" rather than "wrong".
_UNASSERTED_CONTENT_TYPES = {None, "", "application/octet-stream", "binary/octet-stream"}

_ALLOWED_TYPES: dict[str, set[str]] = {
    ".pdf": {"application/pdf"},
    ".docx": {
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    },
    ".xlsx": {
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    },
    # G6: an employee-master import takes CSV as well as XLSX, against a
    # documented template. The table says what each type is; which types a
    # route takes is the route's own (UPLOAD_TYPES and EMPLOYEE_MASTER_TYPES,
    # below).
    ".csv": {"text/csv"},
}

# The types a route takes, named in each route's call to
# _read_and_validate_upload and listed in this order when a file is refused.
# Nothing but the employee master's import reads a .csv: anywhere else it
# would be stored, fail to parse, and hold up the bid's run.
UPLOAD_TYPES = (".pdf", ".docx", ".xlsx")
EMPLOYEE_MASTER_TYPES = (*UPLOAD_TYPES, ".csv")

# B15: real content sniffing, not just extension/Content-Type (both
# client-controlled, neither a security boundary on its own - see the
# comment on _validate_extension_and_content_type below). .pdf and the two
# zip-based OOXML types each have a real, checkable signature.
_PDF_MAGIC = b"%PDF-"
_ZIP_MAGIC = b"PK\x03\x04"
# The specific internal member that only a real docx/xlsx contains -
# distinguishes an actual Word/Excel file from an arbitrary zip that merely
# has the right magic bytes (any zip starts with PK\x03\x04).
_REQUIRED_ZIP_MEMBER: dict[str, str] = {
    ".docx": "word/document.xml",
    ".xlsx": "xl/workbook.xml",
}

# B15: archive-bomb defenses. .docx/.xlsx are zip archives (python-docx/
# openpyxl parse them via zipfile) - nothing before this checked decompressed
# size, entry count, or compression ratio, so a small, highly-compressed
# upload could exhaust memory/disk during parsing. All three checks read
# zipfile.infolist() (central-directory metadata) only - this never
# decompresses entry data itself, so the check can't become the DoS it's
# guarding against. Residual gap, on record rather than silently assumed
# closed: this trusts the zip's own recorded central-directory sizes; a
# crafted archive with an internally inconsistent local-file-header/
# central-directory size (a known zip-bomb evasion shape) is not separately
# cross-checked here - see KNOWN_LIMITATIONS.md.
#
# Ratio and entry-count ceilings are measured against this project's own
# real fixture family (data/synthetic/tender_a/*.docx, *.xlsx - 11 files,
# measured directly during B15 planning): observed max ratio 23.82x, max
# entry count 17. Both ceilings below carry real headroom above those
# observed values (~8.4x on ratio, ~59x on entry count).
_MAX_ZIP_ENTRIES = 1000
_MAX_ZIP_RATIO = 200

# The absolute decompressed-size ceiling below is reasoned, not measured
# against a large real document - the largest legitimate file available
# anywhere in this repo decompresses to ~830KB, far too small to extrapolate
# "headroom above an observed max" from the way the two ceilings above are
# derived. Instead, derived from the constraint already enforced upstream:
# max_upload_size_mb (50MB, core/config.py) bounds the COMPRESSED input
# before this function ever runs. A legitimate OOXML file's ratio, per the
# measurement above, tops out around 24x; doubling that for headroom on a
# larger real document (more repeated styles/tables compresses at least as
# well as these small fixtures, not worse) gives roughly 50MB x 50 = 2.5GB
# as a plausible ceiling for what a legitimate 50MB upload could decompress
# to. This ceiling sits comfortably above that estimate while staying well
# below the 50MB x 200 (ratio cap) = 10GB worst case the ratio and
# compressed-size caps would otherwise allow in combination. Flagged in
# KNOWN_LIMITATIONS.md as reasoned-not-measured, not presented as tuned.
_MAX_ZIP_DECOMPRESSED_BYTES = 4 * 1024 * 1024 * 1024  # 4 GiB

_READ_CHUNK_BYTES = 1024 * 1024  # 1 MiB


def _validate_extension_and_content_type(
    filename: str, content_type: str | None, allowed: tuple[str, ...]
) -> str:
    """Cheap, no-I/O checks - filename and header only. Returns the matched
    extension so the caller doesn't re-derive it. Neither check is a real
    security boundary on its own (both are attacker-controlled), which is
    exactly why _sniff_and_check_archive below exists - this function only
    rejects the two obviously-wrong-labeled cases cheaply, before spending a
    real read on the upload.
    """
    extension = filename[filename.rfind(".") :].lower() if "." in filename else ""
    if extension not in allowed:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=f"Unsupported file type {extension!r}. Allowed: {', '.join(allowed)}",
        )
    allowed_content_types = _ALLOWED_TYPES[extension]
    # Only a positively WRONG type is rejected. A missing type, or the
    # generic binary fallback, means "this client did not assert anything" -
    # curl without /etc/mime.types, plain httpx/requests calls, and some
    # browsers all send application/octet-stream for a perfectly valid
    # .docx, and 415-ing those would reject real uploads.
    if content_type in _UNASSERTED_CONTENT_TYPES:
        content_type = None
    if content_type and content_type not in allowed_content_types:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=f"Content-Type {content_type!r} does not match {extension!r}",
        )
    return extension


async def _read_bounded(file: UploadFile, max_bytes: int) -> bytes:
    """Reads file in max_bytes+1 chunk increments, rejecting the instant the
    limit is crossed - never materializes an unbounded upload in memory.
    Previously this was `content = await file.read()` with no argument,
    reading the entire body before size was ever checked (KNOWN_LIMITATIONS
    major finding #20). Worst-case over-read here is bounded by one chunk
    (_READ_CHUNK_BYTES = 1MiB), not the file's full size.
    """
    buffer = bytearray()
    while True:
        chunk = await file.read(_READ_CHUNK_BYTES)
        if not chunk:
            break
        buffer.extend(chunk)
        if len(buffer) > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail=f"File exceeds the {settings.max_upload_size_mb} MB limit",
            )
    return bytes(buffer)


def _sniff_and_check_archive(extension: str, content: bytes) -> None:
    """Real content sniffing (B15) - the extension/Content-Type check above
    trusts client-controlled labels; this checks the actual bytes. For the
    two zip-based types this also runs the archive-bomb checks (entry count,
    decompressed size, compression ratio) against the same already-open
    zipfile, at no extra I/O cost.
    """
    if extension == ".pdf":
        if not content.startswith(_PDF_MAGIC):
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail="File content does not match a PDF",
            )
        return

    if extension in _REQUIRED_ZIP_MEMBER:
        if not content.startswith(_ZIP_MAGIC):
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail=f"File content does not match {extension} (not a zip archive)",
            )
        try:
            with zipfile.ZipFile(io.BytesIO(content)) as archive:
                if _REQUIRED_ZIP_MEMBER[extension] not in archive.namelist():
                    raise HTTPException(
                        status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                        detail=f"Archive does not contain the expected {extension} structure",
                    )
                infos = archive.infolist()
                if len(infos) > _MAX_ZIP_ENTRIES:
                    raise HTTPException(
                        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                        detail="Archive contains too many entries",
                    )
                total_decompressed = sum(i.file_size for i in infos)
                if total_decompressed > _MAX_ZIP_DECOMPRESSED_BYTES:
                    raise HTTPException(
                        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                        detail="Archive would decompress to an excessive size",
                    )
                total_compressed = sum(i.compress_size for i in infos) or 1
                if total_decompressed / total_compressed > _MAX_ZIP_RATIO:
                    raise HTTPException(
                        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                        detail="Archive compression ratio exceeds the allowed limit",
                    )
        except zipfile.BadZipFile as exc:
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail=f"File is not a valid {extension} archive",
            ) from exc
        return

    # .csv: plain text has no reliable magic bytes to assert positively -
    # reject only the unambiguous mismatch (a file labeled .csv that is
    # actually a PDF or a zip/OOXML archive) rather than attempting full
    # content validation, which the deterministic CSV parser already does
    # at ingestion time (fails loudly there, per that parser's own tests).
    if content.startswith(_PDF_MAGIC) or content.startswith(_ZIP_MAGIC):
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="File content does not match .csv",
        )


async def _read_and_validate_upload(
    file: UploadFile, filename: str, content_type: str | None, allowed: tuple[str, ...]
) -> bytes:
    """Replaces the old read-then-validate call-site pattern
    (`content = await file.read(); _validate_upload(filename, content_type,
    len(content))`) at all 7 upload routes (documents.py, knowledge.py) with
    one function that reads bounded and sniffs real content, returning the
    validated bytes so no caller re-reads.

    `allowed` is the types this route takes, and has no default: a new
    upload route has to say.
    """
    extension = _validate_extension_and_content_type(filename, content_type, allowed)
    max_bytes = settings.max_upload_size_mb * 1024 * 1024
    content = await _read_bounded(file, max_bytes)
    if len(content) == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded file is empty"
        )
    _sniff_and_check_archive(extension, content)
    return content


def validated_content_type(filename: str) -> str:
    """The content type to store for an upload that passed
    _read_and_validate_upload (PR 54, decision 0150): the one type its
    extension allows, which the bytes were then checked against (the PDF
    signature, the workbook's or the Word file's own zip member).

    Stored in place of what the client sent, because the client may send
    nothing or application/octet-stream for a valid file, and the file
    route serves the stored type and opens a PDF inline only when the
    stored type says PDF. Call it only after the validation: on its own the
    extension is a name, not a check."""
    extension = filename[filename.rfind(".") :].lower() if "." in filename else ""
    (content_type,) = _ALLOWED_TYPES[extension]
    return content_type


# PR 54: the uploader, named beside the id (PR 49), one query per response.
# PR 57: and the person who set the document's kind, in the same query.
_UPLOADER_NAME = {"uploaded_by": "uploaded_by_name", "kind_set_by": "kind_set_by_name"}


async def _one(document_id: UUID) -> DocumentResponse | None:
    """One document as every route here answers it: the row, its facts and
    the uploader's name, the same shape the list serves."""
    found = await document_service.get_document_with_facts(document_id)
    if found is None:
        return None
    (response,) = await add_names([document_response(*found)], _UPLOADER_NAME)
    return response


async def _may_leave_for(actor: AuthorizedActor) -> Callable[[str], bool]:
    """Whether the caller may leave a document of this kind behind (give it
    another kind, replace it, remove it): the kind opens to every member,
    or the caller may open it now. The file route's own rule
    (redaction.reader_for), asked by the service about the kind as stored
    under the row's lock."""
    reader = await reader_for(actor.organization_id, actor.role)

    def may_leave(kind: str) -> bool:
        return document_restricted_to(kind) is None or reader.may_open(kind)

    return may_leave


@router.post(
    "/tenders/{tender_id}/documents",
    response_model=DocumentResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def upload_document(
    tender_id: UUID,
    response: Response,
    file: UploadFile = File(...),
    # PR 57: the kind the uploader gives the file. Left out, TenderOS guesses
    # it from the file's name, as before. An empty value is "left out": a
    # form's unselected field arrives as "".
    kind: str | None = Form(default=None),
    current_user: User = Depends(require_permission("upload_client_docs")),
) -> DocumentResponse:
    """G2's upload flow. Returns 202 as soon as the object is stored and the
    outbox event committed - parsing/OCR/chunking/embedding happen later on
    the ingestion queue (R1: no parsing run executes inside a request).

    No Idempotency-Key: I1's required list does not include document upload,
    and the SHA-256 dedup below is the stronger guarantee anyway - it is
    keyed on the file's own bytes rather than a client-chosen header, so a
    retried upload converges even if the client forgets the key.

    PR 57: with `kind`, the document is stored under that kind and records
    the uploader as who set it. 422 DOCUMENT_KIND_INVALID for a kind a
    person may not set on a bid, or the pricing workbook for a file that is
    not .xlsx; nothing is stored. A file already on the bid is returned as
    it is, kind included (PATCH /documents/{id} changes a kind).
    """
    tender = await tender_service.get_tender(tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")

    filename = file.filename or "upload"
    content = await _read_and_validate_upload(file, filename, file.content_type, UPLOAD_TYPES)

    chosen_kind = kind or None
    try:
        document, is_new = await document_service.create_document(
            tender_id=tender_id,
            organization_id=tender.organization_id,
            actor_user_id=current_user.id,
            filename=filename,
            content=content,
            # PR 54: the type the bytes were checked against, not the client's.
            mime_type=validated_content_type(filename),
            doc_type=chosen_kind,
            kind_chosen=chosen_kind is not None,
        )
    except document_service.DocumentKindInvalidError as exc:
        raise DocumentKindInvalidAPIError() from exc
    # A duplicate is not newly accepted work - 200 says "this already
    # exists, here it is" rather than implying a second ingestion run was
    # queued (it was not).
    if not is_new:
        response.status_code = status.HTTP_200_OK
    served = await _one(document.id)
    if served is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    return served


@router.get("/tenders/{tender_id}/documents", response_model=list[DocumentResponse])
async def list_documents(
    tender_id: UUID,
    # PR 57b: the bid's current documents; true adds the versions they
    # replaced, each with is_current false.
    include_superseded: bool = Query(default=False),
    current_user: User = Depends(require_permission("view_bid")),
) -> list[DocumentResponse]:
    # PR 47: reading the bid's documents is view_bid (talent reviewer and
    # approver could not); uploading and reprocessing stay upload_client_docs.
    # PR 54: each record with its facts (read by extraction, failure reason,
    # uploader). The records stay every member's, a workbook's and a
    # resume's included (decision 10): they hold no content. The file is
    # the control (routes/document_files.py).
    documents = await document_service.list_documents_with_facts(
        tender_id, include_superseded=include_superseded
    )
    return await add_names(
        [document_response(document, facts) for document, facts in documents],
        _UPLOADER_NAME,
    )


@router.get("/documents/{document_id}", response_model=DocumentResponse)
async def get_document(
    document_id: UUID,
    current_user: User = Depends(require_permission("view_bid")),
) -> DocumentResponse:
    served = await _one(document_id)
    if served is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    return served


@router.patch("/documents/{document_id}", response_model=DocumentResponse)
async def set_document_kind(
    document_id: UUID,
    body: DocumentKindRequest,
    actor: AuthorizedActor = Depends(require_permission_with_org("upload_client_docs")),
) -> DocumentResponse:
    """PR 57: a person gives a bid's document its kind. Anyone who can
    upload can set a kind; what the kind decides (whether requirements are
    read from the file, whether it is priced, who can open it) follows from
    the stored kind at each read, so nothing else is written here but the
    marks on requirements already read from it.

    One more check for a kind not every member can open (a pricing
    workbook, a resume, the employee file): changing AWAY from it would
    open the file to everyone, so the caller's role must be able to open it
    now. The rule is the file route's own (redaction.reader_for), and the
    service asks it about the kind as stored under the row's lock, not as
    this request first read it. 403 DOCUMENT_RESTRICTED, PR 54's code and
    words, otherwise.

    A change TO such a kind closes the older versions of the file with it.
    Those that closed with it before go to the new kind too, when the caller
    may open them as they are. A change away from one opens this version
    only.

    The kind it already has writes nothing and answers 200, so no
    Idempotency-Key. 422 DOCUMENT_KIND_INVALID; 409 DOCUMENT_BEING_READ,
    PRICING_CHECK_RUNNING, (PR 57b) DOCUMENT_SUPERSEDED and (PR 61)
    SUBMISSION_PACK_BUILDING; 404 for a
    document that does not exist or is the library's.
    """
    may_leave = await _may_leave_for(actor)
    try:
        changed = await document_service.set_document_kind(
            document_id,
            actor.organization_id,
            actor.user.id,
            body.doc_type,
            may_leave=may_leave,
        )
    except document_service.DocumentKindInvalidError as exc:
        raise DocumentKindInvalidAPIError() from exc
    except document_service.DocumentKindRestrictedError as exc:
        raise DocumentRestrictedError(document_restricted_to(exc.kind) or "nobody") from exc
    except document_service.DocumentBeingReadError as exc:
        raise DocumentBeingReadAPIError() from exc
    except document_service.PricingCheckRunningError as exc:
        raise PricingCheckRunningAPIError() from exc
    except document_service.SubmissionPackBuildingError as exc:
        raise SubmissionPackBuildingAPIError() from exc
    except document_service.DocumentSupersededError as exc:
        raise DocumentSupersededAPIError(str(exc.current_document_id)) from exc
    served = await _one(document_id) if changed is not None else None
    if served is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    return served


@router.post(
    "/documents/{document_id}/reprocess",
    response_model=DocumentResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def reprocess_document(
    document_id: UUID,
    current_user: User = Depends(require_permission("upload_client_docs")),
) -> DocumentResponse:
    document = await document_service.get_document(document_id)
    if document is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    tender = await tender_service.get_tender(document.tender_id) if document.tender_id else None
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")

    try:
        reprocessed = await document_service.reprocess_document(
            document_id, tender.organization_id, current_user.id
        )
    except document_service.DocumentSupersededError as exc:
        raise DocumentSupersededAPIError(str(exc.current_document_id)) from exc
    except document_service.DocumentBeingReadError as exc:
        raise DocumentBeingReadAPIError() from exc
    served = await _one(document_id) if reprocessed is not None else None
    if served is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    return served


@router.post(
    "/documents/{document_id}/replacement",
    response_model=DocumentResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def replace_document(
    document_id: UUID,
    response: Response,
    file: UploadFile = File(...),
    # The kind the new version takes. Left out (or ""), it keeps the kind
    # the document has, with who chose it.
    kind: str | None = Form(default=None),
    actor: AuthorizedActor = Depends(require_permission_with_org("upload_client_docs")),
) -> DocumentResponse:
    """PR 57b: a newer version of a bid's document. The file is validated
    exactly as an upload is; the new version is parsed like any upload, and
    202 answers as soon as it is stored. The old version is kept, marked
    superseded, and stops counting anywhere on the bid; what was read from
    it is flagged where it is, not moved.

    No Idempotency-Key, as upload: a retry converges on the file's bytes.
    The same bytes as the document's own answer 200 with it, and a retry of
    a replacement that has already happened answers 200 with that version.

    With a `kind` not every member can open, the older versions close with
    the file, as in a kind change. The caller need not be able to open that
    kind themselves, as for an upload: a proposal writer may send our prices
    and close them.

    403 DOCUMENT_RESTRICTED when the caller may not open a document of the
    kind it has now; 404 for a document that does not exist or
    is the library's; 409 DOCUMENT_SUPERSEDED (details.current_document_id),
    DOCUMENT_DUPLICATE (details.document_id: these bytes are another
    document of the bid), DOCUMENT_BEING_READ, PRICING_CHECK_RUNNING,
    SUBMISSION_PACK_BUILDING (PR 61); 413; 415; 422 DOCUMENT_KIND_INVALID.
    """
    filename = file.filename or "upload"
    content = await _read_and_validate_upload(file, filename, file.content_type, UPLOAD_TYPES)
    try:
        replaced = await document_service.replace_document(
            document_id,
            actor.organization_id,
            actor.user.id,
            filename=filename,
            content=content,
            mime_type=validated_content_type(filename),
            kind=kind or None,
            may_leave=await _may_leave_for(actor),
        )
    except document_service.DocumentKindInvalidError as exc:
        raise DocumentKindInvalidAPIError() from exc
    except document_service.DocumentKindRestrictedError as exc:
        raise DocumentRestrictedError(document_restricted_to(exc.kind) or "nobody") from exc
    except document_service.DocumentSupersededError as exc:
        raise DocumentSupersededAPIError(str(exc.current_document_id)) from exc
    except document_service.DocumentDuplicateError as exc:
        raise DocumentDuplicateAPIError(str(exc.document_id)) from exc
    except document_service.DocumentBeingReadError as exc:
        raise DocumentBeingReadAPIError() from exc
    except document_service.PricingCheckRunningError as exc:
        raise PricingCheckRunningAPIError() from exc
    except document_service.SubmissionPackBuildingError as exc:
        raise SubmissionPackBuildingAPIError() from exc
    if replaced is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    document, is_new = replaced
    if not is_new:
        response.status_code = status.HTTP_200_OK
    served = await _one(document.id)
    if served is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    return served


@router.delete("/documents/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_document(
    document_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("upload_client_docs")),
) -> Response:
    """PR 57b: removes a bid's current document while nothing on the bid
    rests on it. Removing a replacement makes the version it replaced
    current again.

    No Idempotency-Key: a repeat finds no document and answers 404.

    403 DOCUMENT_RESTRICTED as replace; 404; 409 DOCUMENT_IN_USE
    (details.used_by counts each kind of pointer), DOCUMENT_SUPERSEDED,
    DOCUMENT_DUPLICATE (removing a replacement whose previous version's
    bytes are now another document of the bid), DOCUMENT_BEING_READ,
    PRICING_CHECK_RUNNING, SUBMISSION_PACK_BUILDING (PR 61).
    """
    try:
        removed = await document_service.remove_document(
            document_id,
            actor.organization_id,
            actor.user.id,
            may_leave=await _may_leave_for(actor),
        )
    except document_service.DocumentKindRestrictedError as exc:
        raise DocumentRestrictedError(document_restricted_to(exc.kind) or "nobody") from exc
    except document_service.DocumentSupersededError as exc:
        raise DocumentSupersededAPIError(str(exc.current_document_id)) from exc
    except document_service.DocumentInUseError as exc:
        raise DocumentInUseAPIError(exc.used_by) from exc
    except document_service.DocumentDuplicateError as exc:
        raise DocumentDuplicateAPIError(str(exc.document_id)) from exc
    except document_service.DocumentBeingReadError as exc:
        raise DocumentBeingReadAPIError() from exc
    except document_service.PricingCheckRunningError as exc:
        raise PricingCheckRunningAPIError() from exc
    except document_service.SubmissionPackBuildingError as exc:
        raise SubmissionPackBuildingAPIError() from exc
    if not removed:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    return Response(status_code=status.HTTP_204_NO_CONTENT)
