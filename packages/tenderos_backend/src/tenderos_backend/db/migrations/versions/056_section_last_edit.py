"""Who last edited a proposal section, and when

PR 52, item 66's B6 (decision 0148).

proposal_sections:
- last_edited_by uuid NULL, FK users.id ON DELETE SET NULL, and
  last_edited_at timestamptz NULL. ck_proposal_section_last_edit: an
  editor implies a time. A time with no editor is a section whose editor's
  user row was deleted (SET NULL keeps the time). Written only by
  proposal_service.update_section_content, a person's edit, in the same
  UPDATE as the content. A TenderOS redraft
  writes a new row (version + 1) with neither set, so the name never
  outlives the text it describes.
- Data, measured on 2026-12-04 (716 development sections, read-only): each
  section row takes the time of the newest person's proposal_section_edit
  audit row whose target_id is that row, and its person when that user
  still exists (else no editor, as SET NULL would have left it). 1 section
  from 2 edit rows; no edit row by a non-person, none whose row is gone.

audit_events:
- uq_audit_task_completed: unique on target_id where action =
  'task_completed', the history's row for a finished task (written by
  WorkflowRepository.mark_task_completed from PR 52 on). Its once-per-task
  check becomes an index lookup, and the database refuses a second row.
  No row of that action exists before this PR, so none can collide.

Downgrade drops all of it.

Revision ID: 056_section_last_edit
Revises: 055_run_step_and_task_progress
Create Date: 2026-12-04 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "056_section_last_edit"
down_revision: str | None = "055_run_step_and_task_progress"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "proposal_sections",
        sa.Column("last_edited_by", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.add_column(
        "proposal_sections",
        sa.Column("last_edited_at", sa.TIMESTAMP(timezone=True), nullable=True),
    )
    op.create_foreign_key(
        "fk_proposal_sections_last_edited_by",
        "proposal_sections",
        "users",
        ["last_edited_by"],
        ["id"],
        ondelete="SET NULL",
    )
    # The newest person edit of each section row: its time, and its person
    # looked up (actor_id is text) so a deleted user leaves no editor and
    # the time, exactly what ON DELETE SET NULL leaves after this migration.
    op.execute(
        """
        UPDATE proposal_sections s
           SET last_edited_by = (SELECT u.id FROM users u WHERE u.id::text = e.actor_id),
               last_edited_at = e.created_at
          FROM (
                SELECT DISTINCT ON (target_id) target_id, actor_id, created_at
                  FROM audit_events
                 WHERE action = 'proposal_section_edit' AND actor_type = 'user'
                 ORDER BY target_id, created_at DESC, id DESC
               ) e
         WHERE s.id = e.target_id
        """
    )
    op.create_check_constraint(
        "ck_proposal_section_last_edit",
        "proposal_sections",
        "last_edited_by IS NULL OR last_edited_at IS NOT NULL",
    )
    op.create_index(
        "uq_audit_task_completed",
        "audit_events",
        ["target_id"],
        unique=True,
        postgresql_where="action = 'task_completed'",
    )


def downgrade() -> None:
    op.drop_index("uq_audit_task_completed", table_name="audit_events")
    op.drop_constraint("ck_proposal_section_last_edit", "proposal_sections", type_="check")
    op.drop_constraint(
        "fk_proposal_sections_last_edited_by", "proposal_sections", type_="foreignkey"
    )
    op.drop_column("proposal_sections", "last_edited_at")
    op.drop_column("proposal_sections", "last_edited_by")
