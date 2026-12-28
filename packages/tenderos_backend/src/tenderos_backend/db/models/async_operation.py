import uuid
from datetime import datetime

from sqlalchemy import TIMESTAMP, CheckConstraint, ForeignKey, Index, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from tenderos_backend.db.models.base import Base, CreatedAtMixin, UUIDPrimaryKeyMixin

# The kinds of work that run as an async operation instead of inside an
# HTTP request (Phase 4: no LLM call inside a request). Stage 1 converted
# redteam_run, Stage 2 proposal_generation and commercial_validation.
#
# PR 56 (migration 058): two kinds that act on one row of the bid, named by
# target_id: compliance_check on a requirement, reanalysis_rerun on a
# knowledge item. The bid-wide kinds act on the whole bid and have no target
# (ck_async_operation_target holds both rules).
#
# PR 61 (migration 063): submission_pack builds the bid's submission pack,
# one zip, so it is bid-wide: one active per bid by uq_async_operation_active,
# whose two null targets conflict (NULLS NOT DISTINCT).
#
# PR 63 (migration 064): claim_regrounding grounds the bid's claims citing
# requirements again after a compliance answer changes. A write creates or
# joins it in its own transaction (domain/services/claim_regrounding.py);
# nobody asks for it except through the Check again route.
#
# Migration 066: requirement_check checks one requirement against its page
# again. Its target is the requirement.
BID_WIDE_OPERATION_KINDS = (
    "redteam_run",
    "proposal_generation",
    "commercial_validation",
    "submission_pack",
    "claim_regrounding",
)
TARGETED_OPERATION_KINDS = ("compliance_check", "reanalysis_rerun", "requirement_check")
OPERATION_KINDS = BID_WIDE_OPERATION_KINDS + TARGETED_OPERATION_KINDS
OPERATION_STATUSES = ("queued", "running", "succeeded", "failed")
ACTIVE_STATUSES = ("queued", "running")
# The partial unique index's predicate, as literal SQL. create_queued's
# ON CONFLICT names the same text: Postgres matches a conflict target to a
# partial index only when it can prove the target's WHERE implies the
# index's, which it cannot do with bound parameters.
ACTIVE_PREDICATE_SQL = "status IN ('queued','running')"
# The columns of that index, in its order. create_queued's ON CONFLICT names
# these too, so the index and its conflict target are one list.
ACTIVE_KEY_COLUMNS = ("tender_id", "kind", "target_id")


def _sql_list(values: tuple[str, ...]) -> str:
    return ",".join(f"'{value}'" for value in values)


class AsyncOperation(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    """One request for long-running work on a tender, and its progress.

    queued (requested, waiting for the worker) -> running (claimed by one
    worker, which holds the lease until locked_until) -> succeeded | failed.
    The results themselves live in the feature's own tables (red-team
    findings, proposal sections, pricing findings); this row only tracks
    state, so the API, the worker claim and the UI can treat every kind the
    same way.
    """

    __tablename__ = "async_operations"
    __table_args__ = (
        CheckConstraint(
            f"kind IN ({_sql_list(OPERATION_KINDS)})",
            name="ck_async_operation_kind",
        ),
        CheckConstraint(
            "status IN ('queued','running','succeeded','failed')",
            name="ck_async_operation_status",
        ),
        # PR 56: a targeted kind names its row, a bid-wide kind names none.
        CheckConstraint(
            f"(kind IN ({_sql_list(TARGETED_OPERATION_KINDS)})) = (target_id IS NOT NULL)",
            name="ck_async_operation_target",
        ),
        # At most one active operation of a kind per tender and target: a
        # second request while one is queued or running gets the existing
        # one. NULLS NOT DISTINCT (PR 56) makes two rows with no target
        # conflict, so a bid-wide kind keeps one active per tender; without
        # it Postgres treats two nulls as different and both go in
        # (measured, migration 058's docstring).
        Index(
            "uq_async_operation_active",
            *ACTIVE_KEY_COLUMNS,
            unique=True,
            postgresql_where=text(ACTIVE_PREDICATE_SQL),
            postgresql_nulls_not_distinct=True,
        ),
        # PR 56: the daily cap's count and the list read of a bid's
        # operations of a kind.
        Index("idx_async_operations_tender_kind_created", "tender_id", "kind", "created_at"),
    )

    organization_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False
    )
    tender_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenders.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(nullable=False)
    # PR 56: the requirement a compliance_check or a requirement_check is
    # for, or the knowledge item a reanalysis_rerun is for; null for a
    # bid-wide kind. No foreign key on purpose, as for
    # reanalysis_claims.knowledge_item_id: a merge or split
    # can delete the requirement, and a person the item, while the operation
    # is queued, and this row must neither block that nor vanish with it.
    target_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    status: Mapped[str] = mapped_column(nullable=False)
    requested_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    # Safe, user-facing failure details only (a code such as LLM_TIMEOUT and
    # a generic message), never exception text or internals.
    error_code: Mapped[str | None] = mapped_column(nullable=True)
    error_message: Mapped[str | None] = mapped_column(nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    # The running worker's lease (job timeout + 60 s, set at claim from the
    # database clock) and its claim token: only the holder can finish the
    # operation, and the reaper fails one whose lease has lapsed.
    locked_until: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    claim_token: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
