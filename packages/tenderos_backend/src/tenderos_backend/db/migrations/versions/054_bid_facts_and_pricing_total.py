"""Bid facts (tender number, estimated value, a due time) and a pricing sheet's total

PR 50, item 66's B4 (decision 0146).

tenders:
- tender_number text NULL. ck_tender_number_trimmed: no surrounding spaces,
  1 to 100 characters. Not unique: a re-tender can carry the same number.
  The API also refuses control characters (core/bid_facts.py).
- estimated_value numeric(16,2) NULL, INR. ck_tender_estimated_value_not_negative.
- submission_due_at timestamptz NULL, replacing submission_date (date).
- due_time_set boolean NOT NULL DEFAULT false: whether a person gave the
  due's time. ck_tender_due_time_needs_due: true only with a due.
- Data: every existing submission_date becomes 23:59:59 IST of that day
  (a timestamp read AT TIME ZONE 'Asia/Kolkata' is taken as IST), with
  due_time_set false, so a screen shows "time not set" and never counts down
  to an invented hour. 6 of 305 development tenders had a date on
  2026-12-03. Then submission_date is dropped.

pricing_documents (one per workbook sheet):
- grand_total numeric NULL, no fixed scale: the sheet's total as the
  workbook holds it, never rounded (a sheet in lakhs uses three places).
- grand_total_source text NULL: 'cell' (the Total row's own number) or
  'sum_of_lines' (the supported =SUM formula, summed from the lines).
  ck_pricing_grand_total_source: one of the two, and null exactly when
  grand_total is null. The source is tested IS NOT NULL explicitly: a
  null source makes IN (...) null, and a CHECK passes on null.
- No backfill: both are written when the workbook is next validated
  (commercial_service), since a migration does not read object storage.
  480 development pricing documents read null until then. The existing
  currency column, never set before (0 of 480), is filled at that point too.

Downgrade gives submission_date back as the due's IST calendar date (a due
time, a tender number, an estimate and the totals are lost) and drops the
rest.

Revision ID: 054_bid_facts_and_pricing_total
Revises: 053_gate_decided_by_role
Create Date: 2026-12-03 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "054_bid_facts_and_pricing_total"  # alembic_version holds 32 characters
down_revision: str | None = "053_gate_decided_by_role"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("tenders", sa.Column("tender_number", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_tender_number_trimmed",
        "tenders",
        "tender_number IS NULL OR (tender_number = btrim(tender_number) "
        "AND char_length(tender_number) BETWEEN 1 AND 100)",
    )
    op.add_column("tenders", sa.Column("estimated_value", sa.Numeric(16, 2), nullable=True))
    op.create_check_constraint(
        "ck_tender_estimated_value_not_negative",
        "tenders",
        "estimated_value IS NULL OR estimated_value >= 0",
    )
    op.add_column(
        "tenders",
        sa.Column("submission_due_at", sa.TIMESTAMP(timezone=True), nullable=True),
    )
    op.add_column(
        "tenders",
        sa.Column("due_time_set", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_check_constraint(
        "ck_tender_due_time_needs_due",
        "tenders",
        "due_time_set = false OR submission_due_at IS NOT NULL",
    )
    op.execute(
        "UPDATE tenders SET submission_due_at = "
        "(submission_date + time '23:59:59') AT TIME ZONE 'Asia/Kolkata', "
        "due_time_set = false "
        "WHERE submission_date IS NOT NULL"
    )
    op.drop_column("tenders", "submission_date")

    op.add_column("pricing_documents", sa.Column("grand_total", sa.Numeric(), nullable=True))
    op.add_column("pricing_documents", sa.Column("grand_total_source", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_pricing_grand_total_source",
        "pricing_documents",
        "(grand_total IS NULL AND grand_total_source IS NULL) OR "
        "(grand_total IS NOT NULL AND grand_total_source IS NOT NULL "
        "AND grand_total_source IN ('cell','sum_of_lines'))",
    )


def downgrade() -> None:
    op.drop_constraint("ck_pricing_grand_total_source", "pricing_documents", type_="check")
    op.drop_column("pricing_documents", "grand_total_source")
    op.drop_column("pricing_documents", "grand_total")

    op.add_column("tenders", sa.Column("submission_date", sa.Date(), nullable=True))
    op.execute(
        "UPDATE tenders SET submission_date = "
        "(submission_due_at AT TIME ZONE 'Asia/Kolkata')::date "
        "WHERE submission_due_at IS NOT NULL"
    )
    op.drop_constraint("ck_tender_due_time_needs_due", "tenders", type_="check")
    op.drop_column("tenders", "due_time_set")
    op.drop_column("tenders", "submission_due_at")
    op.drop_constraint("ck_tender_estimated_value_not_negative", "tenders", type_="check")
    op.drop_column("tenders", "estimated_value")
    op.drop_constraint("ck_tender_number_trimmed", "tenders", type_="check")
    op.drop_column("tenders", "tender_number")
