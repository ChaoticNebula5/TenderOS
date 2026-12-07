import uuid
from datetime import datetime

from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    TIMESTAMP,
    BigInteger,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from tenderos_backend.core.document_kinds import DOC_TYPE_PRICING_WORKBOOK
from tenderos_backend.db.models.base import Base, CreatedAtMixin, UUIDPrimaryKeyMixin

# PR 57 (migration 059): how a pricing workbook's figures are to be read. A
# person sets it; nothing reads it from the file. In migration 059's order.
AMOUNT_UNITS: tuple[str, ...] = ("rupees", "lakhs", "crores")


def _in(values: tuple[str, ...]) -> str:
    return ", ".join(f"'{value}'" for value in values)


class Document(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    __tablename__ = "documents"
    __table_args__ = (
        CheckConstraint("side IN ('client', 'company')", name="ck_document_side"),
        # PR 57 (migration 059). A setter needs a time, one way only:
        # deleting the user nulls the setter and leaves the time.
        CheckConstraint(
            "kind_set_by IS NULL OR kind_set_at IS NOT NULL", name="ck_document_kind_set"
        ),
        CheckConstraint(
            f"amount_unit IS NULL OR amount_unit IN ({_in(AMOUNT_UNITS)})",
            name="ck_document_amount_unit",
        ),
        # Only a pricing workbook has a unit, so a change of kind away from
        # one clears the unit in the same statement or is refused here.
        CheckConstraint(
            f"amount_unit IS NULL OR doc_type = '{DOC_TYPE_PRICING_WORKBOOK}'",
            name="ck_document_amount_unit_kind",
        ),
        CheckConstraint(
            "(amount_unit IS NULL) = (amount_unit_set_at IS NULL) "
            "AND (amount_unit_set_by IS NULL OR amount_unit_set_at IS NOT NULL)",
            name="ck_document_amount_unit_set",
        ),
        CheckConstraint(
            "parse_status IN ('uploaded','queued','parsing','parsed','failed')",
            name="ck_document_parse_status",
        ),
        CheckConstraint(
            "(tender_id IS NOT NULL AND organization_id IS NULL) "
            "OR (tender_id IS NULL AND organization_id IS NOT NULL)",
            name="ck_document_scope",
        ),
        CheckConstraint("sheet_count IS NULL OR sheet_count >= 0", name="ck_document_sheet_count"),
        # Partial unique indexes, not UniqueConstraint - Postgres unique
        # constraints can't carry a WHERE clause, and these only apply to
        # one side of ck_document_scope's own XOR at a time (a tender-scoped
        # row has organization_id NULL, and vice versa - a plain UNIQUE
        # (tender_id, sha256) would let every org-scoped row's NULL
        # tender_id collide with every other one, since Postgres treats
        # NULL as distinct in a unique index only for non-partial ones in a
        # way that's easy to get backwards). Migration 003_documents.py
        # created these directly via op.create_index - this mirrors that
        # real schema so Base.metadata.create_all() (every pytest test
        # database) actually has them too. Found missing here, not assumed
        # present, while writing a regression test for the concurrent-
        # upload race (document_service.py) that depends on this exact
        # constraint firing - the test silently couldn't reproduce the race
        # at all under create_all()'s own (until now, incomplete) schema.
        # PR 57b (migration 060): current documents only, so the bytes of an
        # earlier version can come back as a newer one (D9). The same name.
        Index(
            "uq_tender_document_hash",
            "tender_id",
            "sha256",
            unique=True,
            postgresql_where="tender_id IS NOT NULL AND superseded_at IS NULL",
        ),
        Index(
            "uq_org_document_hash",
            "organization_id",
            "sha256",
            unique=True,
            postgresql_where="organization_id IS NOT NULL",
        ),
        # PR 57b (migration 060): a bid document's versions. Only a bid
        # document is superseded; a bid document has a version above 1
        # exactly when it has a predecessor; and one predecessor has one
        # successor, so two replacements of one document cannot both win.
        # The library's resume chain is its own and is not held to these: its
        # replacement writes version 2 with no predecessor when an employee
        # had no resume before.
        CheckConstraint(
            "superseded_at IS NULL OR tender_id IS NOT NULL",
            name="ck_document_superseded_on_bid",
        ),
        CheckConstraint(
            "tender_id IS NULL OR ((version > 1) = (supersedes_document_id IS NOT NULL))",
            name="ck_document_version_chain",
        ),
        Index(
            "uq_document_successor",
            "supersedes_document_id",
            unique=True,
            postgresql_where=text("supersedes_document_id IS NOT NULL AND tender_id IS NOT NULL"),
        ),
    )

    tender_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenders.id", ondelete="CASCADE"), nullable=True
    )
    organization_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=True
    )
    side: Mapped[str] = mapped_column(nullable=False)
    doc_type: Mapped[str] = mapped_column(nullable=False)
    filename: Mapped[str] = mapped_column(nullable=False)
    storage_key: Mapped[str] = mapped_column(nullable=False)
    sha256: Mapped[str] = mapped_column(nullable=False)
    mime_type: Mapped[str | None] = mapped_column(nullable=True)
    file_size_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    page_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    parse_status: Mapped[str] = mapped_column(
        nullable=False, default="uploaded", server_default="uploaded"
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    supersedes_document_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("documents.id"), nullable=True
    )
    # PR 54 (migration 057, decision 0150): the person who uploaded the
    # file. Written once, when the row is created; a duplicate upload
    # returns the existing row and keeps its first uploader, and processing
    # the document again does not change it. Null when that user's row was
    # deleted, or for a row whose upload was never audited.
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL", name="fk_documents_uploaded_by"),
        nullable=True,
    )
    # PR 54: a workbook's sheets as the file lists them, written by the
    # parse job (parse_xlsx). Not derived from chunks: a sheet with no text
    # has no chunk. Null for other file types, and for a workbook parsed
    # before PR 54 until it is processed again.
    sheet_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # PR 57 (migration 059): the person who last set the kind, and when.
    # Both null means the kind is the guess made from the file name at
    # upload (ingestion/classify.py). The setter is null with a time when
    # that user's row was deleted.
    kind_set_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL", name="fk_documents_kind_set_by"),
        nullable=True,
    )
    kind_set_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    # PR 57: a pricing workbook's unit (AMOUNT_UNITS), who set it and when.
    # Null until a person sets it, and on every other kind of document.
    amount_unit: Mapped[str | None] = mapped_column(nullable=True)
    amount_unit_set_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL", name="fk_documents_amount_unit_set_by"),
        nullable=True,
    )
    amount_unit_set_at: Mapped[datetime | None] = mapped_column(
        TIMESTAMP(timezone=True), nullable=True
    )
    # PR 57b (migration 060): when a newer version of this bid document was
    # uploaded in its place. Every bid-wide reader takes current documents
    # only (superseded_at IS NULL). The row, its chunks and its file stay:
    # they are what the bid's requirements were read from.
    superseded_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True), nullable=True)


# PR 54 (migration 057): why a parse failed, as a closed set. The sentence a
# person reads for each is in domain/ingestion_failures.py; only the code is
# stored, and only on a failed run (both held by check constraints below).
# Sorted, as in migration 057.
# PR 57b (migration 060) adds BEING_READ: a re-parse that found its document
# on a running requirement extraction's list and wrote nothing.
INGESTION_FAILURE_CODES: tuple[str, ...] = (
    "BEING_READ",
    "FILE_PROTECTED",
    "FILE_UNREADABLE",
    "INTERNAL_ERROR",
    "STORAGE_UNAVAILABLE",
    "TEXT_RECOGNITION_FAILED",
    "UNSUPPORTED_TYPE",
)


class DocumentIngestionRun(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "document_ingestion_runs"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued','running','completed','failed')",
            name="ck_document_ingestion_run_status",
        ),
        CheckConstraint(
            "error_code IS NULL OR error_code IN ("
            + ", ".join(f"'{code}'" for code in INGESTION_FAILURE_CODES)
            + ")",
            name="ck_document_ingestion_run_error_code",
        ),
        CheckConstraint(
            "(status = 'failed') = (error_code IS NOT NULL)",
            name="ck_document_ingestion_run_code_when_failed",
        ),
        UniqueConstraint("document_id", "parser_version", name="uq_document_ingestion_run"),
    )

    document_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), nullable=False
    )
    status: Mapped[str] = mapped_column(nullable=False)
    parser_version: Mapped[str] = mapped_column(nullable=False)
    started_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    # One of INGESTION_FAILURE_CODES, on a failed run only. There is no
    # message column since migration 057: the exception's own text can quote
    # the statement and its parameters, so it stays in the worker's log.
    error_code: Mapped[str | None] = mapped_column(nullable=True)


# Who made a chunk (plan item 83, migration 031). The ingestion job's parser
# makes "parsed" chunks from the file's own text, and owns them: a re-parse
# reconciles them against the new parse and retires the ones it no longer
# produces (PR 57b; before, it deleted them). Other code adds "synthetic"
# chunks to an already-uploaded document
# (document_service.create_synthetic_chunk: a resolved pricing finding's
# note, an imported certification row), whose text was never in the file,
# so a re-parse must leave them alone.
CHUNK_ORIGIN_PARSED = "parsed"
CHUNK_ORIGIN_SYNTHETIC = "synthetic"


class DocumentChunk(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    __tablename__ = "document_chunks"
    __table_args__ = (
        # Each origin numbers and dedupes its own chunks, so a re-parse that
        # yields more chunks than before cannot collide with a synthetic
        # chunk's index, nor a parsed chunk with a synthetic one's text.
        UniqueConstraint("document_id", "origin", "chunk_index", name="uq_document_chunk_index"),
        UniqueConstraint("document_id", "origin", "content_hash", name="uq_document_chunk_hash"),
        CheckConstraint("origin IN ('parsed', 'synthetic')", name="ck_document_chunk_origin"),
        # 003_documents.py. The full-text index is on the same expression
        # search_chunks_lexical_for_org queries, so the planner can use it.
        Index("idx_document_chunks_document", "document_id", "chunk_index"),
        Index(
            "idx_document_chunks_fts",
            text("to_tsvector('english', normalized_text)"),
            postgresql_using="gin",
        ),
        Index(
            "idx_document_chunks_embedding_hnsw",
            "embedding",
            postgresql_using="hnsw",
            postgresql_ops={"embedding": "vector_cosine_ops"},
        ),
        # Plan item 104 (migration 033): readiness asks which parsed chunks
        # no extraction has read. Only those rows are in this index. PR 57b
        # (migration 060): a retired chunk is not text to read.
        Index(
            "idx_document_chunks_unextracted",
            "document_id",
            postgresql_where=text(
                "extracted_by_task_id IS NULL AND origin = 'parsed' AND retired_at IS NULL"
            ),
        ),
        # PR 57b (migration 060): only the parser's own chunks are retired,
        # and a retired chunk has no vector, so no search can find it. No
        # check holds chunk_index at 0 or above: the reconcile parks every
        # parsed row at -(index + 1) in one statement before numbering them
        # again, and a check is tested row by row.
        CheckConstraint(
            "retired_at IS NULL OR origin = 'parsed'", name="ck_document_chunk_retired_parsed"
        ),
        CheckConstraint(
            "retired_at IS NULL OR embedding IS NULL", name="ck_document_chunk_retired_no_vector"
        ),
    )

    document_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), nullable=False
    )
    parent_chunk_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("document_chunks.id", ondelete="SET NULL"),
        nullable=True,
    )
    chunk_index: Mapped[int] = mapped_column(Integer, nullable=False)
    origin: Mapped[str] = mapped_column(
        nullable=False, default=CHUNK_ORIGIN_PARSED, server_default=CHUNK_ORIGIN_PARSED
    )
    page_num: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sheet_name: Mapped[str | None] = mapped_column(nullable=True)
    cell_range: Mapped[str | None] = mapped_column(nullable=True)
    heading_path: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    chunk_text: Mapped[str] = mapped_column(nullable=False)
    normalized_text: Mapped[str] = mapped_column(nullable=False)
    content_hash: Mapped[str] = mapped_column(nullable=False)
    token_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    bbox_json: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    embedding: Mapped[list[float] | None] = mapped_column(Vector(384), nullable=True)
    # Plan item 104 (migration 033): the requirement extraction task that
    # read this chunk, set when that task completes. NULL means no completed
    # extraction has read it: a document added after the last extraction, or
    # text a re-parse changed (the reconcile inserts a new row for new text
    # and keeps the row, and this mark, for unchanged text). Readiness blocks
    # on parsed chunks left NULL. SET NULL is never reached on its own:
    # nothing deletes workflow_tasks except the cascade from a deleted run,
    # which only a deleted tender causes, and that deletes these chunks too.
    extracted_by_task_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("workflow_tasks.id", ondelete="SET NULL"), nullable=True
    )
    # PR 57b (migration 060): when a re-parse stopped producing this parsed
    # chunk. It is never deleted, so every citation, evidence link, role
    # and submission item that names it still does. A later parse that
    # produces the same text brings the same row back (retired_at cleared).
    retired_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True), nullable=True)
