import logging
import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import UTC, datetime

import sqlalchemy as sa
from sqlalchemy import ColumnElement, func, select, text, update
from sqlalchemy.dialects.postgresql import TSQUERY
from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.core.document_kinds import REQUIREMENT_SOURCES, TextAccess
from tenderos_backend.db.models.document import (
    CHUNK_ORIGIN_PARSED,
    CHUNK_ORIGIN_SYNTHETIC,
    Document,
    DocumentChunk,
    DocumentIngestionRun,
)
from tenderos_backend.db.models.user import User

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class CitedChunkRow:
    """One cited chunk as DocumentRepository.cited_chunks read it: where it
    sits, and its text when the caller may load it (None otherwise, and
    always None when no text was asked for)."""

    chunk_id: uuid.UUID
    synthetic: bool
    page_num: int | None
    sheet_name: str | None
    heading_path: list[str]
    document_id: uuid.UUID
    document_filename: str
    document_kind: str
    page_count: int | None
    on_bid: bool
    text: str | None


def loadable_text(access: TextAccess, *, on_bid: ColumnElement[bool]) -> ColumnElement[bool]:
    """The SQL twin of TextAccess.rule_for: true for a chunk whose text this
    caller may load (in full or to be masked). Shared by the two reads that
    select text by role, cited_chunks here and the evidence read
    (ComplianceRepository.evidence_sources), so they cannot drift.
    tests/integration/test_cited_chunks.py holds it equal to rule_for for
    every kind, origin and scope.
    """
    pricing_note = sa.and_(DocumentChunk.origin == CHUNK_ORIGIN_SYNTHETIC, on_bid)
    return sa.or_(
        sa.and_(pricing_note, sa.literal(access.pricing_notes)),
        sa.and_(sa.not_(pricing_note), Document.doc_type.in_(access.loadable)),
    )


# The first key of the two-key advisory lock create_synthetic_chunk takes per
# document (plan item 59). Distinct from refresh_tokens.py's 3401 and
# graph_projection.py's 3402 (tests/unit/test_advisory_lock_classes.py).
_SYNTHETIC_CHUNK_LOCK_CLASS = 3403


class DocumentRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get_by_tender_and_hash(self, tender_id: uuid.UUID, sha256: str) -> Document | None:
        result = await self._session.execute(
            select(Document).where(Document.tender_id == tender_id, Document.sha256 == sha256)
        )
        return result.scalar_one_or_none()

    async def get_by_org_and_hash(self, organization_id: uuid.UUID, sha256: str) -> Document | None:
        # Org-scoped sibling of get_by_tender_and_hash above - B6's first
        # caller of the uq_org_document_hash index 003_documents.py already
        # created but nothing used until now (B4 only ever uploaded
        # tender-scoped documents).
        result = await self._session.execute(
            select(Document).where(
                Document.organization_id == organization_id, Document.sha256 == sha256
            )
        )
        return result.scalar_one_or_none()

    async def create(
        self,
        side: str,
        doc_type: str,
        filename: str,
        storage_key: str,
        sha256: str,
        mime_type: str | None,
        file_size_bytes: int,
        tender_id: uuid.UUID | None = None,
        organization_id: uuid.UUID | None = None,
        version: int = 1,
        supersedes_document_id: uuid.UUID | None = None,
        uploaded_by: uuid.UUID | None = None,
        kind_set_by: uuid.UUID | None = None,
    ) -> Document:
        """PR 54: `uploaded_by` names the uploader while that user exists,
        the rule migration 057's backfill applies to the documents already
        stored. It is looked up here so an id with no user row (a user
        removed while their upload was in flight, or a caller that is not a
        person) stores a document with no uploader, where the foreign key
        would otherwise refuse the whole upload.

        PR 57: `kind_set_by` is given when the uploader chose the kind, and
        records them and the time. Left out, the kind is the guess from the
        file name and both stay null."""
        if uploaded_by is not None:
            uploaded_by = await self._session.scalar(select(User.id).where(User.id == uploaded_by))
        kind_set_at = datetime.now(UTC) if kind_set_by is not None else None
        if kind_set_by is not None:
            kind_set_by = await self._existing_user(kind_set_by)
        document = Document(
            tender_id=tender_id,
            organization_id=organization_id,
            side=side,
            doc_type=doc_type,
            filename=filename,
            storage_key=storage_key,
            sha256=sha256,
            mime_type=mime_type,
            file_size_bytes=file_size_bytes,
            version=version,
            supersedes_document_id=supersedes_document_id,
            uploaded_by=uploaded_by,
            kind_set_by=kind_set_by,
            kind_set_at=kind_set_at,
        )
        self._session.add(document)
        await self._session.flush()
        return document

    async def get(self, document_id: uuid.UUID) -> Document | None:
        return await self._session.get(Document, document_id)

    async def get_for_update(self, document_id: uuid.UUID) -> Document | None:
        """PR 57: the document's row, locked, read as it is stored now. A
        change of kind or unit judges the kind under this lock, so two
        changes of one document take their turn and neither is judged
        against a kind the other has already replaced."""
        result = await self._session.execute(
            select(Document)
            .where(Document.id == document_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return result.scalar_one_or_none()

    async def set_kind(self, document: Document, doc_type: str, set_by: uuid.UUID) -> None:
        """PR 57: a person gave the document this kind. The one writer of a
        kind after the row is created. A unit belongs to a pricing workbook
        only (ck_document_amount_unit_kind), so it is cleared here with the
        kind, in the same statement: the kind decided how the figures were
        read, and a document that comes back to being a workbook is asked
        its unit again.

        The setter is looked up BEFORE any column is assigned: a query
        flushes what is pending first (autoflush), and a row flushed with
        its new kind and its old unit is refused by that check."""
        setter = await self._existing_user(set_by)
        document.doc_type = doc_type
        document.kind_set_by = setter
        document.kind_set_at = datetime.now(UTC)
        document.amount_unit = None
        document.amount_unit_set_by = None
        document.amount_unit_set_at = None
        await self._session.flush()

    async def set_amount_unit(
        self, document: Document, amount_unit: str | None, set_by: uuid.UUID
    ) -> None:
        """PR 57: a person set, or cleared, a pricing workbook's unit. A
        cleared unit has no setter and no time (ck_document_amount_unit_set);
        who cleared it is the audit row's.

        The setter is looked up BEFORE any column is assigned, as in
        set_kind: the lookup's autoflush would otherwise write a unit with
        no time, which that check refuses."""
        setter = await self._existing_user(set_by) if amount_unit is not None else None
        document.amount_unit = amount_unit
        document.amount_unit_set_by = setter
        document.amount_unit_set_at = datetime.now(UTC) if amount_unit is not None else None
        await self._session.flush()

    async def _existing_user(self, user_id: uuid.UUID) -> uuid.UUID | None:
        """The id when that user's row exists, as create() does for the
        uploader: an id with no row would have the foreign key refuse the
        whole write."""
        return await self._session.scalar(select(User.id).where(User.id == user_id))

    async def doc_types_for(self, document_ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
        """Each listed document's doc_type, in one query (PR 47: which
        knowledge items' sources are resumes). An id with no row is absent."""
        if not document_ids:
            return {}
        result = await self._session.execute(
            select(Document.id, Document.doc_type).where(Document.id.in_(document_ids))
        )
        return {row.id: row.doc_type for row in result}

    async def cited_chunks(
        self, chunk_ids: Collection[uuid.UUID], *, access: TextAccess, with_text: bool
    ) -> dict[uuid.UUID, CitedChunkRow]:
        """PR 53 (decision 0149): each cited chunk with its document and its
        place in it, in one statement however many chunks.

        `access` is required: the text is selected through a CASE built from
        it, so a chunk this caller may not read comes back with no text and
        that text never leaves the database. `with_text=False` selects no
        text at all (the requirements list carries locations only). A chunk
        id with no row is absent.
        """
        ids = set(chunk_ids)
        if not ids:
            return {}
        on_bid = Document.tender_id.is_not(None)
        text_column = (
            sa.case((loadable_text(access, on_bid=on_bid), DocumentChunk.chunk_text), else_=None)
            if with_text
            else sa.null()
        )
        result = await self._session.execute(
            select(
                DocumentChunk.id.label("chunk_id"),
                DocumentChunk.origin,
                DocumentChunk.page_num,
                DocumentChunk.sheet_name,
                DocumentChunk.heading_path,
                Document.id.label("document_id"),
                Document.filename,
                Document.doc_type,
                Document.page_count,
                on_bid.label("on_bid"),
                text_column.label("text"),
            )
            .join(Document, Document.id == DocumentChunk.document_id)
            .where(DocumentChunk.id.in_(ids))
        )
        return {
            row.chunk_id: CitedChunkRow(
                chunk_id=row.chunk_id,
                synthetic=row.origin == CHUNK_ORIGIN_SYNTHETIC,
                page_num=row.page_num,
                sheet_name=row.sheet_name,
                heading_path=list(row.heading_path or []),
                document_id=row.document_id,
                document_filename=row.filename,
                document_kind=row.doc_type,
                page_count=row.page_count,
                on_bid=row.on_bid,
                text=row.text,
            )
            for row in result
        }

    async def list_for_tender(self, tender_id: uuid.UUID) -> list[Document]:
        result = await self._session.execute(
            select(Document).where(Document.tender_id == tender_id).order_by(Document.created_at)
        )
        return list(result.scalars().all())

    async def update_parse_status(
        self,
        document_id: uuid.UUID,
        status: str,
        page_count: int | None = None,
        sheet_count: int | None = None,
    ) -> None:
        document = await self._session.get(Document, document_id)
        if document is None:
            raise ValueError(f"Document {document_id} not found")
        document.parse_status = status
        if page_count is not None:
            document.page_count = page_count
        if sheet_count is not None:
            document.sheet_count = sheet_count
        await self._session.flush()

    async def failure_codes_for(self, document_ids: Collection[uuid.UUID]) -> dict[uuid.UUID, str]:
        """PR 54: why each listed document's parse failed, as the fixed code
        its failed ingestion run holds, in one query. A document with no
        failed run has no entry. A document has one run per parser version;
        if several failed, the one that ended last speaks for it."""
        if not document_ids:
            return {}
        result = await self._session.execute(
            select(DocumentIngestionRun.document_id, DocumentIngestionRun.error_code)
            .where(
                DocumentIngestionRun.document_id.in_(set(document_ids)),
                DocumentIngestionRun.status == "failed",
                DocumentIngestionRun.error_code.is_not(None),
            )
            .order_by(
                DocumentIngestionRun.document_id,
                DocumentIngestionRun.completed_at.asc().nulls_first(),
                DocumentIngestionRun.id,
            )
        )
        # Ascending, so the last write per document is its newest run.
        return {row.document_id: row.error_code for row in result}

    async def get_ingestion_run(
        self, document_id: uuid.UUID, parser_version: str
    ) -> DocumentIngestionRun | None:
        result = await self._session.execute(
            select(DocumentIngestionRun).where(
                DocumentIngestionRun.document_id == document_id,
                DocumentIngestionRun.parser_version == parser_version,
            )
        )
        return result.scalar_one_or_none()

    async def reopen_completed_ingestion_runs(self, document_id: uuid.UUID) -> int:
        """Phase 4: an explicit reprocess sets a document's completed
        ingestion runs back to 'queued', so parse_and_embed_document's
        consumer guard (skip a run that already completed) lets this
        deliberate re-run through while still skipping a duplicate delivery
        of the original upload. Returns how many runs were reopened."""
        result = await self._session.execute(
            update(DocumentIngestionRun)
            .where(
                DocumentIngestionRun.document_id == document_id,
                DocumentIngestionRun.status == "completed",
            )
            .values(status="queued")
            .returning(DocumentIngestionRun.id)
            .execution_options(synchronize_session=False)
        )
        return len(result.scalars().all())

    async def create_ingestion_run(
        self, document_id: uuid.UUID, parser_version: str
    ) -> DocumentIngestionRun:
        run = DocumentIngestionRun(
            document_id=document_id, status="queued", parser_version=parser_version
        )
        self._session.add(run)
        await self._session.flush()
        return run

    async def mark_ingestion_run_status(
        self,
        run_id: uuid.UUID,
        status: str,
        error_code: str | None = None,
    ) -> None:
        """PR 54: `error_code` is one of INGESTION_FAILURE_CODES, given with
        "failed" and with nothing else (two check constraints hold both).
        Every other status clears it, so a run that failed and then
        succeeded keeps no reason. There is no message: the exception's own
        text can quote a statement and its parameters."""
        run = await self._session.get(DocumentIngestionRun, run_id)
        if run is None:
            raise ValueError(f"DocumentIngestionRun {run_id} not found")
        run.status = status
        if status == "running" and run.started_at is None:
            run.started_at = datetime.now(UTC)
        if status in ("completed", "failed"):
            run.completed_at = datetime.now(UTC)
        run.error_code = error_code
        await self._session.flush()

    async def list_chunks_for_document(
        self, document_id: uuid.UUID, *, origin: str = CHUNK_ORIGIN_PARSED
    ) -> list[DocumentChunk]:
        """One origin's chunks, in index order. Parsed by default: the
        ingestion job's reconcile and the knowledge imports read the file's
        own text, and a synthetic chunk (a finding's note, a certification
        row) is not part of it (plan item 83)."""
        result = await self._session.execute(
            select(DocumentChunk)
            .where(DocumentChunk.document_id == document_id, DocumentChunk.origin == origin)
            .order_by(DocumentChunk.chunk_index)
        )
        return list(result.scalars().all())

    async def lock_document_for_synthetic_chunks(self, document_id: uuid.UUID) -> None:
        """Take this document's transaction-scoped advisory lock for adding
        synthetic chunks; it is released when the transaction ends (plan item
        59). Taken before next_synthetic_chunk_index and the same-text lookup,
        so a second transaction adding a synthetic chunk to this document
        waits for the first to commit, then reads the index and the chunks the
        first one wrote. An advisory lock rather than a lock on the document
        row: every chunk insert takes a KEY SHARE lock on its document for the
        foreign key, which FOR UPDATE would block, and ingestion updates the
        row. hashtext() can map two documents to one key; they then wait on
        each other briefly."""
        await self._session.execute(
            text("SELECT pg_advisory_xact_lock(:lock_class, hashtext(:document_id))"),
            {"lock_class": _SYNTHETIC_CHUNK_LOCK_CLASS, "document_id": str(document_id)},
        )

    async def get_synthetic_chunk_by_hash(
        self, document_id: uuid.UUID, content_hash: str
    ) -> DocumentChunk | None:
        """This document's synthetic chunk with this content hash, if any
        (uq_document_chunk_hash allows one per document and origin). Synthetic
        only: a parsed chunk with the same text is the parser's, and a
        re-parse may delete it."""
        result = await self._session.execute(
            select(DocumentChunk).where(
                DocumentChunk.document_id == document_id,
                DocumentChunk.origin == CHUNK_ORIGIN_SYNTHETIC,
                DocumentChunk.content_hash == content_hash,
            )
        )
        return result.scalar_one_or_none()

    async def next_synthetic_chunk_index(self, document_id: uuid.UUID) -> int:
        """The index for a new synthetic chunk on this document: one past
        the highest synthetic index, or, for the first, one past the highest
        index of any chunk, so synthetic chunks keep following the parsed
        ones as before. Never a count: a count reuses an index once the
        synthetic chunks sit after the parsed ones (plan item 83)."""
        highest = await self._session.execute(
            select(
                sa.func.coalesce(
                    sa.func.max(DocumentChunk.chunk_index).filter(
                        DocumentChunk.origin == CHUNK_ORIGIN_SYNTHETIC
                    ),
                    sa.func.max(DocumentChunk.chunk_index),
                    -1,
                )
            ).where(DocumentChunk.document_id == document_id)
        )
        return int(highest.scalar_one()) + 1

    async def get_chunk(self, chunk_id: uuid.UUID) -> DocumentChunk | None:
        return await self._session.get(DocumentChunk, chunk_id)

    async def list_adjacent_parsed_chunks(self, chunk: DocumentChunk) -> list[DocumentChunk]:
        """The parsed chunks of this chunk's document one index before and
        after it (plan item 126): the only chunks the chunker can have carried
        text into or out of it. The caller still checks the rest of
        requirement_service._overlapping_neighbours (parent and provenance)."""
        result = await self._session.execute(
            select(DocumentChunk)
            .where(
                DocumentChunk.document_id == chunk.document_id,
                DocumentChunk.origin == CHUNK_ORIGIN_PARSED,
                DocumentChunk.chunk_index.in_([chunk.chunk_index - 1, chunk.chunk_index + 1]),
            )
            .order_by(DocumentChunk.chunk_index)
        )
        return list(result.scalars().all())

    async def list_chunks_for_tender(
        self, tender_id: uuid.UUID, document_ids: list[uuid.UUID] | None = None
    ) -> list[DocumentChunk]:
        # PR 51: `document_ids` limits the list to those documents: a
        # requirement extraction's retry reads exactly the documents its
        # first attempt read, so it builds the same batches and the same
        # prompts (and its progress count stays true). The order is the
        # same either way.
        # Ordered by (document, chunk_index) so batch.py's provenance-respecting
        # batcher sees each document's chunks contiguously and in original
        # reading order - it groups consecutive same-provenance chunks, which
        # only means something if the input is already in that order.
        # Parsed chunks only: its readers (requirement extraction, the eval
        # runners in scripts/) read the bid's documents, and a pricing finding's note
        # is not tender text (plan item 83).
        # Only documents that can hold the tender's requirements (PR 47b,
        # decision 0143): a pricing workbook is the bidder's own price sheet,
        # so its cells never reach the extractor. Filtered here, in the one
        # query extraction reads, so a retry, a resume or a later re-run
        # cannot forget it. The workbook keeps its chunks.
        # PR 57: a positive list. A document is read because its kind is on
        # REQUIREMENT_SOURCES, so a kind added later, or text the code does
        # not know, is skipped (and counted by readiness), never read by
        # accident. "Not in the skipped kinds" read every unknown kind.
        query = (
            select(DocumentChunk)
            .join(Document, DocumentChunk.document_id == Document.id)
            .where(
                Document.tender_id == tender_id,
                Document.doc_type.in_(REQUIREMENT_SOURCES),
                DocumentChunk.origin == CHUNK_ORIGIN_PARSED,
            )
            .order_by(DocumentChunk.document_id, DocumentChunk.chunk_index)
        )
        if document_ids is not None:
            query = query.where(Document.id.in_(document_ids))
        result = await self._session.execute(query)
        return list(result.scalars().all())

    async def parse_counts_for_tenders(
        self, tender_ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, dict[str, int]]:
        """PR 51, the Home read: each bid's documents by parse status, in one
        statement. Every document on the bid counts, whatever its kind: a
        run does not start until every one of them is parsed. A bid
        with no documents has no entry."""
        if not tender_ids:
            return {}
        result = await self._session.execute(
            select(Document.tender_id, Document.parse_status, func.count())
            .where(Document.tender_id.in_(tender_ids))
            .group_by(Document.tender_id, Document.parse_status)
        )
        counts: dict[uuid.UUID, dict[str, int]] = {}
        for tender_id, parse_status, count in result.all():
            if tender_id is not None:  # always: the query asked for these ids
                counts.setdefault(tender_id, {})[parse_status] = count
        return counts

    async def mark_chunks_extracted(self, chunk_ids: list[uuid.UUID], task_id: uuid.UUID) -> None:
        """Plan item 104: records that this requirement extraction task read
        these chunks. The caller passes exactly the chunks it listed, never
        "every chunk of the bid": a chunk a parse committed during the
        extraction was not read, and must stay unmarked. A chunk the
        reconcile deleted since is simply not updated."""
        if not chunk_ids:
            return
        await self._session.execute(
            update(DocumentChunk)
            .where(DocumentChunk.id.in_(chunk_ids))
            .values(extracted_by_task_id=task_id)
            .execution_options(synchronize_session=False)
        )

    async def extraction_coverage_for_tender(
        self, tender_id: uuid.UUID
    ) -> dict[uuid.UUID, tuple[int, int]]:
        """Plan item 104: for each of the tender's documents, (parsed chunks,
        parsed chunks no completed extraction has read). Every tender
        document extraction reads has an entry, (0, 0) when it has no parsed
        chunks; a document of a kind extraction never reads (any kind not on
        REQUIREMENT_SOURCES, PR 57) has none, the same filter as
        list_chunks_for_tender. Synthetic chunks are not counted: they are
        not the file's text, and extraction never reads them. One query for
        the whole bid."""
        unread = sa.func.count(DocumentChunk.id).filter(
            DocumentChunk.extracted_by_task_id.is_(None)
        )
        result = await self._session.execute(
            select(Document.id, sa.func.count(DocumentChunk.id), unread)
            .outerjoin(
                DocumentChunk,
                sa.and_(
                    DocumentChunk.document_id == Document.id,
                    DocumentChunk.origin == CHUNK_ORIGIN_PARSED,
                ),
            )
            .where(
                Document.tender_id == tender_id,
                Document.doc_type.in_(REQUIREMENT_SOURCES),
            )
            .group_by(Document.id)
        )
        return {row[0]: (int(row[1]), int(row[2])) for row in result.all()}

    async def search_chunks_lexical_for_org(
        self, organization_id: uuid.UUID, query_text: str, limit: int
    ) -> list[tuple[DocumentChunk, float]]:
        """Postgres full-text search over document_chunks.normalized_text,
        scoped to Document.organization_id (never Document.tender_id) - this
        is what keeps B6 retrieval from crossing organization boundaries,
        an explicit "do not proceed if" item. Uses the same
        to_tsvector('english', normalized_text) expression as
        idx_document_chunks_fts (003_documents.py) so Postgres can actually
        use that index rather than a sequential scan.

        Terms are OR-ed, not AND-ed: plainto_tsquery parses, stems and drops
        stop words, then its "&" operators are swapped for "|", so a chunk
        sharing any term with the query matches. A requirement sentence has
        10-14 terms, and AND made almost no knowledge chunk match at all.
        ts_rank still scores chunks that share more terms higher. The GIN
        index supports "|" as well as "&".

        Both origins on purpose (plan item 83): an imported certification
        is found through its synthetic chunk, the only text it has. A
        pricing finding's synthetic chunk sits on a tender document, which
        the organization filter already excludes.
        """
        tsvector = sa.func.to_tsvector("english", DocumentChunk.normalized_text)
        tsquery = sa.cast(
            sa.func.replace(
                sa.cast(sa.func.plainto_tsquery("english", query_text), sa.Text), " & ", " | "
            ),
            TSQUERY,
        )
        rank = sa.func.ts_rank(tsvector, tsquery)
        result = await self._session.execute(
            select(DocumentChunk, rank)
            .join(Document, DocumentChunk.document_id == Document.id)
            .where(Document.organization_id == organization_id, tsvector.op("@@")(tsquery))
            .order_by(rank.desc())
            .limit(limit)
        )
        return [(row[0], row[1]) for row in result.all()]

    async def search_chunks_vector_for_org(
        self, organization_id: uuid.UUID, query_embedding: list[float], limit: int
    ) -> list[tuple[DocumentChunk, float]]:
        """pgvector cosine-distance search over document_chunks.embedding,
        same organization-boundary scoping as the lexical search above.
        Uses idx_document_chunks_embedding_hnsw (003_documents.py). Returns
        cosine distance (0 = identical, 2 = opposite) - the caller inverts
        it to a similarity score for fusion, not this method's concern.

        The HNSW index is shared by every organization, and pgvector applies
        the organization filter after the index scan: with the defaults it
        scans hnsw.ef_search (40) nearest chunks of any organization, so a
        small organization in a large table got few or none of its own
        (Phase 4 plan item 41, decision 0064). An iterative scan keeps going
        until LIMIT rows pass the filter, up to hnsw.max_scan_tuples
        (20,000 by default). relaxed_order may return rows slightly out of
        distance order; the caller fuses ranks (RRF) and reranks anyway.
        SET LOCAL ends with the transaction, so it cannot leak to a later
        query on a pooled connection.

        Both origins on purpose, as in the lexical search above.
        """
        await self._session.execute(sa.text("SET LOCAL hnsw.iterative_scan = relaxed_order"))
        distance = DocumentChunk.embedding.cosine_distance(query_embedding)
        result = await self._session.execute(
            select(DocumentChunk, distance)
            .join(Document, DocumentChunk.document_id == Document.id)
            .where(Document.organization_id == organization_id, DocumentChunk.embedding.isnot(None))
            .order_by(distance)
            .limit(limit)
        )
        rows = [(row[0], row[1]) for row in result.all()]
        if len(rows) < limit:
            # Expected when the organization has fewer chunks than the
            # LIMIT; otherwise the scan cap was reached. Logged either way
            # so a shortfall is visible; never the query or its text.
            logger.info(
                "vector search for organization %s returned %d of %d rows",
                organization_id,
                len(rows),
                limit,
            )
        return rows

    async def all_parsed_for_tender(self, tender_id: uuid.UUID) -> bool:
        # all() on an empty list is True - guarded explicitly so a tender with
        # zero uploaded documents doesn't silently pass this check and start a
        # workflow run that extracts nothing and pauses at requirement_gate
        # with an empty, confusing "review" screen.
        documents = await self.list_for_tender(tender_id)
        return len(documents) > 0 and all(doc.parse_status == "parsed" for doc in documents)

    async def create_chunk(
        self,
        document_id: uuid.UUID,
        chunk_index: int,
        chunk_text: str,
        normalized_text: str,
        content_hash: str,
        page_num: int | None = None,
        sheet_name: str | None = None,
        cell_range: str | None = None,
        heading_path: list | None = None,
        token_count: int | None = None,
        embedding: list[float] | None = None,
        origin: str = CHUNK_ORIGIN_PARSED,
    ) -> DocumentChunk:
        chunk = DocumentChunk(
            document_id=document_id,
            chunk_index=chunk_index,
            origin=origin,
            chunk_text=chunk_text,
            normalized_text=normalized_text,
            content_hash=content_hash,
            page_num=page_num,
            sheet_name=sheet_name,
            cell_range=cell_range,
            heading_path=heading_path,
            token_count=token_count,
            embedding=embedding,
        )
        self._session.add(chunk)
        await self._session.flush()
        return chunk

    async def update_chunk(
        self,
        chunk_id: uuid.UUID,
        chunk_index: int,
        chunk_text: str,
        normalized_text: str,
        page_num: int | None,
        sheet_name: str | None,
        cell_range: str | None,
        heading_path: list | None,
        token_count: int | None,
        embedding: list[float] | None,
    ) -> DocumentChunk:
        """Major finding #9's real fix - update an EXISTING chunk row in
        place (same id) rather than delete-then-reinsert, for a chunk
        whose content_hash still matches a fresh re-parse. Preserving the
        row's own id is what actually protects every FK pointing at it
        (Requirement.source_chunk_id has no ondelete at all, NOT NULL -
        a delete Postgres would outright block; KnowledgeItem/EvidenceLink
        use SET NULL, silently losing the citation) - a plain re-chunk of
        unchanged content no longer disturbs either. Every field except
        document_id/content_hash is still refreshed, not just chunk_index -
        the same underlying content_hash doesn't guarantee page_num/
        heading_path/embedding are unchanged too (pagination can shift for
        reasons unrelated to this one chunk's own text).
        """
        chunk = await self._session.get(DocumentChunk, chunk_id)
        if chunk is None:
            raise ValueError(f"DocumentChunk {chunk_id} not found")
        chunk.chunk_index = chunk_index
        chunk.chunk_text = chunk_text
        chunk.normalized_text = normalized_text
        chunk.page_num = page_num
        chunk.sheet_name = sheet_name
        chunk.cell_range = cell_range
        chunk.heading_path = heading_path
        chunk.token_count = token_count
        chunk.embedding = embedding
        await self._session.flush()
        return chunk

    async def delete_chunks(self, chunk_ids: list[uuid.UUID]) -> None:
        """Deletes specific chunks by id - major finding #9's fix uses this
        for only the chunks whose content is genuinely GONE from a fresh
        re-parse, not every chunk the document ever had (delete_chunks_
        for_document above is now dead - its one caller, _persist_chunks,
        is rewritten to use update_chunk/create_chunk/this method instead;
        removed rather than left as unused)."""
        if not chunk_ids:
            return
        for chunk_id in chunk_ids:
            chunk = await self._session.get(DocumentChunk, chunk_id)
            if chunk is not None:
                await self._session.delete(chunk)
        await self._session.flush()
