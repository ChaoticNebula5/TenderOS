"""Who uploaded a document, its sheet count, why a parse failed, and pricing rows

PR 54, item 66's B5b (decision 0150).

documents:
- uploaded_by uuid NULL, FK users.id ON DELETE SET NULL. Written by the two
  places that create a document row (document_service.create_document and
  the resume replacement in knowledge_service). A duplicate upload returns
  the existing row and keeps its first uploader.
- Data, measured on 2026-12-05 (2,369 development documents, read-only):
  each document takes the person of its EARLIEST upload_client_docs or
  upload_knowledge_docs audit row, when that user still exists. Earliest,
  because processing a document again writes the same action later. 2,346
  get an uploader; 23 do not (the user row is gone, as SET NULL would have
  left it).
- sheet_count integer NULL: a workbook's sheets as the file lists them,
  written by the parse job. No data: counting chunks would give a lower
  bound (a sheet with no text has no chunk), so an existing workbook stays
  uncounted until it is processed again.

document_ingestion_runs:
- error_code becomes one of six fixed codes (domain/ingestion_failures.py),
  held only by a failed run. Before this it was the exception's class name.
  Data: a run that is not failed keeps no code (0 such rows measured); a
  failed run's class name is mapped (8 IntegrityError to INTERNAL_ERROR,
  1 BadZipFile to FILE_UNREADABLE, 1 ValueError for an unsupported
  extension to UNSUPPORTED_TYPE); a failed run with none gets
  INTERNAL_ERROR.
- error_message is dropped. It held str(exc): for the eight IntegrityError
  rows, up to 1,043 characters of SQL and its parameters. The cause of
  those eight was read and recorded first (an old bug, fixed 2026-09-04).
  The reason a person reads is a fixed sentence looked up from the code.

pricing_documents:
- rows_checked integer NULL: the line rows the last validation's checks
  ran over. No data: null until the sheet is validated again.

pricing_line_items:
- row_number integer NULL, filled from cell_ref (letters then digits; all
  10,248 development cells match), and role text NULL (the cell's column:
  unit_cost, quantity, line_total, currency, or the sheet's grand_total).
  No data for role: the header row that tells the columns apart is not
  stored. commercial_service fills both on the next validation.
- idx_pricing_line_items_document_row for the paged rows read.

Downgrade drops all of it and adds error_message back, empty. It cannot
restore the old messages or class names: the fixed codes stay.

Revision ID: 057_document_files
Revises: 056_section_last_edit
Create Date: 2026-12-05 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "057_document_files"
down_revision: str | None = "056_section_last_edit"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Sorted; the same six as domain/ingestion_failures.CODES (a unit test
# compares the two, since a migration must not import application code).
_FAILURE_CODES = (
    "FILE_PROTECTED",
    "FILE_UNREADABLE",
    "INTERNAL_ERROR",
    "STORAGE_UNAVAILABLE",
    "TEXT_RECOGNITION_FAILED",
    "UNSUPPORTED_TYPE",
)
_PRICING_ROLES = ("currency", "grand_total", "line_total", "quantity", "unit_cost")


def _in(values: tuple[str, ...]) -> str:
    return ", ".join(f"'{value}'" for value in values)


def upgrade() -> None:
    # documents
    op.add_column(
        "documents", sa.Column("uploaded_by", postgresql.UUID(as_uuid=True), nullable=True)
    )
    op.add_column("documents", sa.Column("sheet_count", sa.Integer(), nullable=True))
    op.create_foreign_key(
        "fk_documents_uploaded_by",
        "documents",
        "users",
        ["uploaded_by"],
        ["id"],
        ondelete="SET NULL",
    )
    # The earliest person's upload row of each document; the person is
    # looked up (actor_id is text), so a deleted user leaves no uploader.
    op.execute(
        """
        UPDATE documents d
           SET uploaded_by = (SELECT u.id FROM users u WHERE u.id::text = e.actor_id)
          FROM (
                SELECT DISTINCT ON (target_id) target_id, actor_id
                  FROM audit_events
                 WHERE action IN ('upload_client_docs', 'upload_knowledge_docs')
                   AND target_type = 'document' AND actor_type = 'user'
                 ORDER BY target_id, created_at ASC, id ASC
               ) e
         WHERE d.id = e.target_id
        """
    )
    op.create_check_constraint(
        "ck_document_sheet_count", "documents", "sheet_count IS NULL OR sheet_count >= 0"
    )

    # document_ingestion_runs: only a failed run carries a code.
    op.execute("UPDATE document_ingestion_runs SET error_code = NULL WHERE status <> 'failed'")
    # A code that is already one of the six stays (a database downgraded
    # from 057 keeps them, and this runs again on the way back up).
    op.execute(
        f"""
        UPDATE document_ingestion_runs
           SET error_code = CASE
                   WHEN error_code IN ({_in(_FAILURE_CODES)}) THEN error_code
                   WHEN error_code = 'BadZipFile' THEN 'FILE_UNREADABLE'
                   WHEN error_code = 'ValueError'
                        AND error_message LIKE 'Unsupported document extension%'
                        THEN 'UNSUPPORTED_TYPE'
                   ELSE 'INTERNAL_ERROR'
               END
         WHERE status = 'failed'
        """
    )
    op.create_check_constraint(
        "ck_document_ingestion_run_error_code",
        "document_ingestion_runs",
        f"error_code IS NULL OR error_code IN ({_in(_FAILURE_CODES)})",
    )
    op.create_check_constraint(
        "ck_document_ingestion_run_code_when_failed",
        "document_ingestion_runs",
        "(status = 'failed') = (error_code IS NOT NULL)",
    )
    op.drop_column("document_ingestion_runs", "error_message")

    # pricing_documents
    op.add_column("pricing_documents", sa.Column("rows_checked", sa.Integer(), nullable=True))
    op.create_check_constraint(
        "ck_pricing_document_rows_checked",
        "pricing_documents",
        "rows_checked IS NULL OR rows_checked >= 0",
    )

    # pricing_line_items
    op.add_column("pricing_line_items", sa.Column("row_number", sa.Integer(), nullable=True))
    op.add_column("pricing_line_items", sa.Column("role", sa.Text(), nullable=True))
    op.execute(
        """
        UPDATE pricing_line_items
           SET row_number = substring(cell_ref from '[0-9]+$')::integer
         WHERE cell_ref ~ '^[A-Za-z]+[0-9]{1,9}$'
        """
    )
    op.create_check_constraint(
        "ck_pricing_line_item_role",
        "pricing_line_items",
        f"role IS NULL OR role IN ({_in(_PRICING_ROLES)})",
    )
    op.create_index(
        "idx_pricing_line_items_document_row",
        "pricing_line_items",
        ["pricing_document_id", "row_number"],
    )


def downgrade() -> None:
    op.drop_index("idx_pricing_line_items_document_row", table_name="pricing_line_items")
    op.drop_constraint("ck_pricing_line_item_role", "pricing_line_items", type_="check")
    op.drop_column("pricing_line_items", "role")
    op.drop_column("pricing_line_items", "row_number")

    op.drop_constraint("ck_pricing_document_rows_checked", "pricing_documents", type_="check")
    op.drop_column("pricing_documents", "rows_checked")

    op.add_column("document_ingestion_runs", sa.Column("error_message", sa.Text(), nullable=True))
    op.drop_constraint(
        "ck_document_ingestion_run_code_when_failed", "document_ingestion_runs", type_="check"
    )
    op.drop_constraint(
        "ck_document_ingestion_run_error_code", "document_ingestion_runs", type_="check"
    )

    op.drop_constraint("ck_document_sheet_count", "documents", type_="check")
    op.drop_constraint("fk_documents_uploaded_by", "documents", type_="foreignkey")
    op.drop_column("documents", "sheet_count")
    op.drop_column("documents", "uploaded_by")
