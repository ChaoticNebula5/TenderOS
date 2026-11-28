"""knowledge_import_items: the outbox event a pending item waits on

Plan item 122 (user decisions 2026-11-28, Q1 to Q8 a).

A resume's import item was created only once its model call had answered,
so a call that failed left no item and the batch, counted from its items,
read Done without that resume. Now the upload writes each resume's item as
pending, in the same transaction as the KnowledgeDocumentUploaded event that
will import it, and records that event's id here. A person's retry writes a
new event and moves the column to it.

The column is the token the import job and the reaper write under: the job
ends an item only while it is pending and still names the job's own event,
so a job a retry has superseded changes nothing; the reaper asks RQ about
the job built from this event (knowledge_service.knowledge_import_job_id).

No foreign key: dispatched outbox rows are deleted after
outbox_dispatched_retention_days, and the item outlives them. Null on every
row from before this migration and on every non-resume item; nothing is
backfilled (no item is pending today, and the reaper's 6-hour cap covers a
pending row with no event).

A partial index on updated_at for pending rows: the reaper's scan, oldest
first, and the cap's age.

Downgrade drops the index and the column.

Revision ID: 048_import_item_event
Revises: 047_reanalysis_claim_failed
Create Date: 2026-11-28 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "048_import_item_event"  # alembic_version holds 32 characters
down_revision: str | None = "047_reanalysis_claim_failed"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "knowledge_import_items",
        sa.Column("import_event_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_index(
        "idx_knowledge_import_items_pending",
        "knowledge_import_items",
        ["updated_at"],
        postgresql_where=sa.text("status = 'pending'"),
    )


def downgrade() -> None:
    op.drop_index("idx_knowledge_import_items_pending", table_name="knowledge_import_items")
    op.drop_column("knowledge_import_items", "import_event_id")
