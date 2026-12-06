"""An operation's target, a claim's attempts and fixed failure codes, the analysed wording's hash

PR 56, item 66's B7b: checking compliance again for one requirement, and
re-running a failed reanalysis. Both run as async operations.

async_operations:
- target_id uuid NULL: the one row of the bid an operation acts on (the
  requirement of a compliance_check, the knowledge item of a
  reanalysis_rerun). No foreign key: a requirement can be merged or split
  away, and a knowledge item deleted, while its operation is queued, and the
  operation's row must neither block that nor vanish.
- Two new kinds, compliance_check and reanalysis_rerun, and
  ck_async_operation_target: a targeted kind has a target, a bid-wide kind
  has none.
- uq_async_operation_active is rebuilt on (tender_id, kind, target_id) NULLS
  NOT DISTINCT, with the same predicate. For the three bid-wide kinds the
  target is null and two nulls conflict, so their rule is unchanged (one
  active per bid and kind); for the new kinds it is one active per target.
  Measured on a scratch PostgreSQL 16.15 with two connections (2026-12-05):
  ON CONFLICT (tender_id, kind, target_id) WHERE <the predicate> infers this
  index, the second insert waits for the first and inserts nothing, and
  without NULLS NOT DISTINCT a second bid-wide insert goes in. Existing rows
  all have no target and the old index allowed one active row per bid and
  kind, so the build finds no duplicate.
- idx_async_operations_tender_kind_created: the daily cap counts a bid's
  operations of two kinds in the last 24 hours, and a list read reads a
  bid's operations of a kind. The table had only its primary key and the
  partial unique index.

reanalysis_claims:
- attempt integer NOT NULL DEFAULT 1, at least 1. A re-run of a failed
  change is a new row with the same bid, item and state version and the
  next attempt; the failed row stays ended. The default stays, so the first
  delivery's insert is unchanged. uq_reanalysis_claim is rebuilt under the
  same name with attempt as its fourth column, so the job's ON CONFLICT ON
  CONSTRAINT is unchanged too.
- operation_id uuid NULL, FK async_operations.id ON DELETE SET NULL: the
  operation that ran a re-run. Only a re-run has one
  (ck_reanalysis_claim_operation_rerun); the partial index is for the
  foreign key's own SET NULL scan.
- error_code becomes one of four fixed codes. Before this the job stored an
  exception's class name for an unexpected error. Data, measured on
  2026-12-05 (613 development claims, read-only): all 7 failed claims hold
  WORKER_LOST, so no row changes; any other value would become
  INTERNAL_ERROR.

compliance_entries:
- analysed_text_hash text NULL: SHA-256 of the wording the analysis's last
  answer was made for, 64 lower-case hex characters. No data: which wording
  an existing answer was for is recorded nowhere.

Downgrade refuses while a claim has attempt > 1 or an operation has one of
the two new kinds: neither fits the schema before this, and deleting them
would change readiness or drop history. Otherwise it drops all of the
above. It cannot restore a class name that the data step rewrote: the fixed
codes stay.

Revision ID: 058_manual_analysis
Revises: 057_document_files
Create Date: 2026-12-05 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "058_manual_analysis"
down_revision: str | None = "057_document_files"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The same lists as the models' (db/models/async_operation.py and
# reanalysis_claim.py); a unit test compares them, since a migration must not
# import application code.
_BID_WIDE_KINDS = ("redteam_run", "proposal_generation", "commercial_validation")
_TARGETED_KINDS = ("compliance_check", "reanalysis_rerun")
_KINDS = _BID_WIDE_KINDS + _TARGETED_KINDS
# Sorted.
_FAILURE_CODES = ("EVALUATION_FAILED", "GRAPH_STALE", "INTERNAL_ERROR", "WORKER_LOST")
_ACTIVE = "status IN ('queued','running')"


def _in(values: tuple[str, ...]) -> str:
    return ", ".join(f"'{value}'" for value in values)


def upgrade() -> None:
    # async_operations
    op.add_column(
        "async_operations", sa.Column("target_id", postgresql.UUID(as_uuid=True), nullable=True)
    )
    op.drop_constraint("ck_async_operation_kind", "async_operations", type_="check")
    op.create_check_constraint(
        "ck_async_operation_kind", "async_operations", f"kind IN ({_in(_KINDS)})"
    )
    op.create_check_constraint(
        "ck_async_operation_target",
        "async_operations",
        f"(kind IN ({_in(_TARGETED_KINDS)})) = (target_id IS NOT NULL)",
    )
    op.drop_index("uq_async_operation_active", table_name="async_operations")
    op.create_index(
        "uq_async_operation_active",
        "async_operations",
        ["tender_id", "kind", "target_id"],
        unique=True,
        postgresql_where=sa.text(_ACTIVE),
        postgresql_nulls_not_distinct=True,
    )
    op.create_index(
        "idx_async_operations_tender_kind_created",
        "async_operations",
        ["tender_id", "kind", "created_at"],
    )

    # reanalysis_claims
    op.add_column(
        "reanalysis_claims",
        sa.Column("attempt", sa.Integer(), nullable=False, server_default=sa.text("1")),
    )
    op.add_column(
        "reanalysis_claims",
        sa.Column("operation_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_foreign_key(
        "fk_reanalysis_claims_operation_id",
        "reanalysis_claims",
        "async_operations",
        ["operation_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_check_constraint("ck_reanalysis_claim_attempt", "reanalysis_claims", "attempt >= 1")
    op.create_check_constraint(
        "ck_reanalysis_claim_operation_rerun",
        "reanalysis_claims",
        "operation_id IS NULL OR attempt > 1",
    )
    op.create_index(
        "idx_reanalysis_claims_operation_id",
        "reanalysis_claims",
        ["operation_id"],
        postgresql_where=sa.text("operation_id IS NOT NULL"),
    )
    op.drop_constraint("uq_reanalysis_claim", "reanalysis_claims", type_="unique")
    op.create_unique_constraint(
        "uq_reanalysis_claim",
        "reanalysis_claims",
        ["tender_id", "knowledge_item_id", "state_version", "attempt"],
    )
    # Before the constraint below: a class name it would refuse becomes the
    # internal-error code. A code that is already one of the four stays.
    op.execute(
        f"""
        UPDATE reanalysis_claims
           SET error_code = 'INTERNAL_ERROR'
         WHERE error_code IS NOT NULL
           AND error_code NOT IN ({_in(_FAILURE_CODES)})
        """
    )
    op.create_check_constraint(
        "ck_reanalysis_claim_error_code",
        "reanalysis_claims",
        f"error_code IS NULL OR error_code IN ({_in(_FAILURE_CODES)})",
    )

    # compliance_entries
    op.add_column("compliance_entries", sa.Column("analysed_text_hash", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_compliance_entry_analysed_text_hash",
        "compliance_entries",
        "analysed_text_hash IS NULL OR analysed_text_hash ~ '^[0-9a-f]{64}$'",
    )


def downgrade() -> None:
    # Counts only in the message: no id, no row.
    bind = op.get_bind()
    later_attempts = bind.execute(
        sa.text("SELECT count(*) FROM reanalysis_claims WHERE attempt > 1")
    ).scalar_one()
    targeted_operations = bind.execute(
        sa.text(f"SELECT count(*) FROM async_operations WHERE kind IN ({_in(_TARGETED_KINDS)})")
    ).scalar_one()
    if later_attempts or targeted_operations:
        raise RuntimeError(
            "refusing to downgrade 058_manual_analysis: "
            f"{later_attempts} reanalysis claim(s) with attempt > 1 and "
            f"{targeted_operations} operation(s) of kind {' or '.join(_TARGETED_KINDS)} exist. "
            "Neither fits the schema before 058, and deleting them here would change "
            "readiness or drop history."
        )

    op.drop_constraint(
        "ck_compliance_entry_analysed_text_hash", "compliance_entries", type_="check"
    )
    op.drop_column("compliance_entries", "analysed_text_hash")

    op.drop_constraint("ck_reanalysis_claim_error_code", "reanalysis_claims", type_="check")
    op.drop_constraint("uq_reanalysis_claim", "reanalysis_claims", type_="unique")
    op.create_unique_constraint(
        "uq_reanalysis_claim",
        "reanalysis_claims",
        ["tender_id", "knowledge_item_id", "state_version"],
    )
    op.drop_index("idx_reanalysis_claims_operation_id", table_name="reanalysis_claims")
    op.drop_constraint("ck_reanalysis_claim_operation_rerun", "reanalysis_claims", type_="check")
    op.drop_constraint("ck_reanalysis_claim_attempt", "reanalysis_claims", type_="check")
    op.drop_constraint("fk_reanalysis_claims_operation_id", "reanalysis_claims", type_="foreignkey")
    op.drop_column("reanalysis_claims", "operation_id")
    op.drop_column("reanalysis_claims", "attempt")

    op.drop_index("idx_async_operations_tender_kind_created", table_name="async_operations")
    op.drop_index("uq_async_operation_active", table_name="async_operations")
    op.create_index(
        "uq_async_operation_active",
        "async_operations",
        ["tender_id", "kind"],
        unique=True,
        postgresql_where=sa.text(_ACTIVE),
    )
    op.drop_constraint("ck_async_operation_target", "async_operations", type_="check")
    op.drop_constraint("ck_async_operation_kind", "async_operations", type_="check")
    op.create_check_constraint(
        "ck_async_operation_kind", "async_operations", f"kind IN ({_in(_BID_WIDE_KINDS)})"
    )
    op.drop_column("async_operations", "target_id")
