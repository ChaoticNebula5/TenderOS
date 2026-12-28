"""Why a requirement's check failed, and checking one again as an operation

requirements:
- supported_by_source, mandatory_language_supported boolean NULL: the two
  answers of the last check of the requirement against its page. `verified`
  is both together, so on its own it cannot say which one failed.
- verification_reasoning text NULL: the sentence the model gave with them. It
  may quote the page, so it is served by the page's own rule
  (routes/requirements.py), never as this column.
- ck_requirement_check_answers: both answers or neither.
- ck_requirement_check_answers_agree: with the answers there is a check time,
  and `verified` is both of them together.
- ck_requirement_check_reasoning: no sentence without the answers.

No data is written: what an older check answered was never stored, so older
rows stay null and read as "could not be matched", with no reason.

async_operations:
- requirement_check joins the targeted kinds, its target the requirement.
  ck_async_operation_kind and ck_async_operation_target are rebuilt with it,
  as 058 made them for compliance_check. uq_async_operation_active is
  unchanged: one active per requirement.

Downgrade refuses, with a count only, while an operation of kind
requirement_check exists: the checks before this refuse those rows, and
deleting them would drop the bid's record of what was asked for. Otherwise it
restores 064's two checks and drops the three columns with what they hold;
`verified` and its check time stay as they are.

Revision ID: 066_why_a_check_failed
Revises: 065_gate_opened_seq
Create Date: 2026-12-28 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "066_why_a_check_failed"
down_revision: str | None = "065_gate_opened_seq"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Written out, not imported: a migration keeps the values it was written
# with. tests/integration/test_migration_066_why_a_check_failed.py checks
# them against db/models/async_operation.py.
_BID_WIDE_KINDS = (
    "redteam_run",
    "proposal_generation",
    "commercial_validation",
    "submission_pack",
    "claim_regrounding",
)
_TARGETED_KINDS = ("compliance_check", "reanalysis_rerun", "requirement_check")
_KINDS = _BID_WIDE_KINDS + _TARGETED_KINDS
# 064's lists, restored by the downgrade.
_TARGETED_KINDS_BEFORE = ("compliance_check", "reanalysis_rerun")
_KINDS_BEFORE = _BID_WIDE_KINDS + _TARGETED_KINDS_BEFORE
_NEW_KIND = "requirement_check"


def _in(values: tuple[str, ...]) -> str:
    return ",".join(f"'{value}'" for value in values)


def _rebuild_operation_checks(kinds: tuple[str, ...], targeted: tuple[str, ...]) -> None:
    op.drop_constraint("ck_async_operation_target", "async_operations", type_="check")
    op.drop_constraint("ck_async_operation_kind", "async_operations", type_="check")
    op.create_check_constraint(
        "ck_async_operation_kind", "async_operations", f"kind IN ({_in(kinds)})"
    )
    op.create_check_constraint(
        "ck_async_operation_target",
        "async_operations",
        f"(kind IN ({_in(targeted)})) = (target_id IS NOT NULL)",
    )


def upgrade() -> None:
    op.add_column("requirements", sa.Column("supported_by_source", sa.Boolean(), nullable=True))
    op.add_column(
        "requirements", sa.Column("mandatory_language_supported", sa.Boolean(), nullable=True)
    )
    op.add_column("requirements", sa.Column("verification_reasoning", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_requirement_check_answers",
        "requirements",
        "(supported_by_source IS NULL) = (mandatory_language_supported IS NULL)",
    )
    op.create_check_constraint(
        "ck_requirement_check_answers_agree",
        "requirements",
        "supported_by_source IS NULL OR (verification_checked_at IS NOT NULL "
        "AND verified = (supported_by_source AND mandatory_language_supported))",
    )
    op.create_check_constraint(
        "ck_requirement_check_reasoning",
        "requirements",
        "verification_reasoning IS NULL OR supported_by_source IS NOT NULL",
    )
    _rebuild_operation_checks(_KINDS, _TARGETED_KINDS)


def downgrade() -> None:
    # Counts only in the message: no id.
    bind = op.get_bind()
    checks = bind.execute(
        sa.text("SELECT count(*) FROM async_operations WHERE kind = :kind"),
        {"kind": _NEW_KIND},
    ).scalar_one()
    if checks:
        raise RuntimeError(
            "refusing to downgrade 066_why_a_check_failed: "
            f"{checks} operation(s) of kind {_NEW_KIND} exist. The checks before 066 "
            "refuse them, and deleting them here would drop the bid's record of what "
            "was asked for."
        )
    _rebuild_operation_checks(_KINDS_BEFORE, _TARGETED_KINDS_BEFORE)
    op.drop_constraint("ck_requirement_check_reasoning", "requirements", type_="check")
    op.drop_constraint("ck_requirement_check_answers_agree", "requirements", type_="check")
    op.drop_constraint("ck_requirement_check_answers", "requirements", type_="check")
    op.drop_column("requirements", "verification_reasoning")
    op.drop_column("requirements", "mandatory_language_supported")
    op.drop_column("requirements", "supported_by_source")
