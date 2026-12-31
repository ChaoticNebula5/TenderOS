"""Why an answer was lowered, what it asks, and who raised a question

compliance_entries:
- automated_lowered_because text NULL: why TenderOS's latest answer is lower
  than the model proposed (its proof did not carry it), as one of six codes
  (ck_compliance_entry_automated_lowered_because). Null: it was not lowered.
- asked_clarification_id uuid NULL, a clarification_items row, set null when
  that row is deleted: the question TenderOS's latest answer asks. A partial
  index, because every deleted question looks its answer up there.

clarification_items:
- raised_by text NOT NULL, 'extraction' or 'compliance'
  (ck_clarification_item_raised_by): which of the two writers raised it. Only
  a compliance answer's questions are closed and opened again with it.

What the rows of before get:
- automated_lowered_because and asked_clarification_id: null. Neither is
  stored anywhere, so nothing is guessed. An answer says both from the next
  time its requirement is checked.
- raised_by: 'compliance' for a question that names a requirement and whose
  reason starts with "Raised by compliance analysis:", else 'extraction'. The
  compliance writer has given every question that opening since it was first
  written, and the other writer never names a requirement.

No default is left on raised_by: a writer has to say who it is.

Downgrade drops the three. A question that was closed meanwhile stays closed.

Revision ID: 068_compliance_lowered_question
Revises: 067_compliance_proof_sets
Create Date: 2026-12-30 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "068_compliance_lowered_question"
down_revision: str | None = "067_compliance_proof_sets"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "compliance_entries", sa.Column("automated_lowered_because", sa.Text(), nullable=True)
    )
    op.create_check_constraint(
        "ck_compliance_entry_automated_lowered_because",
        "compliance_entries",
        "automated_lowered_because IN ("
        "'none_cited','expired','unverified','withdrawn','none_valid','only_part_valid'"
        ")",
    )
    op.add_column(
        "compliance_entries",
        sa.Column("asked_clarification_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_foreign_key(
        "compliance_entries_asked_clarification_id_fkey",
        "compliance_entries",
        "clarification_items",
        ["asked_clarification_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        "idx_compliance_entries_asked_clarification",
        "compliance_entries",
        ["asked_clarification_id"],
        postgresql_where=sa.text("asked_clarification_id IS NOT NULL"),
    )

    # The default fills the rows that exist, in the statement that adds the
    # column, and is taken away again.
    op.add_column(
        "clarification_items",
        sa.Column("raised_by", sa.Text(), nullable=False, server_default="extraction"),
    )
    op.alter_column("clarification_items", "raised_by", server_default=None)
    op.execute(
        "UPDATE clarification_items SET raised_by = 'compliance' "
        "WHERE requirement_id IS NOT NULL "
        "AND reason LIKE 'Raised by compliance analysis:%'"
    )
    op.create_check_constraint(
        "ck_clarification_item_raised_by",
        "clarification_items",
        "raised_by IN ('extraction','compliance')",
    )


def downgrade() -> None:
    op.drop_constraint("ck_clarification_item_raised_by", "clarification_items", type_="check")
    op.drop_column("clarification_items", "raised_by")
    op.drop_index("idx_compliance_entries_asked_clarification", table_name="compliance_entries")
    op.drop_constraint(
        "compliance_entries_asked_clarification_id_fkey", "compliance_entries", type_="foreignkey"
    )
    op.drop_column("compliance_entries", "asked_clarification_id")
    op.drop_constraint(
        "ck_compliance_entry_automated_lowered_because", "compliance_entries", type_="check"
    )
    op.drop_column("compliance_entries", "automated_lowered_because")
