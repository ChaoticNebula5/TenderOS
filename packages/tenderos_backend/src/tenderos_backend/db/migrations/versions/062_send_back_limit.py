"""The per-run send-back limit

PR 59 (item 66's B10, D6): a review sent back (Request changes) runs its step
again inside the same run and reopens. A run may be sent back at most
max_send_backs times; the next send-back is refused with 409
SEND_BACK_LIMIT_REACHED (gate_service.record_decision).

workflow_runs:
- max_send_backs integer NOT NULL, the max_send_backs setting the run was
  created with, as max_revisions (migration 055) stores max_revisions: the
  run reads its own limit, so changing the setting never changes a run in
  flight. Added with the temporary default 3 (the setting's default), which
  fills every existing row (development, 10 Dec: 284 runs), then the
  default is dropped, so create_run always writes it.
- ck_workflow_run_max_send_backs: 0 <= max_send_backs <= 5, the setting's
  own bounds.

No column for the count: it is derived, the number of the run's gates in
changes_requested, read in the decision's transaction under the gate's row
lock. A counter here would have to be updated in that transaction, and the
decision must never write the run's row (a cancel updates the run, then its
gates; see record_decision's lock-order note).

Downgrade refuses, with counts only, while any active run has a gate in
changes_requested: before PR 59 that status ended its run, so an active run
holding one is a send-back in progress, which the code before this cannot
continue. Otherwise it drops the check and the column.

Revision ID: 062_send_back_limit
Revises: 061_claim_positions
Create Date: 2026-12-10 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "062_send_back_limit"
down_revision: str | None = "061_claim_positions"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Written out, not imported: a migration keeps the values it was written
# with. tests/integration/test_migration_062_send_back_limit.py checks them
# against core/config.py's max_send_backs field and db/models/workflow.py's
# ACTIVE_RUN_STATUSES.
_BACKFILL_MAX_SEND_BACKS = 3
_MIN_SEND_BACKS = 0
_MAX_SEND_BACKS = 5
_ACTIVE_RUN_STATUSES = ("queued", "running", "waiting_for_human")


def upgrade() -> None:
    op.add_column(
        "workflow_runs",
        sa.Column(
            "max_send_backs",
            sa.Integer(),
            nullable=False,
            server_default=str(_BACKFILL_MAX_SEND_BACKS),
        ),
    )
    op.alter_column("workflow_runs", "max_send_backs", server_default=None)
    op.create_check_constraint(
        "ck_workflow_run_max_send_backs",
        "workflow_runs",
        f"max_send_backs >= {_MIN_SEND_BACKS} AND max_send_backs <= {_MAX_SEND_BACKS}",
    )


def downgrade() -> None:
    # Counts only in the message: no id.
    active = ", ".join(f"'{s}'" for s in _ACTIVE_RUN_STATUSES)
    in_progress = (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT count(DISTINCT r.id) FROM workflow_runs r "
                "JOIN approval_gates g ON g.workflow_run_id = r.id "
                f"WHERE r.status IN ({active}) AND g.status = 'changes_requested'"
            )
        )
        .scalar_one()
    )
    if in_progress:
        raise RuntimeError(
            f"refusing to downgrade 062_send_back_limit: {in_progress} active run(s) "
            "with a send-back in progress. The code before 062 ends a run at a "
            "changes_requested gate and cannot continue them."
        )
    op.drop_constraint("ck_workflow_run_max_send_backs", "workflow_runs", type_="check")
    op.drop_column("workflow_runs", "max_send_backs")
