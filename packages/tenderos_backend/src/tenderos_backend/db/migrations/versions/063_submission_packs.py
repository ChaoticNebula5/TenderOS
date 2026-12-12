"""The submission pack: a new operation kind and the bid's one pack row

PR 61 (item 66's B11): a bid manager builds the bid's submission pack, one
zip of the bid's files as they stand, as an async operation; the API serves
the newest one for download.

async_operations:
- submission_pack joins the bid-wide kinds. ck_async_operation_kind is
  rebuilt with it; ck_async_operation_target needs no change, since its rule
  names only the targeted kinds, and a bid-wide kind has no target.
  uq_async_operation_active is unchanged: with NULLS NOT DISTINCT (058) two
  builds of one bid conflict, so a bid has at most one active build.

submission_packs, one row per bid (uq_submission_pack_tender): the newest
pack. A build writes its zip under its own key, then replaces this row in
the transaction that finishes its operation, so the row always names an
object that was written in full.
- operation_id: the build that made it. built_by: who asked, SET NULL when
  the user goes. sign_off_gate_id: the approved sign-off the pack was
  compared with, null exactly when state is not_signed_off
  (ck_submission_pack_sign_off).
- state: signed_off, changed_since_sign_off, sign_off_unrecorded or
  not_signed_off (ck_submission_pack_state).
- basis, basis_hash: what the pack was built from, hashed over the stored
  values it read, not the words its files render; basis carries its own
  format number, and changed_files names the files whose basis differs from
  the sign-off's.
- manifest: each entry of the zip with its size and SHA-256.
- file_size_bytes > 0; sha256 and basis_hash are 64 lower-case hex
  characters.

Downgrade refuses, with counts only, while any pack row or any operation of
kind submission_pack exists: neither fits the schema before this, and
deleting them would drop history and leave an object in storage that no row
names. Otherwise it drops the table and restores 062's kind check.

Revision ID: 063_submission_packs
Revises: 062_send_back_limit
Create Date: 2026-12-12 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "063_submission_packs"
down_revision: str | None = "062_send_back_limit"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Written out, not imported: a migration keeps the values it was written
# with. tests/integration/test_migration_063_submission_packs.py checks them
# against db/models/async_operation.py and db/models/submission_pack.py.
_BID_WIDE_KINDS = (
    "redteam_run",
    "proposal_generation",
    "commercial_validation",
    "submission_pack",
)
_TARGETED_KINDS = ("compliance_check", "reanalysis_rerun")
_KINDS = _BID_WIDE_KINDS + _TARGETED_KINDS
# 062's list, restored by the downgrade.
_KINDS_BEFORE = (
    "redteam_run",
    "proposal_generation",
    "commercial_validation",
    "compliance_check",
    "reanalysis_rerun",
)
_PACK_STATES = (
    "signed_off",
    "changed_since_sign_off",
    "sign_off_unrecorded",
    "not_signed_off",
)
_NEW_KIND = "submission_pack"


def _in(values: tuple[str, ...]) -> str:
    return ",".join(f"'{value}'" for value in values)


def upgrade() -> None:
    op.drop_constraint("ck_async_operation_kind", "async_operations", type_="check")
    op.create_check_constraint(
        "ck_async_operation_kind", "async_operations", f"kind IN ({_in(_KINDS)})"
    )

    op.create_table(
        "submission_packs",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "tender_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("tenders.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "operation_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("async_operations.id"),
            nullable=False,
        ),
        sa.Column(
            "built_by",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "built_at",
            sa.TIMESTAMP(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column("storage_key", sa.Text(), nullable=False),
        sa.Column("file_size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.Text(), nullable=False),
        sa.Column("state", sa.Text(), nullable=False),
        sa.Column(
            "sign_off_gate_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("approval_gates.id"),
            nullable=True,
        ),
        sa.Column("basis", postgresql.JSONB(), nullable=False),
        sa.Column("basis_hash", sa.Text(), nullable=False),
        sa.Column(
            "changed_files",
            postgresql.JSONB(),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("manifest", postgresql.JSONB(), nullable=False),
        sa.UniqueConstraint("tender_id", name="uq_submission_pack_tender"),
        sa.UniqueConstraint("storage_key", name="uq_submission_pack_storage_key"),
        sa.CheckConstraint("file_size_bytes > 0", name="ck_submission_pack_size"),
        sa.CheckConstraint("sha256 ~ '^[0-9a-f]{64}$'", name="ck_submission_pack_sha256"),
        sa.CheckConstraint("basis_hash ~ '^[0-9a-f]{64}$'", name="ck_submission_pack_basis_hash"),
        sa.CheckConstraint(f"state IN ({_in(_PACK_STATES)})", name="ck_submission_pack_state"),
        sa.CheckConstraint(
            "(state = 'not_signed_off') = (sign_off_gate_id IS NULL)",
            name="ck_submission_pack_sign_off",
        ),
    )


def downgrade() -> None:
    # Counts only in the message: no id, no key.
    bind = op.get_bind()
    packs = bind.execute(sa.text("SELECT count(*) FROM submission_packs")).scalar_one()
    builds = bind.execute(
        sa.text("SELECT count(*) FROM async_operations WHERE kind = :kind"),
        {"kind": _NEW_KIND},
    ).scalar_one()
    if packs or builds:
        raise RuntimeError(
            "refusing to downgrade 063_submission_packs: "
            f"{packs} submission pack(s) and {builds} operation(s) of kind "
            f"{_NEW_KIND} exist. Neither fits the schema before 063, and deleting "
            "them here would drop history and leave stored zips that no row names."
        )

    op.drop_table("submission_packs")
    op.drop_constraint("ck_async_operation_kind", "async_operations", type_="check")
    op.create_check_constraint(
        "ck_async_operation_kind", "async_operations", f"kind IN ({_in(_KINDS_BEFORE)})"
    )
