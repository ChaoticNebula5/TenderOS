"""A run's gates are ordered by opened_seq (migration 065), the order they
opened in, and never by requested_at: that is the database's clock, and the
clock can step back, so a gate opened after another can carry an earlier
stamp.

Every reader that takes a run's newest gate is here, each on a run whose
second gate is stamped an hour before its first: the gates list, the Home
read, the re-drive tool, the run reaper and the outbox cleanup. The stamp is
set by the test; no test waits for a real clock step.

Real Postgres, and for the reaper real RQ on the test Redis
(_rq_registry.py, as test_run_reaper.py). Other tests leave runs and events
behind, so each test looks only at its own.
"""

import uuid
from dataclasses import dataclass
from datetime import timedelta

import pytest
from _helpers import register_org_and_tender
from _rq_registry import RqRegistry
from sqlalchemy import func, select, update
from sqlalchemy.exc import DBAPIError
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.models.workflow import RUN_DISPATCH_FAILED, ApprovalGate, WorkflowRun
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import (
    AGGREGATE_APPROVAL_GATE,
    EVENT_GATE_DECISION_RECORDED,
    gate_decision_recorded_idempotency_key,
    gate_decision_recorded_payload,
)
from tenderos_backend.domain.services import outbox_redrive, run_reaper
from tenderos_backend.domain.services.workflow_service import resume_job_id, retry_job_id
from tenderos_worker.jobs.ingestion import PARSER_VERSION
from tenderos_worker.outbox_dispatcher import MAX_ATTEMPTS, RunJobInspector

pytestmark = pytest.mark.asyncio

_EVERY_ROW = 10_000
_WEEK = timedelta(days=7)
_MONTH = timedelta(days=30)
_CONTEXT = outbox_redrive.RedriveContext(parser_version=PARSER_VERSION, max_attempts=MAX_ATTEMPTS)


@dataclass(frozen=True)
class Stepped:
    """A waiting run and its two gates in the order they opened. The second
    is stamped an hour before the first."""

    run: uuid.UUID
    first: uuid.UUID
    second: uuid.UUID


async def _stepped_run(second_status: str = "pending") -> Stepped:
    email = f"gate-order-{uuid.uuid4().hex[:8]}@example.com"
    _registered, tender = await register_org_and_tender(email, f"{email} org", f"{email} bid")
    first, second = uuid.uuid4(), uuid.uuid4()
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(tender.id, "v1", {})
        await uow.commit()
    for gate_id, gate_type, status in (
        (first, "requirement_review", "approved"),
        (second, "compliance_review", second_status),
    ):
        async with UnitOfWork() as uow:
            await uow.gates.create(
                gate_id, tender.id, run.id, f"{gate_type}:plan-1", gate_type, {"summary": {}}
            )
            if status != "pending":
                await uow.session.execute(
                    update(ApprovalGate)
                    .where(ApprovalGate.id == gate_id)
                    .values(
                        status=status,
                        decision_payload={"decision": "approve"},
                        decided_at=func.now(),
                    )
                )
            await uow.commit()
    async with UnitOfWork() as uow:
        opened_first = select(ApprovalGate.requested_at).where(ApprovalGate.id == first)
        await uow.session.execute(
            update(ApprovalGate)
            .where(ApprovalGate.id == second)
            .values(requested_at=opened_first.scalar_subquery() - timedelta(hours=1))
        )
        await uow.session.execute(
            update(WorkflowRun)
            .where(WorkflowRun.id == run.id)
            .values(status="waiting_for_human", current_job_id=f"opened-{run.id}")
        )
        await uow.commit()
    return Stepped(run.id, first, second)


async def _decision_event(run_id: uuid.UUID, gate_id: uuid.UUID, status: str) -> uuid.UUID:
    """The gate's GateDecisionRecorded: "dispatched" a month ago, or
    "failed" as a dead letter."""
    async with UnitOfWork() as uow:
        event = await uow.outbox.create(
            aggregate_type=AGGREGATE_APPROVAL_GATE,
            aggregate_id=gate_id,
            event_type=EVENT_GATE_DECISION_RECORDED,
            payload=gate_decision_recorded_payload(gate_id, run_id),
            idempotency_key=gate_decision_recorded_idempotency_key(gate_id),
        )
        event.status = status
        if status == "dispatched":
            event.dispatched_at = func.now() - _MONTH
        else:
            event.attempt_count = MAX_ATTEMPTS
        await uow.commit()
        return event.id


async def _set_current_job(run_id: uuid.UUID, job_id: str) -> None:
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(WorkflowRun).where(WorkflowRun.id == run_id).values(current_job_id=job_id)
        )
        await uow.commit()


async def _run_state(run_id: uuid.UUID) -> tuple[str, str | None]:
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
        assert run is not None
        return run.status, run.error_code


@pytest.fixture
def rq():
    jobs = RqRegistry()
    yield jobs
    jobs.cleanup()


async def _reap(rq: RqRegistry) -> dict:
    inspector = RunJobInspector(rq.connection)
    reaped = await run_reaper.reap_lost_runs(_EVERY_ROW, inspector.verdict)
    return {row.run_id: row for row in reaped}


# --- the lists ---------------------------------------------------------------


async def test_a_runs_gates_are_listed_in_the_order_they_opened():
    stepped = await _stepped_run()

    async with UnitOfWork() as uow:
        gates = await uow.gates.list_for_run(stepped.run)

    assert gates[1].requested_at < gates[0].requested_at, "the clock says the other way round"
    assert [gate.id for gate in gates] == [stepped.first, stepped.second]


async def test_the_home_read_gives_each_runs_gates_in_the_order_they_opened():
    one, other = await _stepped_run(), await _stepped_run()

    async with UnitOfWork() as uow:
        briefs = await uow.workflow.gate_briefs_for_runs([other.run, one.run])

    for stepped in (one, other):
        of_the_run = [brief.id for brief in briefs if brief.workflow_run_id == stepped.run]
        assert of_the_run == [stepped.first, stepped.second]


async def test_nothing_but_postgres_gives_a_gate_its_number():
    """On the models' own table, which the suite runs on: the migration test
    checks the migrated one."""
    stepped = await _stepped_run()

    async with UnitOfWork() as uow:
        with pytest.raises(DBAPIError, match="can only be updated to DEFAULT"):
            await uow.session.execute(
                update(ApprovalGate).where(ApprovalGate.id == stepped.second).values(opened_seq=1)
            )


# --- the re-drive tool -------------------------------------------------------


async def test_the_redrive_takes_the_newest_gates_decision_and_refuses_the_passed_ones():
    stepped = await _stepped_run(second_status="approved")
    passed = await _decision_event(stepped.run, stepped.first, "failed")
    waited_for = await _decision_event(stepped.run, stepped.second, "failed")

    # A dry run: it says what it would do, and leaves nothing to dispatch.
    refused, taken = await outbox_redrive.redrive(
        [passed, waited_for], _CONTEXT, apply=False, reason=None
    )

    assert refused.refused
    assert refused.line == (
        f"refused: run {stepped.run} is waiting at a later gate {stepped.second}"
    )
    assert not taken.refused, taken.line


# --- the run reaper ----------------------------------------------------------


async def test_a_run_waiting_at_its_newest_gate_is_not_reaped_for_an_older_ones_job(rq):
    """The resume from the first gate failed, its retry carried the run on
    to the second, and a person is reviewing that one. Were the first gate
    read as the newest, its failed job would end the run: the run's current
    job is the retry, so nothing else says the resume was followed."""
    stepped = await _stepped_run()
    await _decision_event(stepped.run, stepped.first, "dispatched")
    rq.failed(resume_job_id(stepped.run, stepped.first))
    await _set_current_job(stepped.run, retry_job_id(stepped.run, 1))

    assert stepped.run not in await _reap(rq)
    assert await _run_state(stepped.run) == ("waiting_for_human", None)


async def test_a_run_whose_newest_gates_resume_was_lost_is_reaped(rq):
    """The second gate is decided and RQ has no job for it. Were the first
    gate read as the newest, its resume is the run's current job, so the run
    would be taken for one already moved on, on every pass."""
    stepped = await _stepped_run(second_status="approved")
    await _decision_event(stepped.run, stepped.first, "dispatched")
    await _decision_event(stepped.run, stepped.second, "dispatched")
    await _set_current_job(stepped.run, resume_job_id(stepped.run, stepped.first))

    reaped = await _reap(rq)

    assert reaped[stepped.run].job_id == resume_job_id(stepped.run, stepped.second)
    assert await _run_state(stepped.run) == ("failed", RUN_DISPATCH_FAILED)


# --- the outbox cleanup ------------------------------------------------------


async def test_the_cleanup_keeps_the_newest_gates_decision_the_one_the_reaper_reads():
    stepped = await _stepped_run(second_status="approved")
    passed = await _decision_event(stepped.run, stepped.first, "dispatched")
    waited_for = await _decision_event(stepped.run, stepped.second, "dispatched")

    async with UnitOfWork() as uow:
        await uow.outbox.delete_old_dispatched(_WEEK, _EVERY_ROW)
        await uow.commit()

    async with UnitOfWork() as uow:
        kept = await uow.session.execute(
            select(OutboxEvent.id).where(OutboxEvent.id.in_([passed, waited_for]))
        )
        assert kept.scalars().all() == [waited_for]
        read = await uow.workflow.list_waiting_runs_with_a_decided_gate(_EVERY_ROW)
    assert [row.gate_id for row in read if row.run_id == stepped.run] == [stepped.second]
