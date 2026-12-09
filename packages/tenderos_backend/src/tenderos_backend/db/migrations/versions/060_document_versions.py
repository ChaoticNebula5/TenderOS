"""A bid document's versions, a chunk's retirement, and pointers that refuse

PR 57b, the second half of item 66's B8: a bid document can be replaced by
a newer version and removed, and a re-parse keeps every chunk it no longer
produces instead of deleting it.

documents:
- superseded_at timestamptz NULL: set on the earlier version when a bid
  document is replaced. Every bid-wide reader filters on
  `superseded_at IS NULL`. Only a bid document is superseded
  (ck_document_superseded_on_bid): the library's resume chain is its own.
- ck_document_version_chain: a bid document has a version above 1 exactly
  when it has a predecessor. Scoped to bid documents, because the library's
  resume replacement writes version 2 with no predecessor when an employee
  had no resume before (development, 7 Dec: 1,372 bid rows, all version 1
  with no predecessor, 0 break it).
- uq_document_successor: one successor per bid document, so two
  replacements of one document cannot both win.
- uq_tender_document_hash is rebuilt under its name with
  `AND superseded_at IS NULL`: the content-hash rule covers current
  documents only, so the bytes of an earlier version can come back as a
  newer one.

document_chunks:
- retired_at timestamptz NULL: set by the reconcile on a parsed chunk the
  new parse no longer produces. A retired chunk is never deleted, so every
  pointer at it still names it. Only a parsed chunk is retired
  (ck_document_chunk_retired_parsed), and a retired chunk has no vector
  (ck_document_chunk_retired_no_vector), so neither search can find it.
- idx_document_chunks_unextracted is rebuilt with `AND retired_at IS NULL`.
- No check holds chunk_index at 0 or above: the reconcile parks every
  parsed row at -(index + 1) in one statement before it numbers them again,
  and a check is tested row by row, so it would refuse that statement.

requirements:
- ck_requirement_source_mark_reason widens to replaced, not_a_source and
  text_gone, now that a source can be read as superseded or retired
  (development: the 341 rows marked not_a_source pass).

document_ingestion_runs:
- ck_document_ingestion_run_error_code gains BEING_READ: a re-parse that
  finds its document on a running requirement extraction's list writes no
  chunk and ends its run with this code. The document's parse status stays
  "parsed", so readiness and the documents read do not show the file as
  failed: only the run records that this processing did not happen.

Foreign keys (development counts of the rows each validates):
- requirement_citations_chunk_id_fkey (2,717 rows), from CASCADE;
- evidence_links_source_chunk_id_fkey (2,132 rows, 2,108 with a chunk),
  from SET NULL;
- pricing_findings_pricing_document_id_fkey (1,991 rows, 1,659 with a
  sheet), from SET NULL;
  each to NO ACTION under the same name. A delete of what they point at is
  refused while they point. NO ACTION, not RESTRICT: NO ACTION is checked at
  the end of the statement, after every cascade it started, so a delete of
  a whole bid or organisation still succeeds. requirements.source_chunk_id
  has been NO ACTION all along.
- idx_evidence_links_source_chunk and idx_pricing_findings_pricing_document,
  partial on the rows that point: under NO ACTION every deleted chunk or
  sheet looks its pointers up here, as removing a document does.

No data: nothing is superseded or retired before this.

Downgrade refuses, with counts only, while any document is superseded, any
chunk retired, any requirement marked replaced or text_gone, or any
ingestion run failed with BEING_READ: the schema before this cannot hold
any of them. So it gives up nothing it drops. Otherwise it restores all of
the above as it was.

Revision ID: 060_document_versions
Revises: 059_document_kinds
Create Date: 2026-12-07 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "060_document_versions"
down_revision: str | None = "059_document_kinds"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The same lists as the application's (db/models/requirement.py and
# db/models/document.py); tests/unit/test_document_kind_lists.py and
# tests/unit/test_ingestion_failures.py compare them, since a migration must
# not import application code.
_REPLACED = "replaced"
_NOT_A_SOURCE = "not_a_source"
_TEXT_GONE = "text_gone"
_SOURCE_MARK_REASONS = (_REPLACED, _NOT_A_SOURCE, _TEXT_GONE)
_SOURCE_MARK_REASONS_BEFORE = (_NOT_A_SOURCE,)
_BEING_READ = "BEING_READ"
# Sorted, as in migration 057.
_FAILURE_CODES = (
    _BEING_READ,
    "FILE_PROTECTED",
    "FILE_UNREADABLE",
    "INTERNAL_ERROR",
    "STORAGE_UNAVAILABLE",
    "TEXT_RECOGNITION_FAILED",
    "UNSUPPORTED_TYPE",
)
_FAILURE_CODES_BEFORE = tuple(code for code in _FAILURE_CODES if code != _BEING_READ)

# (constraint, table, column, referred table, ON DELETE before this)
_REFUSING_KEYS = (
    (
        "requirement_citations_chunk_id_fkey",
        "requirement_citations",
        "chunk_id",
        "document_chunks",
        "CASCADE",
    ),
    (
        "evidence_links_source_chunk_id_fkey",
        "evidence_links",
        "source_chunk_id",
        "document_chunks",
        "SET NULL",
    ),
    (
        "pricing_findings_pricing_document_id_fkey",
        "pricing_findings",
        "pricing_document_id",
        "pricing_documents",
        "SET NULL",
    ),
)


def _in(values: tuple[str, ...]) -> str:
    return ", ".join(f"'{value}'" for value in values)


def upgrade() -> None:
    # documents
    op.add_column(
        "documents", sa.Column("superseded_at", sa.TIMESTAMP(timezone=True), nullable=True)
    )
    op.create_check_constraint(
        "ck_document_superseded_on_bid",
        "documents",
        "superseded_at IS NULL OR tender_id IS NOT NULL",
    )
    op.create_check_constraint(
        "ck_document_version_chain",
        "documents",
        "tender_id IS NULL OR ((version > 1) = (supersedes_document_id IS NOT NULL))",
    )
    op.create_index(
        "uq_document_successor",
        "documents",
        ["supersedes_document_id"],
        unique=True,
        postgresql_where=sa.text("supersedes_document_id IS NOT NULL AND tender_id IS NOT NULL"),
    )
    op.drop_index("uq_tender_document_hash", table_name="documents")
    op.create_index(
        "uq_tender_document_hash",
        "documents",
        ["tender_id", "sha256"],
        unique=True,
        postgresql_where=sa.text("tender_id IS NOT NULL AND superseded_at IS NULL"),
    )

    # document_chunks
    op.add_column(
        "document_chunks", sa.Column("retired_at", sa.TIMESTAMP(timezone=True), nullable=True)
    )
    op.create_check_constraint(
        "ck_document_chunk_retired_parsed",
        "document_chunks",
        "retired_at IS NULL OR origin = 'parsed'",
    )
    op.create_check_constraint(
        "ck_document_chunk_retired_no_vector",
        "document_chunks",
        "retired_at IS NULL OR embedding IS NULL",
    )
    op.drop_index("idx_document_chunks_unextracted", table_name="document_chunks")
    op.create_index(
        "idx_document_chunks_unextracted",
        "document_chunks",
        ["document_id"],
        postgresql_where=sa.text(
            "extracted_by_task_id IS NULL AND origin = 'parsed' AND retired_at IS NULL"
        ),
    )

    # requirements
    op.drop_constraint("ck_requirement_source_mark_reason", "requirements", type_="check")
    op.create_check_constraint(
        "ck_requirement_source_mark_reason",
        "requirements",
        f"source_mark_reason IS NULL OR source_mark_reason IN ({_in(_SOURCE_MARK_REASONS)})",
    )

    # document_ingestion_runs
    op.drop_constraint(
        "ck_document_ingestion_run_error_code", "document_ingestion_runs", type_="check"
    )
    op.create_check_constraint(
        "ck_document_ingestion_run_error_code",
        "document_ingestion_runs",
        f"error_code IS NULL OR error_code IN ({_in(_FAILURE_CODES)})",
    )

    # The three pointers that refuse a delete, and their lookups.
    for name, table, column, referred, _before in _REFUSING_KEYS:
        op.drop_constraint(name, table, type_="foreignkey")
        op.create_foreign_key(name, table, referred, [column], ["id"])
    op.create_index(
        "idx_evidence_links_source_chunk",
        "evidence_links",
        ["source_chunk_id"],
        postgresql_where=sa.text("source_chunk_id IS NOT NULL"),
    )
    op.create_index(
        "idx_pricing_findings_pricing_document",
        "pricing_findings",
        ["pricing_document_id"],
        postgresql_where=sa.text("pricing_document_id IS NOT NULL"),
    )


def downgrade() -> None:
    # Counts only in the message: no id, no file name.
    bind = op.get_bind()
    counts = {
        "superseded document(s)": "SELECT count(*) FROM documents WHERE superseded_at IS NOT NULL",
        "retired chunk(s)": "SELECT count(*) FROM document_chunks WHERE retired_at IS NOT NULL",
        f"requirement(s) marked {_REPLACED} or {_TEXT_GONE}": (
            "SELECT count(*) FROM requirements "
            f"WHERE source_mark_reason IN ({_in((_REPLACED, _TEXT_GONE))})"
        ),
        f"ingestion run(s) failed with {_BEING_READ}": (
            f"SELECT count(*) FROM document_ingestion_runs WHERE error_code = '{_BEING_READ}'"
        ),
    }
    held = {
        what: count
        for what, sql in counts.items()
        if (count := bind.execute(sa.text(sql)).scalar_one())
    }
    if held:
        raise RuntimeError(
            "refusing to downgrade 060_document_versions: "
            + ", ".join(f"{count} {what}" for what, count in held.items())
            + ". The schema before 060 cannot hold them."
        )

    op.drop_index("idx_pricing_findings_pricing_document", table_name="pricing_findings")
    op.drop_index("idx_evidence_links_source_chunk", table_name="evidence_links")
    for name, table, column, referred, before in reversed(_REFUSING_KEYS):
        op.drop_constraint(name, table, type_="foreignkey")
        op.create_foreign_key(name, table, referred, [column], ["id"], ondelete=before)

    op.drop_constraint(
        "ck_document_ingestion_run_error_code", "document_ingestion_runs", type_="check"
    )
    op.create_check_constraint(
        "ck_document_ingestion_run_error_code",
        "document_ingestion_runs",
        f"error_code IS NULL OR error_code IN ({_in(_FAILURE_CODES_BEFORE)})",
    )

    op.drop_constraint("ck_requirement_source_mark_reason", "requirements", type_="check")
    op.create_check_constraint(
        "ck_requirement_source_mark_reason",
        "requirements",
        f"source_mark_reason IS NULL OR source_mark_reason IN ({_in(_SOURCE_MARK_REASONS_BEFORE)})",
    )

    op.drop_index("idx_document_chunks_unextracted", table_name="document_chunks")
    op.create_index(
        "idx_document_chunks_unextracted",
        "document_chunks",
        ["document_id"],
        postgresql_where=sa.text("extracted_by_task_id IS NULL AND origin = 'parsed'"),
    )
    op.drop_constraint("ck_document_chunk_retired_no_vector", "document_chunks", type_="check")
    op.drop_constraint("ck_document_chunk_retired_parsed", "document_chunks", type_="check")
    op.drop_column("document_chunks", "retired_at")

    op.drop_index("uq_tender_document_hash", table_name="documents")
    op.create_index(
        "uq_tender_document_hash",
        "documents",
        ["tender_id", "sha256"],
        unique=True,
        postgresql_where=sa.text("tender_id IS NOT NULL"),
    )
    op.drop_index("uq_document_successor", table_name="documents")
    op.drop_constraint("ck_document_version_chain", "documents", type_="check")
    op.drop_constraint("ck_document_superseded_on_bid", "documents", type_="check")
    op.drop_column("documents", "superseded_at")
