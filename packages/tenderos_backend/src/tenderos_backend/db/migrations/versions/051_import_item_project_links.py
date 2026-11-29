"""knowledge_import_items: whether a resume's projects were linked to its employee

Plan item 128 (user decisions 2026-11-29, Q1 to Q9 a).

After a resume imports into an employee, a second model call (WORKED_ON)
links the employee to the organization's past projects. When that call
failed, the item stayed approved and nothing recorded the failure: the
employee had no project links, and no screen said so or offered to try
again. The call is made once per resume (an employee merged from two
resumes had two), so its outcome is recorded on the resume's import item,
not on the employee (Q1 a):

- project_links_status: pending, linked or failed. Null for an item that
  never settled into an employee, and for every row from before this
  migration (Q7 a: nothing is backfilled; the old failures left no ids to
  find them by).
- project_links_error_code: an import_failures code, when failed.
- project_links_event_id: the outbox event whose job is to link the
  projects (the import's own event, or a merge approval's or a retry's
  ResumeMergeApproved). The job and the reaper end the state only while it
  still names the event they checked, as import_event_id does for the
  import (migration 048). No foreign key, for 048's reason: dispatched
  outbox rows are pruned and the item outlives them.
- project_links_updated_at: when the state last changed, the reaper's cap.

Two partial indexes: pending rows by age (the reaper's scan and its cap,
as 048's), and failed rows by employee (the employee page's notice).

Downgrade drops the indexes, the constraint and the columns.

Revision ID: 051_import_item_project_links
Revises: 050_compliance_text_changed
Create Date: 2026-11-29 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "051_import_item_project_links"  # alembic_version holds 32 characters
down_revision: str | None = "050_compliance_text_changed"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "knowledge_import_items"


def upgrade() -> None:
    op.add_column(_TABLE, sa.Column("project_links_status", sa.Text(), nullable=True))
    op.add_column(_TABLE, sa.Column("project_links_error_code", sa.Text(), nullable=True))
    op.add_column(
        _TABLE,
        sa.Column("project_links_event_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.add_column(
        _TABLE,
        sa.Column("project_links_updated_at", sa.TIMESTAMP(timezone=True), nullable=True),
    )
    op.create_check_constraint(
        "ck_knowledge_import_item_project_links_status",
        _TABLE,
        "project_links_status IS NULL OR project_links_status IN ('pending','linked','failed')",
    )
    op.create_index(
        "idx_knowledge_import_items_links_pending",
        _TABLE,
        ["project_links_updated_at"],
        postgresql_where=sa.text("project_links_status = 'pending'"),
    )
    op.create_index(
        "idx_knowledge_import_items_links_failed",
        _TABLE,
        ["target_knowledge_item_id"],
        postgresql_where=sa.text("project_links_status = 'failed'"),
    )


def downgrade() -> None:
    op.drop_index("idx_knowledge_import_items_links_failed", table_name=_TABLE)
    op.drop_index("idx_knowledge_import_items_links_pending", table_name=_TABLE)
    op.drop_constraint("ck_knowledge_import_item_project_links_status", _TABLE, type_="check")
    op.drop_column(_TABLE, "project_links_updated_at")
    op.drop_column(_TABLE, "project_links_event_id")
    op.drop_column(_TABLE, "project_links_error_code")
    op.drop_column(_TABLE, "project_links_status")
