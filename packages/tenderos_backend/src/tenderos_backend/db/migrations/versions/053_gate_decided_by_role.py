"""approval_gates.decided_by_role: the decider's role at decision time

PR 49, item 66's B2b (decision 0145). A gate already records who decided it
(decided_by); this records the role they held when they decided, read in
the decision's own transaction (gate_service.record_decision), so a later
promotion, demotion or removal cannot change what the record says.

- decided_by_role text NULL. No backfill: a gate decided before this
  migration keeps NULL, read as "role not recorded" (decided_by set,
  decided_by_role null). Taking the decider's current role would be a
  guess: they may have changed role or left since. 940 development gates
  were decided by a person on 2026-12-03.
- ck_gate_decided_by_role: a role only with a decider, and only one of the
  seven roles. Like ck_membership_role (migration 001), it lists the roles,
  so adding a role later means a migration for both constraints.

Downgrade drops the constraint and the column.

Revision ID: 053_gate_decided_by_role
Revises: 052_display_name_required
Create Date: 2026-12-03 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "053_gate_decided_by_role"  # alembic_version holds 32 characters
down_revision: str | None = "052_display_name_required"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ROLES = (
    "'bid_manager','solution_architect','talent_reviewer','commercial_reviewer',"
    "'proposal_writer','approver','admin'"
)


def upgrade() -> None:
    op.add_column("approval_gates", sa.Column("decided_by_role", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_gate_decided_by_role",
        "approval_gates",
        f"decided_by_role IS NULL OR (decided_by IS NOT NULL AND decided_by_role IN ({_ROLES}))",
    )


def downgrade() -> None:
    op.drop_constraint("ck_gate_decided_by_role", "approval_gates", type_="check")
    op.drop_column("approval_gates", "decided_by_role")
