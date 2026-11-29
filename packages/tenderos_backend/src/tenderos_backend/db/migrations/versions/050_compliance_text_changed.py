"""compliance_entries: when the requirement's words changed after the decision

Plan item 127 (user decisions 2026-11-29: Q1 a, Q7 a).

- requirement_changed_at, nullable: set when an edit, a merge or a split
  changes the words of the requirement an entry's decision was made for
  (requirement_service._mark_decision_predates_edit, in the edit's own
  transaction, with the approval cleared). Readiness blocks on it
  (compliance_decision_predates_edit) until a person approves or overrides
  the entry, which clears it; a re-evaluation leaves it.
- Null on every row from before this migration; nothing is backfilled. An
  edit made before it kept its decision and approval, as it always did, and
  is not found after the fact (the audit trail holds the edit).

Downgrade drops the column.

Revision ID: 050_compliance_text_changed
Revises: 049_task_retry_due
Create Date: 2026-11-29 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "050_compliance_text_changed"  # alembic_version holds 32 characters
down_revision: str | None = "049_task_retry_due"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "compliance_entries",
        sa.Column("requirement_changed_at", sa.TIMESTAMP(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("compliance_entries", "requirement_changed_at")
