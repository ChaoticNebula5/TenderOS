"""workflow_tasks: when a waiting retry is due, and 4 attempts by default

Plan item 123a (user decisions 2026-11-28: Q4 a, and Q7 as changed).

- retry_due_at, nullable: set when a failed task's retry is scheduled (the
  workflow job's _handle_graph_failure, in the transaction that records the
  retry), cleared when that retry starts and when the run ends. The API
  reads a task as retrying while it is failed, its run is running and this
  is set, and the screen says roughly when it retries. Null on every row
  from before this migration; nothing is backfilled (a retry waiting at
  deploy time reads Failed until it starts, as before).
- max_attempts' server default goes from 2 to 4, the ceiling for a provider
  failure (orchestration/retry.py; an unknown exception keeps 2 there).
  Existing rows keep the value they were written with.

Downgrade drops the column and puts the default back to 2.

Revision ID: 049_task_retry_due
Revises: 048_import_item_event
Create Date: 2026-11-28 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "049_task_retry_due"  # alembic_version holds 32 characters
down_revision: str | None = "048_import_item_event"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "workflow_tasks",
        sa.Column("retry_due_at", sa.TIMESTAMP(timezone=True), nullable=True),
    )
    op.alter_column("workflow_tasks", "max_attempts", server_default="4")


def downgrade() -> None:
    op.alter_column("workflow_tasks", "max_attempts", server_default="2")
    op.drop_column("workflow_tasks", "retry_due_at")
