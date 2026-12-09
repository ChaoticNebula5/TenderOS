from datetime import datetime
from uuid import UUID

from pydantic import BaseModel
from tenderos_backend.core.document_kinds import ExtractionState
from tenderos_backend.db.models.document import Document
from tenderos_backend.domain import ingestion_failures
from tenderos_backend.domain.services.document_service import DocumentFacts


class DocumentResponse(BaseModel):
    id: UUID
    tender_id: UUID | None
    organization_id: UUID | None
    side: str
    doc_type: str
    filename: str
    sha256: str
    mime_type: str | None
    file_size_bytes: int | None
    page_count: int | None
    # PR 54 (decision 0150): a workbook's sheets, null for other types and
    # for a workbook parsed before PR 54 until it is processed again.
    sheet_count: int | None = None
    parse_status: str
    version: int
    created_at: datetime
    # PR 54: who uploaded the file, named beside the id (PR 49's rule). Both
    # null when that person's account was deleted.
    uploaded_by: UUID | None = None
    uploaded_by_name: str | None = None
    # PR 54: whether requirement extraction has read the document, from the
    # function readiness itself blocks on (core.document_kinds.
    # extraction_state), so this and sign-off cannot disagree. Null for a
    # library document, which extraction never reads. parts_total and
    # parts_unread are the "x of y parts not read" of readiness's message;
    # null for a library document and for a kind extraction never reads.
    extraction_state: ExtractionState | None = None
    parts_total: int | None = None
    parts_unread: int | None = None
    # True while the bid's running requirement extraction holds this
    # document in its list. A fact about the run: the state above still
    # says "not_read" until that extraction completes.
    being_read: bool = False
    # PR 54: why the parse failed, only while parse_status is "failed": one
    # of the fixed codes and its fixed sentence, never the exception's text.
    failure_code: str | None = None
    failure_message: str | None = None
    # PR 57: the person who last set the document's kind, named beside the
    # id, and when. All three null: the kind is TenderOS's guess from the
    # file name. The id and the name null with a time: that person's account
    # was deleted.
    kind_set_by: UUID | None = None
    kind_set_by_name: str | None = None
    kind_set_at: datetime | None = None
    # PR 57b: the document's place among its file's versions. A replace
    # makes a new version and marks this one superseded; only the current
    # version counts anywhere on the bid. superseded_by_document_id is the
    # version that replaced this one, null while it is current.
    is_current: bool = True
    superseded_at: datetime | None = None
    supersedes_document_id: UUID | None = None
    superseded_by_document_id: UUID | None = None

    # A workbook's unit is deliberately absent: it says how to read the
    # bid's prices, and this record is every member's. The pricing reads
    # serve it (GET /tenders/{id}/pricing-documents).
    # storage_key is deliberately absent: it is an internal object-storage
    # path, and A5.1 keeps infrastructure detail out of API responses.
    # Clients address documents by id and never touch the bucket directly;
    # the file is read through GET /documents/{id}/file.
    model_config = {"from_attributes": True}


class DocumentKindRequest(BaseModel):
    """PATCH /documents/{id} (PR 57). The kind is checked by the service,
    against the kinds a person may set and against the file, so a refusal
    carries its code (DOCUMENT_KIND_INVALID) and not a schema error."""

    doc_type: str


def document_response(document: Document, facts: DocumentFacts) -> DocumentResponse:
    """A document row and its facts as one response. The uploader's name is
    not set here: the route fills it for the whole list in one query
    (user_names.add_names)."""
    return DocumentResponse.model_validate(document, from_attributes=True).model_copy(
        update={
            "extraction_state": facts.extraction_state,
            "parts_total": facts.parts_total,
            "parts_unread": facts.parts_unread,
            "being_read": facts.being_read,
            "failure_code": facts.failure_code,
            "failure_message": ingestion_failures.message_for(facts.failure_code),
            "is_current": document.superseded_at is None,
            "superseded_by_document_id": facts.superseded_by_document_id,
        }
    )
