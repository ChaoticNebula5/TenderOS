"""Where a run is: its step, its revisions, extraction progress, and open bids

PR 51, item 66's B3 (decision 0147).

workflow_runs:
- step text NULL. ck_workflow_run_step: one of the 14 steps listed below
  (core/enums.py RUN_STEPS: the graph's fine-grained statuses less "created"
  and the four terminal ones). Written only by sync_run_status. An ended run
  keeps the step it ended at.
- revision_count integer NOT NULL DEFAULT 0, and max_revisions integer NOT
  NULL with no default once filled (create_run always writes it, from the
  max_revisions setting). ck_workflow_run_revisions: 0 <= revision_count <=
  max_revisions.
- idx_workflow_runs_tender_latest (tender_id, created_at DESC, id DESC): the
  Home read's latest run per bid.
- Data, measured on 2026-12-03 (273 development runs):
  - max_revisions = 2, the value hard-coded in the worker's starting state
    that every existing run started with. Exact.
  - revision_count = the run's red-team passes less one, at least 0 and at
    most 2: every revision ends in a red-team pass. One short for a run that
    failed inside a revision. A red-team node re-run after a retry would
    record a second pass for one revision; the cap of 2 bounds that. 68
    development runs had two or three passes (66 and 2), none more.
  - step: for a run waiting for a person, the step of its pending gate (250
    runs, one pending gate each); null for every other run. The Home read's
    phase falls back to a run's latest gate when its step is null.

workflow_tasks:
- progress_done, progress_total integer NULL. ck_workflow_task_progress:
  both null, or both set with 0 <= done <= total. Only requirement
  extraction reports progress; existing tasks stay null (no batch count was
  ever stored).

tenders:
- ck_tender_status: created, submitted, withdrawn, won, lost. "created" is
  the open status. Every one of the 306 development tenders read "created"
  on 2026-12-03 (checked before this CHECK was added).

Downgrade drops all of it: a run's step and stored limit, and every task's
progress, are lost.

Revision ID: 055_run_step_and_task_progress
Revises: 054_bid_facts_and_pricing_total
Create Date: 2026-12-03 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "055_run_step_and_task_progress"  # alembic_version holds 32 characters
down_revision: str | None = "054_bid_facts_and_pricing_total"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Written out, not imported: a migration keeps the values it was written
# with. tests/integration/test_migration_055_run_step_and_task_progress.py
# checks them against core/enums.py RUN_STEPS and the tender model.
_STEPS = (
    "extracting_requirements",
    "awaiting_requirement_review",
    "planning",
    "awaiting_cost_budget_review",
    "running_specialists",
    "awaiting_compliance_review",
    "awaiting_resource_selection",
    "awaiting_commercial_approval",
    "drafting",
    "projecting_graph",
    "red_teaming",
    "awaiting_finding_resolution",
    "generating_readiness",
    "awaiting_final_approval",
)
_TENDER_STATUSES = ("created", "submitted", "withdrawn", "won", "lost")
# The step a run waiting at each gate type is at.
_GATE_STEPS = {
    "requirement_review": "awaiting_requirement_review",
    "cost_budget": "awaiting_cost_budget_review",
    "compliance_review": "awaiting_compliance_review",
    "resource_selection": "awaiting_resource_selection",
    "commercial_approval": "awaiting_commercial_approval",
    "finding_resolution": "awaiting_finding_resolution",
    "final_readiness": "awaiting_final_approval",
}
_BACKFILL_MAX_REVISIONS = 2


def _in_list(values: Sequence[str]) -> str:
    return ",".join(f"'{value}'" for value in values)


def upgrade() -> None:
    op.add_column("workflow_runs", sa.Column("step", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_workflow_run_step", "workflow_runs", f"step IN ({_in_list(_STEPS)})"
    )
    op.add_column(
        "workflow_runs",
        sa.Column("revision_count", sa.Integer(), nullable=False, server_default="0"),
    )
    # Filled through a temporary default, which is then dropped: every new
    # run must be written with the setting's value.
    op.add_column(
        "workflow_runs",
        sa.Column(
            "max_revisions",
            sa.Integer(),
            nullable=False,
            server_default=str(_BACKFILL_MAX_REVISIONS),
        ),
    )
    op.alter_column("workflow_runs", "max_revisions", server_default=None)
    op.execute(
        "UPDATE workflow_runs r SET revision_count = LEAST(GREATEST(p.passes - 1, 0), "
        "r.max_revisions) FROM (SELECT workflow_run_id, count(*) AS passes "
        "FROM redteam_passes WHERE workflow_run_id IS NOT NULL GROUP BY workflow_run_id) p "
        "WHERE p.workflow_run_id = r.id"
    )
    op.create_check_constraint(
        "ck_workflow_run_revisions",
        "workflow_runs",
        "revision_count >= 0 AND revision_count <= max_revisions",
    )
    cases = " ".join(f"WHEN '{gate_type}' THEN '{step}'" for gate_type, step in _GATE_STEPS.items())
    op.execute(
        f"UPDATE workflow_runs r SET step = CASE g.gate_type {cases} END "
        "FROM approval_gates g "
        "WHERE g.workflow_run_id = r.id AND g.status = 'pending' "
        "AND r.status = 'waiting_for_human'"
    )
    op.create_index(
        "idx_workflow_runs_tender_latest",
        "workflow_runs",
        ["tender_id", sa.text("created_at DESC"), sa.text("id DESC")],
    )

    op.add_column("workflow_tasks", sa.Column("progress_done", sa.Integer(), nullable=True))
    op.add_column("workflow_tasks", sa.Column("progress_total", sa.Integer(), nullable=True))
    op.create_check_constraint(
        "ck_workflow_task_progress",
        "workflow_tasks",
        "(progress_done IS NULL AND progress_total IS NULL) OR "
        "(progress_done IS NOT NULL AND progress_total IS NOT NULL "
        "AND progress_done >= 0 AND progress_done <= progress_total)",
    )

    op.create_check_constraint(
        "ck_tender_status", "tenders", f"status IN ({_in_list(_TENDER_STATUSES)})"
    )


def downgrade() -> None:
    op.drop_constraint("ck_tender_status", "tenders", type_="check")
    op.drop_constraint("ck_workflow_task_progress", "workflow_tasks", type_="check")
    op.drop_column("workflow_tasks", "progress_total")
    op.drop_column("workflow_tasks", "progress_done")
    op.drop_index("idx_workflow_runs_tender_latest", table_name="workflow_runs")
    op.drop_constraint("ck_workflow_run_revisions", "workflow_runs", type_="check")
    op.drop_column("workflow_runs", "max_revisions")
    op.drop_column("workflow_runs", "revision_count")
    op.drop_constraint("ck_workflow_run_step", "workflow_runs", type_="check")
    op.drop_column("workflow_runs", "step")
