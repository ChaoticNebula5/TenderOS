import uuid
from collections.abc import Callable
from dataclasses import dataclass

from sqlalchemy.exc import IntegrityError

from tenderos_backend.core.document_kinds import (
    BID_SETTABLE_KINDS,
    DOC_TYPE_PRICING_WORKBOOK,
    REQUIREMENT_SOURCES,
    ExtractionState,
    extraction_state,
    is_priced,
    may_set_kind,
)
from tenderos_backend.core.hashing import sha256_hex
from tenderos_backend.db.models.document import CHUNK_ORIGIN_SYNTHETIC, Document, DocumentChunk
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import (
    AGGREGATE_DOCUMENT,
    EVENT_DOCUMENT_UPLOADED,
    document_uploaded_idempotency_key,
    document_uploaded_payload,
)
from tenderos_backend.domain.requirement_source import NOT_A_SOURCE
from tenderos_backend.domain.services import requirement_service
from tenderos_backend.ingestion.chunk import normalize_text
from tenderos_backend.ingestion.classify import classify_document
from tenderos_backend.ingestion.embed import embed_texts

# PR 57: the audit actions this module writes for a bid's document, each
# its own line in the bid's history (domain/history.py).
ACTION_DOCUMENT_REPROCESS = "document_reprocess"
ACTION_DOCUMENT_KIND_CHANGE = "document_kind_change"
ACTION_PRICING_UNIT_SET = "pricing_unit_set"

# The run step and the operation that price a bid's workbooks: both list
# them when they start.
_PRICING_TASK_TYPE = "commercial_validation"
_PRICING_OPERATION_KIND = "commercial_validation"


class DocumentKindInvalidError(Exception):
    """The kind asked for is not one a person may give this file: not a
    kind settable on a bid, or the pricing workbook for a file the pricing
    reader does not open."""


class DocumentKindRestrictedError(Exception):
    """The caller may not open a document of the kind it has now, so may
    not change that kind: a change away from a need-to-know kind would open
    the file to everyone. `kind` is the kind it has now."""

    def __init__(self, kind: str) -> None:
        super().__init__(kind)
        self.kind = kind


class DocumentBeingReadError(Exception):
    """A requirement extraction is reading this document now: its retry
    rebuilds its batches from the list it froze, kinds included."""


class PricingCheckRunningError(Exception):
    """A pricing check listed the bid's workbooks when it started and is
    still running, and this change is to or from a workbook."""


class NotAPricingWorkbookError(Exception):
    """A unit was set on a document commercial validation does not price."""


async def create_synthetic_chunk(
    uow: UnitOfWork, source_document_id: uuid.UUID, text: str, *, embed: bool = True
) -> DocumentChunk:
    """Retrieval is built entirely on document_chunks (Part C gives
    knowledge_items no embedding column of its own), but some records are
    built from data that never goes through B4's parse->chunk->embed
    pipeline - there's no prose to chunk, just a spreadsheet row or a
    resolved finding. This does for one such record what that pipeline
    does for prose: render it to text, embed it, and store it as a real
    document_chunks row against the already-uploaded source document, so
    the record can still set a real source_chunk_id and be found by
    retrieval.

    The chunk is stored with origin "synthetic" (plan item 83), whoever
    calls this, so a later re-parse of the document, which reconciles only
    the parser's own chunks, leaves it and the row citing it alone. The
    app's two callers are pricing grounding and certification import;
    migration 031's backfill recognised only their citation shapes, so a
    synthetic chunk made some other way before 031 reads "parsed", which is
    harmless on an organization document (reprocess_document refuses one,
    and retrieval reads both origins). Its index comes from
    next_synthetic_chunk_index (one past the highest synthetic index), not
    a count of the document's chunks, which reused an index once synthetic
    chunks followed the parsed ones.

    Plan item 59: the document's advisory lock is taken first, so two callers
    adding to one document at the same moment take consecutive indexes (the
    second waits for the first to commit) instead of the second failing on
    uq_document_chunk_index. Under the same lock, a synthetic chunk with the
    same text already on the document is returned as it is instead of a new
    one, which uq_document_chunk_hash would refuse: two certificate holders
    with the same certificate on one sheet render the same text. One chunk
    can back several records. The reused chunk keeps whatever vector it has;
    the two callers never share a document (pricing chunks are on tender
    documents, certification chunks on organization documents).
    Lock order: a caller that also locks its tender (the pricing path) locks
    the tender first.

    Moved here from knowledge_service.py (B16 Group 3) once a third
    caller (commercial_service.py's pricing-finding grounding, B16
    Group 6) needed the identical logic - this project's own established
    threshold for pulling a twice-repeated pattern into one shared place,
    not duplicating it a third time. document_service.py owns documents/
    document_chunks already; knowledge_service.py and commercial_service.py
    both import this rather than each defining their own copy.

    embed=False stores the chunk with no vector and never loads the model
    (plan item 82). Only a caller whose chunk no vector search can reach
    should pass it; see commercial_service._materialize_one_pricing_evidence_link.
    """
    normalized = normalize_text(text)
    content_hash = sha256_hex(normalized.encode("utf-8"))
    await uow.documents.lock_document_for_synthetic_chunks(source_document_id)
    existing = await uow.documents.get_synthetic_chunk_by_hash(source_document_id, content_hash)
    if existing is not None:
        return existing
    chunk_index = await uow.documents.next_synthetic_chunk_index(source_document_id)
    embedding = (await embed_texts([normalized]))[0] if embed else None
    return await uow.documents.create_chunk(
        document_id=source_document_id,
        chunk_index=chunk_index,
        chunk_text=text,
        normalized_text=normalized,
        content_hash=content_hash,
        embedding=embedding,
        origin=CHUNK_ORIGIN_SYNTHETIC,
    )


async def create_document(
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    filename: str,
    content: bytes,
    mime_type: str | None,
    tender_id: uuid.UUID | None = None,
    side: str = "client",
    doc_type: str | None = None,
    kind_chosen: bool = False,
) -> tuple[Document, bool]:
    """G2's upload flow (hash -> row + storage key -> upload object -> outbox
    event, 202) plus the duplicate-upload check the smoke test names
    explicitly. Keying the storage object by content hash rather than a
    generated document id sidesteps the chicken-and-egg problem B3 solved
    with client-side UUIDs - two uploads of the same bytes land on the same
    key, so there's nothing to clean up if the dedup check below finds an
    existing row.

    tender_id is now optional (B6): organization-scoped uploads (resumes,
    certification documents, employee-master, capability statement) have no
    tender at all, matching documents' own tender_id-XOR-organization_id
    scope constraint. Exactly one of tender_id being set vs. absent decides
    which of get_by_tender_and_hash/get_by_org_and_hash runs and which
    storage-key prefix is used - callers don't pass organization_id=None
    for a tender upload, organization_id is always required either way
    (B6's org-scoped uploads still are "for" an org; tender uploads carry it
    for the audit event exactly as before).

    Returns (document, is_new) - is_new=False means this exact file was
    already uploaded for this tender/organization; no second storage write,
    no second outbox event, no second ingestion run.

    PR 57: `kind_chosen` says the uploader picked `doc_type` themselves (the
    bid upload's `kind` field), so the document records them as who set its
    kind. The library's routes also pass a doc_type, but that names the
    route the file came through, not a person's choice, and records nobody.
    A kind a person may not give this file is refused before anything is
    stored (DocumentKindInvalidError). A file already uploaded is returned
    as it is, kind included: the upload converges on the bytes, and a kind
    is changed with set_document_kind.
    """
    if kind_chosen and (doc_type is None or not may_set_kind(doc_type, filename)):
        raise DocumentKindInvalidError()
    sha256 = sha256_hex(content)

    async with UnitOfWork() as uow:
        existing = (
            await uow.documents.get_by_tender_and_hash(tender_id, sha256)
            if tender_id is not None
            else await uow.documents.get_by_org_and_hash(organization_id, sha256)
        )
        if existing is not None:
            return existing, False

        scope_prefix = (
            f"tenders/{tender_id}" if tender_id is not None else f"organizations/{organization_id}"
        )
        storage_key = f"{scope_prefix}/{sha256}/{filename}"
        await storage.put(storage_key, content, content_type=mime_type)

        resolved_doc_type = doc_type or classify_document(filename, mime_type)
        try:
            document = await uow.documents.create(
                tender_id=tender_id,
                organization_id=None if tender_id is not None else organization_id,
                side=side,
                doc_type=resolved_doc_type,
                filename=filename,
                storage_key=storage_key,
                sha256=sha256,
                mime_type=mime_type,
                file_size_bytes=len(content),
                # PR 54: the uploader, once. A duplicate upload returned the
                # existing row above and never reaches this.
                uploaded_by=actor_user_id,
                kind_set_by=actor_user_id if kind_chosen else None,
            )
            # B13: only for a real tender document - see KNOWN_LIMITATIONS.md.
            # DocumentUploaded's one consumer (outbox_dispatcher's own
            # _document_uploaded_dispatch) always routes to parse_and_embed_
            # document, the generic tender-RAG ingestion pipeline; it has no
            # meaning for an organization-scoped knowledge upload (employee-
            # master, certifications, resumes, capability statements), which
            # already fires its own KnowledgeDocumentUploaded event via
            # knowledge_service.queue_knowledge_document_import. reprocess_
            # document (below) already refuses to act when tender_id is None
            # for the identical reason - this call site is what never adopted
            # that same guard.
            if tender_id is not None:
                await uow.outbox.create(
                    aggregate_type=AGGREGATE_DOCUMENT,
                    aggregate_id=document.id,
                    event_type=EVENT_DOCUMENT_UPLOADED,
                    payload=document_uploaded_payload(
                        document.id,
                        tender_id=tender_id,
                        organization_id=None,
                    ),
                    idempotency_key=document_uploaded_idempotency_key(document.id),
                )
            await uow.audit.create(
                organization_id=organization_id,
                actor_type="user",
                actor_id=str(actor_user_id),
                action="upload_client_docs" if tender_id is not None else "upload_knowledge_docs",
                tender_id=tender_id,
                target_type="document",
                target_id=document.id,
            )
            await uow.commit()
            return document, True
        except IntegrityError:
            # uq_tender_document_hash/uq_org_document_hash (Part C) PREVENTS
            # a duplicate row - it does not, by itself, make concurrent
            # uploads idempotent. Two concurrent create_document calls for
            # the same content both pass the get_by_tender_and_hash/
            # get_by_org_and_hash check above (neither sees the other's
            # not-yet-committed insert), both attempt create(), the
            # constraint lets exactly one through - the loser rolls back its
            # own failed insert and reads back the winner's row instead of
            # propagating an unhandled 500. Same pattern as readiness_
            # service.py's own evaluate_readiness race (KNOWN_LIMITATIONS.md:
            # "select-then-insert" family), found live this pass by a
            # concurrent-upload load test, not by inspection - two identical-
            # content uploads racing genuinely hit this.
            await uow.rollback()
            async with UnitOfWork() as reread_uow:
                existing = (
                    await reread_uow.documents.get_by_tender_and_hash(tender_id, sha256)
                    if tender_id is not None
                    else await reread_uow.documents.get_by_org_and_hash(organization_id, sha256)
                )
            if existing is None:
                # The constraint just fired, which only happens if a
                # matching row exists - not finding it a moment later would
                # mean something deleted it in between, a genuinely
                # exceptional state worth surfacing rather than masking.
                raise
            return existing, False


async def get_document(document_id: uuid.UUID) -> Document | None:
    async with UnitOfWork() as uow:
        return await uow.documents.get(document_id)


async def list_documents_for_tender(tender_id: uuid.UUID) -> list[Document]:
    async with UnitOfWork() as uow:
        return await uow.documents.list_for_tender(tender_id)


@dataclass(frozen=True)
class DocumentFacts:
    """What a document read serves beside the row itself (PR 54, decision
    0150): facts held in other tables, loaded for a whole list at once.

    `extraction_state`, `parts_total` and `parts_unread` are None for a
    library document: requirement extraction reads a bid's documents only.
    `parts_*` are the file's own chunks and those no completed extraction
    has read; both None for a kind extraction never reads, which has no
    entry in the coverage. `failure_code` is set only while the document's
    parse_status is failed."""

    extraction_state: ExtractionState | None
    parts_total: int | None
    parts_unread: int | None
    being_read: bool
    failure_code: str | None


async def _facts_for(uow: UnitOfWork, documents: list[Document]) -> dict[uuid.UUID, DocumentFacts]:
    """The facts of documents that share one scope: one bid's list, or one
    document. A fixed number of queries whatever the list's length: the
    coverage and the running extraction's list (per bid, so once here), and
    the failed runs (tests/route/test_document_query_counts.py)."""
    if not documents:
        return {}
    coverage: dict[uuid.UUID, tuple[int, int]] = {}
    being_read: set[uuid.UUID] = set()
    for tender_id in {d.tender_id for d in documents if d.tender_id is not None}:
        coverage |= await uow.documents.extraction_coverage_for_tender(tender_id)
        being_read |= await uow.workflow.documents_being_read(tender_id)
    failure_codes = await uow.documents.failure_codes_for([d.id for d in documents])

    facts: dict[uuid.UUID, DocumentFacts] = {}
    for document in documents:
        on_bid = document.tender_id is not None
        counts = coverage.get(document.id)
        total, unread = counts if counts is not None else (0, 0)
        facts[document.id] = DocumentFacts(
            extraction_state=(
                extraction_state(document.parse_status, document.doc_type, total, unread)
                if on_bid
                else None
            ),
            parts_total=counts[0] if counts is not None else None,
            parts_unread=counts[1] if counts is not None else None,
            being_read=document.id in being_read,
            failure_code=(
                failure_codes.get(document.id) if document.parse_status == "failed" else None
            ),
        )
    return facts


async def list_documents_with_facts(
    tender_id: uuid.UUID,
) -> list[tuple[Document, DocumentFacts]]:
    """A bid's documents, oldest first, each with its facts: the read
    behind GET /tenders/{id}/documents."""
    async with UnitOfWork() as uow:
        documents = await uow.documents.list_for_tender(tender_id)
        facts = await _facts_for(uow, documents)
    return [(document, facts[document.id]) for document in documents]


async def get_document_with_facts(
    document_id: uuid.UUID,
) -> tuple[Document, DocumentFacts] | None:
    """One document with its facts, from the same builder as the list, so a
    document reads the same in both."""
    async with UnitOfWork() as uow:
        document = await uow.documents.get(document_id)
        if document is None:
            return None
        facts = await _facts_for(uow, [document])
    return document, facts[document.id]


async def reprocess_document(
    document_id: uuid.UUID, organization_id: uuid.UUID, actor_user_id: uuid.UUID
) -> Document | None:
    """G2's POST /documents/{id}/reprocess - re-enqueues ingestion for a
    document that already exists in storage. Reuses DocumentUploaded rather
    than a separate event type, since the ingestion job is what needs to run
    again regardless of why; the idempotency_key gets a fresh uuid4 suffix
    each call since outbox_events.idempotency_key is unique and, unlike
    upload, a reprocess request isn't in I1's required-Idempotency-Key list -
    each call is a deliberate retry, not something that needs replay-safety
    at the HTTP layer. Retry-safety for the actual chunk writes lives in the
    ingestion job itself, not here.

    PR 57: its audit row is document_reprocess. Before, it wrote the upload's
    own action, so the bid's history said a document was added each time one
    was processed again. Rows written before this keep the old action.
    """
    async with UnitOfWork() as uow:
        document = await uow.documents.get(document_id)
        if document is None or document.tender_id is None:
            return None

        await uow.documents.update_parse_status(document_id, "queued")
        # Phase 4: without this, the ingestion job's consumer guard would
        # see the previous run "completed" and skip this deliberate re-run.
        await uow.documents.reopen_completed_ingestion_runs(document_id)
        await uow.outbox.create(
            aggregate_type=AGGREGATE_DOCUMENT,
            aggregate_id=document.id,
            event_type=EVENT_DOCUMENT_UPLOADED,
            payload=document_uploaded_payload(document.id, document.tender_id),
            idempotency_key=f"{document_uploaded_idempotency_key(document.id)}:reprocess:{uuid.uuid4()}",
        )
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action=ACTION_DOCUMENT_REPROCESS,
            tender_id=document.tender_id,
            target_type="document",
            target_id=document.id,
        )
        await uow.commit()
        return await uow.documents.get(document_id)


async def _refuse_while_in_use(
    uow: UnitOfWork, document: Document, tender_id: uuid.UUID, kinds: set[str]
) -> None:
    """PR 57: the two moments a document's kind may not move.

    - A requirement extraction is reading it: the document is on the frozen
      list of the bid's running extraction task, which a retry reads again.
    - A pricing check is running and the change is to or from a pricing
      workbook: the check listed the bid's workbooks when it started. Either
      form of the check counts: the operation a person starts, and the
      commercial step of the bid's run.
    """
    if document.id in await uow.workflow.documents_being_read(tender_id):
        raise DocumentBeingReadError()
    if DOC_TYPE_PRICING_WORKBOOK not in kinds:
        return
    if await uow.operations.get_active(tender_id, _PRICING_OPERATION_KIND) is not None:
        raise PricingCheckRunningError()
    run = await uow.workflow.get_active_run_for_tender(tender_id)
    if run is not None and any(
        task.task_type == _PRICING_TASK_TYPE and task.status == "running"
        for task in await uow.workflow.list_tasks(run.id)
    ):
        raise PricingCheckRunningError()


async def set_document_kind(
    document_id: uuid.UUID,
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    doc_type: str,
    *,
    may_leave: Callable[[str], bool],
) -> Document | None:
    """PR 57: a person gives a bid's document its kind (PATCH
    /documents/{id}). None for a document that does not exist or is the
    library's: a library document's kind is the route it was imported by.

    The checks, in order, all under the document's row lock:
    1. the kind is one a person may set on a bid (DocumentKindInvalidError);
    2. the kind it already has: nothing is written and the document is the
       answer, so a second click records nothing;
    3. `may_leave(kind it has now)`: the caller may open a document of that
       kind. The rule is the API's (tenderos_api.redaction), so it is passed
       in and asked here, about the kind as stored now and not as the route
       read it a moment ago (DocumentKindRestrictedError);
    4. the kind fits the file: the pricing workbook only for a file the
       pricing reader opens (DocumentKindInvalidError);
    5. nothing is reading it (_refuse_while_in_use).

    What a change does:
    - the kind, who set it and when; a workbook's unit is cleared with it
      (DocumentRepository.set_kind);
    - the requirements whose primary source is on the document are settled
      (requirement_service.settle_source_marks): a change away from a kind
      that holds requirements begins the cause not_a_source for them; any
      other change begins nothing, and a mark goes only when no cause holds;
    - one audit row, document_kind_change, with the two kinds and how many
      requirements were marked and cleared.

    Nothing is written to chunks, and no state version moves: neither a
    document's kind nor a requirement's source mark is in the graph. A
    document that becomes a requirement source has never been read, so
    readiness's "not read" blocker holds the bid until the next extraction.

    Lock order: the bid's requirement-set lock (extraction's persist takes
    it too, so a requirement written while this runs is marked by one of the
    two), the document, the requirements.
    """
    if doc_type not in BID_SETTABLE_KINDS:
        raise DocumentKindInvalidError()
    async with UnitOfWork() as uow:
        found = await uow.documents.get(document_id)
        if found is None or found.tender_id is None:
            return None
        tender_id = found.tender_id
        await uow.requirements.lock_tender_requirements(tender_id)
        document = await uow.documents.get_for_update(document_id)
        if document is None:
            return None
        old_kind = document.doc_type
        if old_kind == doc_type:
            return document
        if not may_leave(old_kind):
            raise DocumentKindRestrictedError(old_kind)
        if not may_set_kind(doc_type, document.filename):
            raise DocumentKindInvalidError()
        await _refuse_while_in_use(uow, document, tender_id, {old_kind, doc_type})

        unit_cleared = document.amount_unit is not None
        await uow.documents.set_kind(document, doc_type, actor_user_id)
        left_the_sources = old_kind in REQUIREMENT_SOURCES and doc_type not in REQUIREMENT_SOURCES
        settled = await requirement_service.settle_source_marks(
            uow,
            await uow.requirements.ids_with_source_on_document(document_id),
            began=NOT_A_SOURCE if left_the_sources else None,
        )
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action=ACTION_DOCUMENT_KIND_CHANGE,
            tender_id=tender_id,
            target_type="document",
            target_id=document.id,
            before={"doc_type": old_kind},
            after={"doc_type": doc_type},
            metadata={
                "requirements_marked": settled.marked,
                "requirements_cleared": settled.cleared,
                "amount_unit_cleared": unit_cleared,
            },
        )
        await uow.commit()
        return await uow.documents.get(document_id)


async def set_amount_unit(
    document_id: uuid.UUID,
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    amount_unit: str | None,
) -> Document | None:
    """PR 57: a person says how a pricing workbook's figures are to be read
    (rupees, lakhs or crores), or clears that (None). None is returned for a
    document that does not exist or is the library's.

    Only a document commercial validation prices has a unit
    (NotAPricingWorkbookError). The unit it already has writes nothing and
    records nothing. Otherwise: the unit, who set it and when, and one audit
    row, pricing_unit_set, with the unit before and after.

    Nothing is recomputed and no state version moves: the unit is read when
    the pricing sheets are served (the total in rupees), stored nowhere
    else, and not in the graph.
    """
    async with UnitOfWork() as uow:
        document = await uow.documents.get_for_update(document_id)
        if document is None or document.tender_id is None:
            return None
        if not is_priced(document.doc_type, document.filename):
            raise NotAPricingWorkbookError()
        before = document.amount_unit
        if before == amount_unit:
            return document
        await uow.documents.set_amount_unit(document, amount_unit, actor_user_id)
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action=ACTION_PRICING_UNIT_SET,
            tender_id=document.tender_id,
            target_type="document",
            target_id=document.id,
            before={"amount_unit": before},
            after={"amount_unit": amount_unit},
        )
        await uow.commit()
        return await uow.documents.get(document_id)
