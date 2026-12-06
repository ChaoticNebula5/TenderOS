import uuid
from datetime import timedelta

from sqlalchemy import and_, delete, exists, func, select, tuple_, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from tenderos_backend.core.log_context import current_log_context
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.models.workflow import ApprovalGate, WorkflowRun
from tenderos_backend.domain.events.outbox_events import (
    AGGREGATE_APPROVAL_GATE,
    EVENT_GATE_DECISION_RECORDED,
)

# Phase 4 blocker 3: every time this repository compares or writes is the
# database's own now(). available_at is stamped by Postgres on insert
# (server_default=func.now(), db/models/outbox.py), so comparing it with the
# dispatcher host's clock made an event invisible for as long as the
# database clock ran ahead (the clock-skew mechanism KNOWN_LIMITATIONS.md
# records for the test_outbox_dispatcher.py flake). Postgres now() is the
# start time of the current transaction.


class OutboxRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create(
        self,
        aggregate_type: str,
        aggregate_id: uuid.UUID,
        event_type: str,
        payload: dict,
        idempotency_key: str,
    ) -> OutboxEvent:
        """PR 30: the event records the current log context's request id
        (core/log_context.py), so its job's lines carry the request's id.
        Read from the context, not passed by the 23 callers: it is a log
        correlation id, bound once per request by the api's middleware (and
        per job by the worker, so a job's follow-up events keep it), and a
        missing one costs a log join, never data. None outside a request."""
        event = OutboxEvent(
            aggregate_type=aggregate_type,
            aggregate_id=aggregate_id,
            event_type=event_type,
            payload=payload,
            idempotency_key=idempotency_key,
            request_id=current_log_context().get("request_id"),
        )
        self._session.add(event)
        await self._session.flush()
        return event

    async def create_if_absent(
        self,
        aggregate_type: str,
        aggregate_id: uuid.UUID,
        event_type: str,
        payload: dict,
        idempotency_key: str,
    ) -> bool:
        """PR 56: create, or nothing when an event with this idempotency key
        exists (INSERT ... ON CONFLICT DO NOTHING on the key's unique index).
        Returns whether a row was written.

        For a writer that may legitimately run twice for one key and must
        not fail the second time: the reanalysis job's ComplianceChanged and
        ProposalChanged events, which a delivery that takes over a lapsed
        claim writes again. With create, the repeat was an IntegrityError
        that rolled back the transaction it shared (a regrounding) and was
        logged as a failed evaluation.

        The first event's payload stands and the second's is dropped, so a
        consumer of an event written this way must read the current rows by
        the ids in the payload, never act on the payload's values."""
        result = await self._session.execute(
            pg_insert(OutboxEvent)
            .values(
                aggregate_type=aggregate_type,
                aggregate_id=aggregate_id,
                event_type=event_type,
                payload=payload,
                idempotency_key=idempotency_key,
                request_id=current_log_context().get("request_id"),
            )
            .on_conflict_do_nothing(index_elements=[OutboxEvent.idempotency_key])
            .returning(OutboxEvent.id)
        )
        return result.scalar_one_or_none() is not None

    async def get(self, event_id: uuid.UUID) -> OutboxEvent | None:
        return await self._session.get(OutboxEvent, event_id)

    async def get_pending(self, max_attempts: int, limit: int = 50) -> list[OutboxEvent]:
        result = await self._session.execute(
            select(OutboxEvent)
            .where(
                OutboxEvent.status.in_(["pending", "failed"]),
                OutboxEvent.available_at <= func.now(),
                OutboxEvent.attempt_count < max_attempts,
            )
            .order_by(OutboxEvent.available_at)
            .limit(limit)
        )
        return list(result.scalars().all())

    async def claim_by_id(self, event_id: uuid.UUID, max_attempts: int) -> OutboxEvent | None:
        """Major finding #22's real fix: SELECT ... FOR UPDATE SKIP LOCKED
        for one SPECIFIC event, not "whatever's next" - real DB-level
        mutual exclusion between concurrent dispatcher instances. A second
        dispatcher's own identical call for the SAME id, running
        concurrently, skips it (returns None) rather than also reading and
        double-dispatching it; a call for a DIFFERENT id proceeds normally,
        genuinely concurrent, not serialized against unrelated rows.

        By id, not "claim whatever's next" (an earlier version of this
        fix did that, via ORDER BY ... LIMIT 1 FOR UPDATE SKIP LOCKED
        called in a loop) - caught by this fix's own concurrency test
        actually running, not assumed: outbox_dispatcher.py's own commit
        happens per-event, inside the same transaction that claims the
        row, so the row's own backoff `available_at` (as little as 1s for
        a first retry) can already be back in the past by the time a
        "claim whatever's next" loop cycles back around within the SAME
        _dispatch_once() call - re-claiming and re-attempting an event
        several times in one invocation instead of once, exactly the
        "sequential retry tested, genuine concurrency untested" standing
        pattern's own inverse failure mode (a fix for concurrency that
        broke a already-correct sequential/backoff guarantee). Claiming a
        FIXED candidate list (built once per _dispatch_once() call, via
        get_pending's own plain read) by id instead means each event is
        attempted at most once per invocation, matching this file's own
        pre-fix behavior exactly, while FOR UPDATE SKIP LOCKED still gives
        the real cross-dispatcher protection that behavior never had.
        """
        result = await self._session.execute(
            select(OutboxEvent)
            .where(
                OutboxEvent.id == event_id,
                OutboxEvent.status.in_(["pending", "failed"]),
                OutboxEvent.available_at <= func.now(),
                OutboxEvent.attempt_count < max_attempts,
            )
            .with_for_update(skip_locked=True)
        )
        return result.scalar_one_or_none()

    async def mark_dispatched(self, event_id: uuid.UUID) -> None:
        result = await self._session.execute(
            update(OutboxEvent)
            .where(OutboxEvent.id == event_id)
            .values(status="dispatched", dispatched_at=func.now())
            .returning(OutboxEvent.id)
            .execution_options(synchronize_session=False)
        )
        if result.scalar_one_or_none() is None:
            raise ValueError(f"OutboxEvent {event_id} not found")

    async def mark_retry(self, event_id: uuid.UUID, delay: timedelta) -> None:
        """Count one failed attempt and make the event eligible again after
        `delay`, measured from the database's now(). The event stays
        'pending': since Phase 4 blocker 3, 'failed' means out of attempts
        (mark_failed), not "failed once, will retry"."""
        result = await self._session.execute(
            update(OutboxEvent)
            .where(OutboxEvent.id == event_id)
            .values(
                status="pending",
                attempt_count=OutboxEvent.attempt_count + 1,
                available_at=func.now() + delay,
            )
            .returning(OutboxEvent.id)
            .execution_options(synchronize_session=False)
        )
        if result.scalar_one_or_none() is None:
            raise ValueError(f"OutboxEvent {event_id} not found")

    async def list_failed(self, limit: int) -> list[OutboxEvent]:
        """The dead-lettered events, oldest first (plan item 20's --list)."""
        result = await self._session.execute(
            select(OutboxEvent)
            .where(OutboxEvent.status == "failed")
            .order_by(OutboxEvent.created_at)
            .limit(limit)
        )
        return list(result.scalars().all())

    async def reset_failed(self, event_id: uuid.UUID) -> bool:
        """Plan item 20 (decision 0034): put a dead-lettered event back for
        the dispatcher, with a fresh attempt budget, eligible now. One
        conditional UPDATE: it matches only while the event is still
        'failed', so of two operators re-driving the same event, one resets
        it and the other matches nothing. Returns whether it was reset."""
        result = await self._session.execute(
            update(OutboxEvent)
            .where(OutboxEvent.id == event_id, OutboxEvent.status == "failed")
            .values(status="pending", attempt_count=0, available_at=func.now())
            .returning(OutboxEvent.id)
            .execution_options(synchronize_session=False)
        )
        return result.scalar_one_or_none() is not None

    async def delete_old_dispatched(self, older_than: timedelta, batch_size: int) -> int:
        """Plan item 55 (decision 0082): delete at most batch_size dispatched
        events whose dispatched_at is more than older_than ago (database
        clock), oldest first, and return how many were deleted.

        Kept whatever its age: the gate decision for the gate a
        waiting_for_human run is at now, its newest gate. run_reaper's gate
        backstop (WorkflowRepository.list_waiting_runs_with_a_decided_gate)
        reads that one row for as long as the run waits, with no age limit,
        and no other gate's: "newest" here is the backstop's own order,
        requested_at then id, so the two cannot disagree (the retention test
        checks them against each other). A decision for a gate the run has
        already passed goes like any other row (observed 2026-11-11: all 366
        rows the first rule kept on the dev data were such). Every other
        reader of dispatched rows needs them for at most 6 hours (the queued
        reapers' caps). Pending events and dead letters are never touched
        here (delete_old_dead_letters takes those).
        """
        newer_gate = aliased(ApprovalGate)
        current_gate_of_waiting_run = exists(
            select(ApprovalGate.id)
            .join(WorkflowRun, WorkflowRun.id == ApprovalGate.workflow_run_id)
            .where(
                ApprovalGate.id == OutboxEvent.aggregate_id,
                WorkflowRun.status == "waiting_for_human",
                ~exists(
                    select(newer_gate.id).where(
                        newer_gate.workflow_run_id == ApprovalGate.workflow_run_id,
                        tuple_(newer_gate.requested_at, newer_gate.id)
                        > tuple_(ApprovalGate.requested_at, ApprovalGate.id),
                    )
                ),
            )
        )
        batch = self._batch(
            "old_dispatched",
            OutboxEvent.dispatched_at,
            batch_size,
            OutboxEvent.status == "dispatched",
            OutboxEvent.dispatched_at < func.now() - older_than,
            ~and_(
                OutboxEvent.aggregate_type == AGGREGATE_APPROVAL_GATE,
                OutboxEvent.event_type == EVENT_GATE_DECISION_RECORDED,
                current_gate_of_waiting_run,
            ),
        )
        return await self._delete(batch)

    async def delete_old_dead_letters(self, older_than: timedelta, batch_size: int) -> int:
        """Plan item 55 (decision 0082): delete at most batch_size dead
        letters (status 'failed') whose last scheduled attempt (available_at:
        mark_retry and reset_failed set it, mark_failed leaves it) is more
        than older_than ago, oldest first, and return how many were deleted.
        Until then the re-drive tool (plan item 20) can still list and
        re-drive them."""
        batch = self._batch(
            "old_dead_letters",
            OutboxEvent.available_at,
            batch_size,
            OutboxEvent.status == "failed",
            OutboxEvent.available_at < func.now() - older_than,
        )
        return await self._delete(batch)

    @staticmethod
    def _batch(name: str, oldest_first, batch_size: int, *conditions):
        """The rows one batch deletes: the same bounded, SKIP LOCKED,
        MATERIALIZED-CTE shape as IdempotencyRepository.delete_expired (its
        comment records why the CTE must be materialized: the subquery form
        deleted more than one batch). SKIP LOCKED lets the cleanup pass over
        a row a re-drive or the dispatcher holds."""
        if batch_size < 1:
            raise ValueError("batch_size must be at least 1")
        return (
            select(OutboxEvent.id)
            .where(*conditions)
            .order_by(oldest_first)
            .limit(batch_size)
            .with_for_update(skip_locked=True, of=OutboxEvent)
            .cte(name)
            .prefix_with("MATERIALIZED")
        )

    async def _delete(self, batch) -> int:
        result = await self._session.execute(
            delete(OutboxEvent)
            .where(OutboxEvent.id.in_(select(batch.c.id)))
            .returning(OutboxEvent.id)
            .execution_options(synchronize_session=False)
        )
        return len(result.scalars().all())

    async def mark_failed(self, event_id: uuid.UUID) -> None:
        """Count the last attempt and mark the event 'failed': the dead-letter
        state. get_pending never selects it again (its attempt_count has
        reached the limit); only a manual re-drive can deliver it."""
        result = await self._session.execute(
            update(OutboxEvent)
            .where(OutboxEvent.id == event_id)
            .values(status="failed", attempt_count=OutboxEvent.attempt_count + 1)
            .returning(OutboxEvent.id)
            .execution_options(synchronize_session=False)
        )
        if result.scalar_one_or_none() is None:
            raise ValueError(f"OutboxEvent {event_id} not found")
