import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy.exc import IntegrityError

from tenderos_backend.core.document_kinds import (
    BID_SETTABLE_KINDS,
    CLOSED_KINDS,
    DOC_TYPE_PRICING_WORKBOOK,
    REQUIREMENT_SOURCES,
    ExtractionState,
    extraction_state,
    is_priced,
    is_workbook_file,
    may_set_kind,
    opens_to_every_member,
)
from tenderos_backend.core.hashing import sha256_hex
from tenderos_backend.db.models.document import CHUNK_ORIGIN_SYNTHETIC, Document, DocumentChunk
from tenderos_backend.db.repositories.document_usage import document_usage
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import (
    AGGREGATE_DOCUMENT,
    EVENT_DOCUMENT_UPLOADED,
    document_uploaded_idempotency_key,
    document_uploaded_payload,
)
from tenderos_backend.domain.requirement_source import NOT_A_SOURCE, REPLACED
from tenderos_backend.domain.services import requirement_service
from tenderos_backend.ingestion.chunk import normalize_text
from tenderos_backend.ingestion.classify import classify_document
from tenderos_backend.ingestion.embed import embed_texts

# PR 57: the audit actions this module writes for a bid's document, each
# its own line in the bid's history (domain/history.py).
ACTION_DOCUMENT_REPROCESS = "document_reprocess"
ACTION_DOCUMENT_KIND_CHANGE = "document_kind_change"
ACTION_PRICING_UNIT_SET = "pricing_unit_set"
# PR 57b.
ACTION_DOCUMENT_REPLACE = "document_replace"
ACTION_DOCUMENT_REMOVE = "document_remove"
ACTION_SUBMISSION_ITEM_STATUS_CHANGE = "submission_item_status_change"

logger = logging.getLogger(__name__)

# The run step and the operation that price a bid's workbooks: both list
# them when they start.
_PRICING_TASK_TYPE = "commercial_validation"
_PRICING_OPERATION_KIND = "commercial_validation"
# PR 61: the operation that copies the bid's files into its submission pack.
_PACK_OPERATION_KIND = "submission_pack"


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


class SubmissionPackBuildingError(Exception):
    """PR 61: a submission pack build is queued or running for the bid. It
    lists the bid's files and then copies them, so a file may not be
    removed, replaced or given another kind until it ends."""


class NotAPricingWorkbookError(Exception):
    """A unit was set on a document commercial validation does not price."""


class DocumentSupersededError(Exception):
    """PR 57b: the document has been replaced by a newer version. Only the
    current version is replaced, removed, processed again or given a kind
    or a unit. `current_document_id` is the bid's current version of the
    file."""

    def __init__(self, current_document_id: uuid.UUID) -> None:
        super().__init__(str(current_document_id))
        self.current_document_id = current_document_id


class DocumentDuplicateError(Exception):
    """PR 57b: these bytes are already on the bid as another current
    document, `document_id` (uq_tender_document_hash holds one current row
    per file)."""

    def __init__(self, document_id: uuid.UUID) -> None:
        super().__init__(str(document_id))
        self.document_id = document_id


class DocumentInUseError(Exception):
    """PR 57b: something on the bid rests on the document, so it is not
    removed. `used_by` counts each kind of pointer (document_usage)."""

    def __init__(self, used_by: dict[str, int]) -> None:
        super().__init__(used_by)
        self.used_by = used_by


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
    # PR 57b: the version that replaced this one; None while it is current.
    superseded_by_document_id: uuid.UUID | None = None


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
    # PR 57b: only a superseded version has a successor, so a list of
    # current documents asks nothing more here.
    successors = await uow.documents.successor_ids(
        [d.id for d in documents if d.superseded_at is not None]
    )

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
            superseded_by_document_id=successors.get(document.id),
        )
    return facts


async def list_documents_with_facts(
    tender_id: uuid.UUID, *, include_superseded: bool = False
) -> list[tuple[Document, DocumentFacts]]:
    """A bid's documents, oldest first, each with its facts: the read
    behind GET /tenders/{id}/documents. PR 57b: current versions only,
    unless `include_superseded` adds the versions they replaced."""
    async with UnitOfWork() as uow:
        documents = await uow.documents.list_for_tender(
            tender_id, include_superseded=include_superseded
        )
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

    PR 57b (D16): refused for a superseded version (DocumentSupersededError:
    re-reading an old file would mark its requirements text_gone for
    nothing) and while a requirement extraction is reading the document
    (DocumentBeingReadError: a retry of that extraction must read the
    chunks it began with). Both are judged under the bid's requirement-set
    lock and the document's row lock, the order replace and the kind change
    use, so a freeze that commits first is seen. A reprocess that passed
    here before a freeze is caught by the parse job itself (D20).
    """
    async with UnitOfWork() as uow:
        found = await uow.documents.get(document_id)
        if found is None or found.tender_id is None:
            return None
        tender_id = found.tender_id
        await uow.requirements.lock_tender_requirements(tender_id)
        document = await uow.documents.get_for_update(document_id)
        if document is None or document.tender_id is None:
            return None
        await _refuse_superseded(uow, document)
        if document.id in await uow.workflow.documents_being_read(tender_id):
            raise DocumentBeingReadError()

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


async def _refuse_superseded(uow: UnitOfWork, document: Document) -> None:
    """PR 57b: DocumentSupersededError, naming the current version, when
    the document has been replaced."""
    if document.superseded_at is not None:
        current = await uow.documents.current_version_of(document)
        raise DocumentSupersededError(current.id)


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

    PR 61: also a replace or a remove, not only a kind change (all three
    call this under the bid's requirement-set lock), and one more moment,
    for any kind: a submission pack build is queued or running. Its request
    took the same lock when it created the operation, so a write that gets
    the lock after that commit sees the operation here; the build's snapshot
    and its copying of the files come later, and must find each file it
    lists still stored and still of the kind it read.
    """
    if document.id in await uow.workflow.documents_being_read(tender_id):
        raise DocumentBeingReadError()
    if await uow.operations.get_active(tender_id, _PACK_OPERATION_KIND) is not None:
        raise SubmissionPackBuildingError()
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


async def _close_earlier_versions(
    uow: UnitOfWork,
    document: Document,
    kind: str,
    actor_user_id: uuid.UUID,
    *,
    old_kind: str,
    may_leave: Callable[[str], bool],
) -> int:
    """Closes the older versions of a file whose kind not every member can
    open. Each version is opened by its own kind, so without this the older
    ones stay open to everyone. Returns how many were given `kind`: those
    that were open, and those that followed the file.

    - A version every member can open is given `kind`, whoever makes the
      change.
    - A version that closed with the file before (_closed_with_its_file)
      follows it when the file goes from `old_kind` to another closed kind,
      also when the file was open in between: a file called a CV by mistake
      and then the price workbook would leave its older versions to the
      people who read CVs. It follows only when the caller may open it as it
      is now (`may_leave`, asked about the version's own kind as it is about
      the file's). Without that, somebody who cannot see prices could call
      an opened file a CV, and its old prices would open to those who read
      CVs.
    - Any other closed version keeps its kind. One that was called a CV
      itself, while it was the current file, may be a real CV. So does a
      version of a kind the code does not know.
    - The kind is written as it is, not judged against the file. A person
      cannot call a PDF the price workbook, because the pricing reader opens
      .xlsx only, but an older PDF of a price workbook has to close with it.
      Nothing prices it: every bid-wide reader takes current versions only.
    - Nothing opens them again. The kind of a superseded version cannot be
      changed, and one that a remove makes current again comes back closed.
    - No requirement is marked here: `replaced` holds for an older version
      whatever its kind is.

    Called after the document's own row is locked. The older versions are
    locked after it, the newest first."""
    if kind not in CLOSED_KINDS:
        return 0
    closed = 0
    for earlier in await uow.documents.earlier_versions_for_update(document):
        follows = (
            kind not in (old_kind, earlier.doc_type)
            and _closed_with_its_file(earlier)
            and may_leave(earlier.doc_type)
        )
        if opens_to_every_member(earlier.doc_type) or follows:
            await uow.documents.set_kind(earlier, kind, actor_user_id)
            closed += 1
    return closed


def _closed_with_its_file(earlier: Document) -> bool:
    """Whether an older version got its closed kind from
    _close_earlier_versions, and not while it was the current file.

    Nobody can give a superseded version a kind, so a kind set at or after
    the moment it was superseded came with the file. The two writers keep
    the times in that order whatever the clock does
    (DocumentRepository.set_kind and mark_superseded). A kind guessed from
    the name has no time, and a kind the code does not know is not one that
    was given here."""
    return (
        earlier.doc_type in CLOSED_KINDS
        and earlier.superseded_at is not None
        and earlier.kind_set_at is not None
        and earlier.kind_set_at >= earlier.superseded_at
    )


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
    0. PR 57b: the document is current (DocumentSupersededError);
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
    - a change to a kind not every member can open closes the older versions
      with it, and those that closed with it before follow it to that kind
      (_close_earlier_versions). A change that opens the document leaves
      them closed;
    - the requirements whose primary source is on the document are settled
      (requirement_service.settle_source_marks): a change away from a kind
      that holds requirements begins the cause not_a_source for them; any
      other change begins nothing, and a mark goes only when no cause holds;
    - one audit row, document_kind_change, with the two kinds, how many
      requirements were marked and cleared, and how many older versions
      were closed or followed (older_versions_closed).

    Nothing is written to chunks, and no state version moves: neither a
    document's kind nor a requirement's source mark is in the graph. A
    document that becomes a requirement source has never been read, so
    readiness's "not read" blocker holds the bid until the next extraction.

    Lock order: the bid's requirement-set lock (extraction's persist takes
    it too, so a requirement written while this runs is marked by one of the
    two), the document, its older versions from the newest to the oldest,
    the requirements.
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
        # PR 57b: nobody gives a superseded version a kind, so a replaced
        # workbook can never be re-kinded into the open.
        await _refuse_superseded(uow, document)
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
        older_closed = await _close_earlier_versions(
            uow, document, doc_type, actor_user_id, old_kind=old_kind, may_leave=may_leave
        )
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
                "older_versions_closed": older_closed,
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

    Only a current document commercial validation prices has a unit
    (DocumentSupersededError, then NotAPricingWorkbookError). The unit it
    already has writes nothing and records nothing. Otherwise: the unit,
    who set it and when, and one audit row, pricing_unit_set, with the unit
    before and after.

    Nothing is recomputed and no state version moves: the unit is read when
    the pricing sheets are served (the total in rupees), stored nowhere
    else, and not in the graph.
    """
    async with UnitOfWork() as uow:
        document = await uow.documents.get_for_update(document_id)
        if document is None or document.tender_id is None:
            return None
        # PR 57b: a replaced workbook's unit is history, like its prices.
        await _refuse_superseded(uow, document)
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


async def _send_matched_items_to_review(
    uow: UnitOfWork,
    document_id: uuid.UUID,
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
) -> int:
    """PR 57b: the submission items a person matched to a version just
    replaced go to needs_review, each with its own
    submission_item_status_change row (the writer's shape in
    requirement_service.update_submission_item_status). They stay matched
    to the old version; a person matches them to the new one with the
    existing PATCH. Returns how many changed. Not projected: no bump."""
    changed = 0
    for item in await uow.requirements.submission_items_matched_to_for_update(document_id):
        if item.status == "needs_review":
            continue
        matched = str(item.matched_document_id) if item.matched_document_id else None
        before = {"status": item.status, "matched_document_id": matched}
        await uow.requirements.update_submission_item(item.id, status="needs_review")
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action=ACTION_SUBMISSION_ITEM_STATUS_CHANGE,
            tender_id=item.tender_id,
            target_type="submission_item",
            target_id=item.id,
            before=before,
            after={"status": "needs_review", "matched_document_id": matched},
        )
        changed += 1
    return changed


async def replace_document(
    document_id: uuid.UUID,
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    *,
    filename: str,
    content: bytes,
    mime_type: str | None,
    kind: str | None,
    may_leave: Callable[[str], bool],
) -> tuple[Document, bool] | None:
    """PR 57b: a newer version of a bid's document (POST
    /documents/{id}/replacement). Returns (document, is_new): the new
    version and True when one was written; the document the request
    already describes and False when nothing was. None for a document that
    does not exist or is the library's.

    The checks, in order, each before any write:
    1. `kind`, when given, is one a person may give this file
       (DocumentKindInvalidError), as upload checks it;
    2. under the bid's requirement-set lock and then the document's row
       lock (the kind change's order), the document is current. A
       superseded one whose successor has these bytes is a retried request:
       that successor, nothing written. Otherwise DocumentSupersededError
       naming the current version;
    3. the bytes are its own: the document, nothing written;
    4. `may_leave(its kind)`: the caller may open the document as it is now
       (DocumentKindRestrictedError). The rule is the API's, as for the kind
       change. `kind` is not asked about: a caller may close a file to
       themselves, as an upload and a kind change allow;
    5. the kind that results (`kind`, or the one it has) fits the new file:
       a pricing workbook only for a file the pricing reader opens
       (DocumentKindInvalidError);
    6. the bytes are not another current document of the bid
       (DocumentDuplicateError);
    7. nothing is reading it (_refuse_while_in_use, with both kinds).

    The writes, one transaction:
    1. the file is stored first, at upload's key, so a failure after it
       leaves a file no row names, never a row without its file;
    2. the old row is marked superseded; the new row is version + 1,
       supersedes the old one, is uploaded by the caller, and has the old
       kind (with who set it and when) or `kind` set by the caller now. No
       unit (D13): a new workbook's figures are read again. When the new
       row's kind is not one every member can open, given or carried, the
       versions before it close too, and those that closed with the file
       before follow it to a kind that is new to it
       (_close_earlier_versions);
    3. the outbox event that parses the new row, as any upload;
    4. the requirements whose primary source is on the old version are
       settled with the cause `replaced` beginning;
    5. under the tender's row lock, taken last here, the old version's
       evidence links with no knowledge item are set invalid and
       unverified, and the state version moves once if any changed (the
       graph projects both values). A pricing finding's resolve takes the
       tender's row first and then writes its note as a chunk of the
       workbook. The document's row lock here lets that insert through
       (DocumentRepository.get_for_update), so a resolve that holds the
       tender's row when this reaches it finishes first: the finding is
       resolved, and this then sets the resolve's new link invalid with
       the others. A resolve that starts after this commits sees the
       workbook replaced and is refused;
    6. the submission items matched to the old version go to review;
    7. one audit row, document_replace, on the new row, with counts only.

    Nothing that points at the old version is moved: its chunks, citations,
    sheets and findings stay where they are, and every bid-wide reader
    stops counting them because they are no longer current. The next
    extraction adopts the requirements it finds again, word for word.
    """
    kind_chosen = kind is not None
    if kind is not None and not may_set_kind(kind, filename):
        raise DocumentKindInvalidError()
    sha256 = sha256_hex(content)

    async with UnitOfWork() as uow:
        found = await uow.documents.get(document_id)
        if found is None or found.tender_id is None:
            return None
        tender_id = found.tender_id
        await uow.requirements.lock_tender_requirements(tender_id)
        document = await uow.documents.get_for_update(document_id)
        if document is None or document.tender_id is None:
            return None
        if document.superseded_at is not None:
            successor = await uow.documents.get_successor(document.id)
            if successor is not None and successor.sha256 == sha256:
                return successor, False
            current = await uow.documents.current_version_of(document)
            raise DocumentSupersededError(current.id)
        if document.sha256 == sha256:
            return document, False
        old_kind = document.doc_type
        if not may_leave(old_kind):
            raise DocumentKindRestrictedError(old_kind)
        new_kind = kind if kind is not None else old_kind
        if new_kind == DOC_TYPE_PRICING_WORKBOOK and not is_workbook_file(filename):
            raise DocumentKindInvalidError()
        duplicate = await uow.documents.get_by_tender_and_hash(tender_id, sha256)
        if duplicate is not None:
            raise DocumentDuplicateError(duplicate.id)
        await _refuse_while_in_use(uow, document, tender_id, {old_kind, new_kind})

        storage_key = f"tenders/{tender_id}/{sha256}/{filename}"
        await storage.put(storage_key, content, content_type=mime_type)

        await uow.documents.mark_superseded(document, datetime.now(UTC))
        try:
            replacement = await uow.documents.create(
                tender_id=tender_id,
                side=document.side,
                doc_type=new_kind,
                filename=filename,
                storage_key=storage_key,
                sha256=sha256,
                mime_type=mime_type,
                file_size_bytes=len(content),
                version=document.version + 1,
                supersedes_document_id=document.id,
                uploaded_by=actor_user_id,
                kind_set_by=actor_user_id if kind_chosen else None,
            )
        except IntegrityError:
            # These bytes landed on the bid as a new upload after check 6
            # (uq_tender_document_hash refused the second current row).
            await uow.rollback()
            async with UnitOfWork() as reread:
                landed = await reread.documents.get_by_tender_and_hash(tender_id, sha256)
            if landed is None:
                raise
            raise DocumentDuplicateError(landed.id) from None
        if not kind_chosen:
            # The kind carried, with who chose it and when (null for
            # TenderOS's guess from the file name).
            await uow.documents.carry_kind_setter(replacement, document)
        older_closed = await _close_earlier_versions(
            uow, replacement, new_kind, actor_user_id, old_kind=old_kind, may_leave=may_leave
        )

        await uow.outbox.create(
            aggregate_type=AGGREGATE_DOCUMENT,
            aggregate_id=replacement.id,
            event_type=EVENT_DOCUMENT_UPLOADED,
            payload=document_uploaded_payload(replacement.id, tender_id=tender_id),
            idempotency_key=document_uploaded_idempotency_key(replacement.id),
        )
        settled = await requirement_service.settle_source_marks(
            uow,
            await uow.requirements.ids_with_source_on_document(document.id),
            began=REPLACED,
        )
        await uow.tenders.get_for_update(tender_id)
        links_invalid = await uow.compliance.set_item_less_links_on_document(
            document.id, valid=False
        )
        if links_invalid:
            await uow.tenders.bump_state_version(tender_id)
        items_to_review = await _send_matched_items_to_review(
            uow, document.id, organization_id, actor_user_id
        )
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action=ACTION_DOCUMENT_REPLACE,
            tender_id=tender_id,
            target_type="document",
            target_id=replacement.id,
            metadata={
                "requirements_marked": settled.marked,
                "links_set_invalid": links_invalid,
                "submission_items_to_review": items_to_review,
                "older_versions_closed": older_closed,
            },
        )
        await uow.commit()
        return replacement, True


async def remove_document(
    document_id: uuid.UUID,
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    *,
    may_leave: Callable[[str], bool],
) -> bool:
    """PR 57b: removes a bid's document (DELETE /documents/{id}). False for
    a document that does not exist or is the library's; True once removed.

    The checks, in order, each before any write, under the bid's
    requirement-set lock and then the document's row lock:
    1. the document is current (DocumentSupersededError);
    2. `may_leave(its kind)` (DocumentKindRestrictedError), as replace;
    3. nothing is reading it (_refuse_while_in_use);
    4. nothing rests on it: every pointer document_usage counts is zero
       (DocumentInUseError with the counts);
    5. when it replaced a version (D8): that version can be current again.
       If its bytes have since come back as another current document,
       restoring it would make two current rows of one file, which
       uq_tender_document_hash refuses, so DocumentDuplicateError names
       that document.

    Then, one transaction: the row is deleted (its chunks, ingestion runs,
    sheets and line items go with it by cascade). A pointer written between
    the count and the delete makes the database refuse the delete
    (migration 060's foreign keys); that is rolled back and answered as in
    use, counted again. When the document was a replacement, the version it
    replaced is current again: its requirements are settled with no cause
    beginning (replaced ends), and its evidence links with no knowledge item
    are set valid and verified again, the state version moving once if any
    changed. One audit row, document_remove, with the kind and no file
    name (D7).

    After the commit, the stored file is deleted when no row names its key
    any more: a superseded version with the same bytes and name shares it.

    A replacement that has been read or priced has pointers of its own, so
    it is refused here (D19); the way back is to replace it again with the
    old file.
    """
    async with UnitOfWork() as uow:
        found = await uow.documents.get(document_id)
        if found is None or found.tender_id is None:
            return False
        tender_id = found.tender_id
        await uow.requirements.lock_tender_requirements(tender_id)
        document = await uow.documents.get_for_update(document_id)
        if document is None or document.tender_id is None:
            return False
        await _refuse_superseded(uow, document)
        kind = document.doc_type
        if not may_leave(kind):
            raise DocumentKindRestrictedError(kind)
        await _refuse_while_in_use(uow, document, tender_id, {kind})
        used_by = await document_usage(uow.session, document.id)
        if used_by:
            raise DocumentInUseError(used_by)
        previous: Document | None = None
        if document.supersedes_document_id is not None:
            previous = await uow.documents.get_for_update(document.supersedes_document_id)
            if previous is not None:
                same_bytes = await uow.documents.get_by_tender_and_hash(tender_id, previous.sha256)
                if same_bytes is not None and same_bytes.id != document.id:
                    raise DocumentDuplicateError(same_bytes.id)

        storage_key = document.storage_key
        try:
            await uow.documents.remove(document)
        except IntegrityError:
            await uow.rollback()
            async with UnitOfWork() as recount:
                used_by = await document_usage(recount.session, document_id)
            raise DocumentInUseError(used_by) from None

        restored_cleared = 0
        links_valid = 0
        if previous is not None:
            await uow.documents.restore_current(previous)
            settled = await requirement_service.settle_source_marks(
                uow,
                await uow.requirements.ids_with_source_on_document(previous.id),
                began=None,
            )
            restored_cleared = settled.cleared
            await uow.tenders.get_for_update(tender_id)
            links_valid = await uow.compliance.set_item_less_links_on_document(
                previous.id, valid=True
            )
            if links_valid:
                await uow.tenders.bump_state_version(tender_id)
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action=ACTION_DOCUMENT_REMOVE,
            tender_id=tender_id,
            target_type="document",
            target_id=document_id,
            before={"doc_type": kind},
            metadata={
                "restored_document_id": str(previous.id) if previous is not None else None,
                "requirements_cleared": restored_cleared,
                "links_set_valid": links_valid,
            },
        )
        await uow.commit()

    async with UnitOfWork() as uow:
        still_named = await uow.documents.storage_key_in_use(storage_key)
    if not still_named:
        try:
            await storage.delete(storage_key)
        except Exception:
            # The row is gone and committed; a file no row names is
            # harmless, and the removal has happened.
            logger.warning("document_remove: stored file not deleted", exc_info=True)
    return True
