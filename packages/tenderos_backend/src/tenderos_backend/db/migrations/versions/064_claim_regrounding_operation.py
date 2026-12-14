"""Claim regrounding: a new operation kind

PR 63: when a compliance answer changes (an evaluation, an approval, an
override, a requirement set aside or restored, an edit that clears an
approval, a merge or a split), the bid's claims citing requirements are
grounded again by a bid-wide operation of kind claim_regrounding, which the
write creates or joins in its own transaction.

async_operations:
- claim_regrounding joins the bid-wide kinds. ck_async_operation_kind is
  rebuilt with it, as 063 rebuilt it for submission_pack.
  ck_async_operation_target needs no change (its rule names only the
  targeted kinds), and uq_async_operation_active is unchanged: a bid has at
  most one active regrounding, which every write while it is queued joins.

Nothing else: the operation is the pending record the sign-off reads, so no
column or table is added.

Downgrade refuses, with counts only, while any operation of kind
claim_regrounding exists: the check before this refuses those rows, and
deleting them would drop the bid's record of what was checked again.
Otherwise it restores 063's kind check.

Revision ID: 064_claim_regrounding_operation
Revises: 063_submission_packs
Create Date: 2026-12-13 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "064_claim_regrounding_operation"
down_revision: str | None = "063_submission_packs"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Written out, not imported: a migration keeps the values it was written
# with. tests/integration/test_migration_064_claim_regrounding_operation.py
# checks them against db/models/async_operation.py.
_BID_WIDE_KINDS = (
    "redteam_run",
    "proposal_generation",
    "commercial_validation",
    "submission_pack",
    "claim_regrounding",
)
_TARGETED_KINDS = ("compliance_check", "reanalysis_rerun")
_KINDS = _BID_WIDE_KINDS + _TARGETED_KINDS
# 063's list, restored by the downgrade.
_KINDS_BEFORE = (
    "redteam_run",
    "proposal_generation",
    "commercial_validation",
    "submission_pack",
    "compliance_check",
    "reanalysis_rerun",
)
_NEW_KIND = "claim_regrounding"


def _in(values: tuple[str, ...]) -> str:
    return ",".join(f"'{value}'" for value in values)


def upgrade() -> None:
    op.drop_constraint("ck_async_operation_kind", "async_operations", type_="check")
    op.create_check_constraint(
        "ck_async_operation_kind", "async_operations", f"kind IN ({_in(_KINDS)})"
    )


def downgrade() -> None:
    # Counts only in the message: no id.
    bind = op.get_bind()
    regroundings = bind.execute(
        sa.text("SELECT count(*) FROM async_operations WHERE kind = :kind"),
        {"kind": _NEW_KIND},
    ).scalar_one()
    if regroundings:
        raise RuntimeError(
            "refusing to downgrade 064_claim_regrounding_operation: "
            f"{regroundings} operation(s) of kind {_NEW_KIND} exist. The kind check "
            "before 064 refuses them, and deleting them here would drop the bid's "
            "record of what was checked again."
        )
    op.drop_constraint("ck_async_operation_kind", "async_operations", type_="check")
    op.create_check_constraint(
        "ck_async_operation_kind", "async_operations", f"kind IN ({_in(_KINDS_BEFORE)})"
    )
