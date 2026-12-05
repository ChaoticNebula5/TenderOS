import uuid
from datetime import datetime

from sqlalchemy import (
    TIMESTAMP,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from tenderos_backend.db.models.base import Base, CreatedAtMixin, UUIDPrimaryKeyMixin

# Why a claim failed (PR 56): a closed set, held by
# ck_reanalysis_claim_error_code and copied by migration 058. Above the
# class because its constraint is built from the tuple.
# - EVALUATION_FAILED: some affected requirement or claim could not be
#   worked out again.
# - GRAPH_STALE: the bid kept changing through every impact preview.
# - INTERNAL_ERROR: anything unexpected; the exception's class name is in
#   the worker's log, never here.
# - WORKER_LOST: the reaper ended it (reaped_rule says by which rule).
REANALYSIS_EVALUATION_FAILED = "EVALUATION_FAILED"
REANALYSIS_GRAPH_STALE = "GRAPH_STALE"
REANALYSIS_INTERNAL_ERROR = "INTERNAL_ERROR"
REANALYSIS_WORKER_LOST = "WORKER_LOST"
# Sorted.
REANALYSIS_FAILURE_CODES: tuple[str, ...] = (
    REANALYSIS_EVALUATION_FAILED,
    REANALYSIS_GRAPH_STALE,
    REANALYSIS_INTERNAL_ERROR,
    REANALYSIS_WORKER_LOST,
)


class ReanalysisClaim(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    """One delivery of a knowledge-selection reanalysis that has started
    (plan item 18, decision 0036; migration 023).

    The outbox delivers KnowledgeSelectionChanged at least once, and
    reanalyze_knowledge_selection_change makes paid compliance calls and
    bumps the tender's state_version, so a second delivery of the same
    change must do nothing. The job inserts this row before any work; the
    unique key makes a second insert for the same change find the first.
    A running claim whose lease lapsed can still be taken over by a second
    delivery of the same change.

    Plan item 124 (migration 047): a claim also ends failed, and then for
    good. The job fails its own claim when it cannot finish (reaped_rule
    null); the dispatcher's reaper fails the claim of a job RQ says will
    never finish, or whose lease lapsed (WORKER_LOST, reaped_rule the RQ
    verdict or "lease"). Readiness blocks a bid while an item's latest
    failed claim has no completed claim after it (reanalysis_not_applied).

    PR 56 (migration 058):
    - error_code is one of REANALYSIS_FAILURE_CODES, never an exception's
      class name (that goes to the log).
    - A failed change can be run again. The re-run is a new row with the
      same tender, item and state version and the next `attempt`; the failed
      row stays ended. The first delivery is attempt 1 (the column's
      default), and only a re-run carries the `operation_id` of the async
      operation that ran it.

    knowledge_item_id has no foreign key on purpose: the row records that a
    delivery ran, so deleting the item must neither be blocked by it nor
    remove it (which would let a late duplicate run again).
    """

    __tablename__ = "reanalysis_claims"
    __table_args__ = (
        # PR 56: attempt is the key's fourth column. The name is unchanged,
        # so the first delivery's ON CONFLICT ON CONSTRAINT still finds it.
        UniqueConstraint(
            "tender_id",
            "knowledge_item_id",
            "state_version",
            "attempt",
            name="uq_reanalysis_claim",
        ),
        CheckConstraint(
            "status IN ('running','completed','failed')", name="ck_reanalysis_claim_status"
        ),
        CheckConstraint(
            "(status = 'completed') = (completed_at IS NOT NULL)",
            name="ck_reanalysis_claim_completed_pair",
        ),
        CheckConstraint(
            "(status = 'failed') = (failed_at IS NOT NULL)",
            name="ck_reanalysis_claim_failed_at_pair",
        ),
        CheckConstraint(
            "(status = 'failed') = (error_code IS NOT NULL)",
            name="ck_reanalysis_claim_error_code_pair",
        ),
        CheckConstraint(
            "reaped_rule IS NULL OR status = 'failed'",
            name="ck_reanalysis_claim_reaped_rule_failed",
        ),
        # PR 56 (migration 058).
        CheckConstraint(
            "error_code IS NULL OR error_code IN ("
            + ", ".join(f"'{code}'" for code in REANALYSIS_FAILURE_CODES)
            + ")",
            name="ck_reanalysis_claim_error_code",
        ),
        CheckConstraint("attempt >= 1", name="ck_reanalysis_claim_attempt"),
        CheckConstraint(
            "operation_id IS NULL OR attempt > 1",
            name="ck_reanalysis_claim_operation_rerun",
        ),
        # The reaper's scan (plan item 124): running claims, oldest first.
        Index(
            "idx_reanalysis_claims_running",
            "created_at",
            postgresql_where=text("status = 'running'"),
        ),
        # PR 56: for the foreign key's own ON DELETE SET NULL, which
        # otherwise scans the table for each operation deleted.
        Index(
            "idx_reanalysis_claims_operation_id",
            "operation_id",
            postgresql_where=text("operation_id IS NOT NULL"),
        ),
    )

    tender_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenders.id", ondelete="CASCADE"), nullable=False
    )
    knowledge_item_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    state_version: Mapped[int] = mapped_column(Integer, nullable=False)
    # PR 56: 1 for the outbox's own delivery, 2 and up for a person's re-run.
    attempt: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    # PR 56: the async operation that ran this re-run; null on attempt 1.
    operation_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey(
            "async_operations.id", ondelete="SET NULL", name="fk_reanalysis_claims_operation_id"
        ),
        nullable=True,
    )
    status: Mapped[str] = mapped_column(nullable=False)
    # A fresh token per claim or takeover: only the holder of the current
    # token may mark the claim completed.
    claim_token: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    locked_until: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    failed_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    # One of REANALYSIS_FAILURE_CODES, on a failed claim only.
    error_code: Mapped[str | None] = mapped_column(nullable=True)
    reaped_rule: Mapped[str | None] = mapped_column(nullable=True)


# The reaper's own rule beside RQ's verdicts (domain/run_endings.py JOB_*).
REANALYSIS_RULE_LEASE = "lease"
REANALYSIS_CLAIM_STATUSES = ("running", "completed", "failed")
