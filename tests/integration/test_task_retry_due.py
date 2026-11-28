"""Plan item 123a (user, Q7 as changed): workflow_tasks.retry_due_at, when a
failed task's scheduled retry is due (migration 049).

- written when the retry is scheduled (jobs/workflow.py _handle_graph_failure,
  in the transaction that reserves it and records its job);
- cleared when that retry starts (retry_workflow_run, before the graph runs);
- cleared when the run ends while the retry waits (a graph failure, a
  cancel, the reaper, a job timeout: every write that ends a run goes
  through WorkflowRepository._skip_unfinished_tasks).

Real Postgres and Redis; no model call (the graph is a stand-in where one
would run).
"""

import contextlib
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select
from tenderos_backend.agents.llm.client import RateLimitedError
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.workflow import WorkflowTask
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import EVENT_WORKFLOW_RUN_STATUS_CHANGED
from tenderos_backend.domain.services.workflow_service import (
    mark_run_failed_on_timeout,
    retry_job_id,
    start_job_id,
    sync_run_status,
)
from tenderos_worker.jobs import workflow as workflow_jobs

pytestmark = pytest.mark.asyncio


async def _failed_task_of_a_running_run(name: str) -> tuple[uuid.UUID, uuid.UUID]:
    async with get_session() as session:
        org = Organization(name=f"{name} Org")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name=f"{name} Tender")
        session.add(tender)
        await session.commit()
        tender_id = tender.id
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(tender_id, "v1", {})
        task = await uow.workflow.create_task(
            run.id, "requirement_extraction", "requirement_extraction", "requirements", 10, {}
        )
        assert await uow.workflow.mark_task_running(task.id)
        assert await uow.workflow.mark_task_failed(task.id, "RateLimitedError")
        run.status = "running"
        run.current_job_id = start_job_id(run.id)
        await uow.commit()
        return run.id, task.id


async def _retry_due(task_id: uuid.UUID) -> datetime | None:
    async with UnitOfWork() as uow:
        task = await uow.session.get(WorkflowTask, task_id)
    assert task is not None
    return task.retry_due_at


async def _schedule(run_id: uuid.UUID) -> None:
    assert await workflow_jobs._handle_graph_failure(
        run_id, RateLimitedError("429", retry_after_seconds=0.0), start_job_id(run_id)
    )


async def _run_status_events(run_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        return (
            await uow.session.execute(
                select(func.count()).where(
                    OutboxEvent.aggregate_id == run_id,
                    OutboxEvent.event_type == EVENT_WORKFLOW_RUN_STATUS_CHANGED,
                )
            )
        ).scalar_one()


async def test_scheduling_a_retry_writes_when_it_is_due():
    """And the run's status event with it, so an open page reads the tasks
    again and shows Retrying (the task's failure event came before it)."""
    run_id, task_id = await _failed_task_of_a_running_run("RetryDueSet")
    events_before = await _run_status_events(run_id)
    before = datetime.now(UTC)

    await _schedule(run_id)

    due = await _retry_due(task_id)
    assert due is not None
    # Attempt 1 waits the task backoff, 60 s (the 0 s ask is floored).
    assert before + timedelta(seconds=60) <= due <= datetime.now(UTC) + timedelta(seconds=60)
    assert await _run_status_events(run_id) == events_before + 1


async def test_no_retry_scheduled_writes_nothing():
    run_id, task_id = await _failed_task_of_a_running_run("RetryDueNone")
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
        assert run is not None
        run.current_job_id = retry_job_id(run_id, 9)  # another job is current
        await uow.commit()

    assert not await workflow_jobs._handle_graph_failure(
        run_id, RateLimitedError("429", retry_after_seconds=0.0), start_job_id(run_id)
    )

    assert await _retry_due(task_id) is None


async def test_the_retry_clears_it_as_it_starts(monkeypatch):
    run_id, task_id = await _failed_task_of_a_running_run("RetryDueCleared")
    await _schedule(run_id)
    seen_by_the_graph: list[datetime | None] = []

    @contextlib.asynccontextmanager
    async def no_checkpointer():
        yield None

    class _Graph:
        async def ainvoke(self, _input, _config):
            seen_by_the_graph.append(await _retry_due(task_id))

    monkeypatch.setattr(workflow_jobs, "get_checkpointer", no_checkpointer)
    monkeypatch.setattr(workflow_jobs, "build_graph", lambda _checkpointer: _Graph())

    await workflow_jobs.retry_workflow_run(str(run_id), 1)

    assert seen_by_the_graph == [None]
    assert await _retry_due(task_id) is None


async def _end_by_failure(run_id: uuid.UUID) -> None:
    await sync_run_status(run_id, "failed")


async def _end_by_cancel(run_id: uuid.UUID) -> None:
    async with UnitOfWork() as uow:
        assert await uow.workflow.update_run_status(run_id, "cancelled")
        await uow.commit()


async def _end_by_reaper(run_id: uuid.UUID) -> None:
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
        assert run is not None
        assert await uow.workflow.fail_lost_run(
            run_id, "running", run.current_job_id, "WORKER_LOST"
        )
        await uow.commit()


async def _end_by_job_timeout(run_id: uuid.UUID) -> None:
    await mark_run_failed_on_timeout(run_id)


@pytest.mark.parametrize(
    "end",
    [_end_by_failure, _end_by_cancel, _end_by_reaper, _end_by_job_timeout],
    ids=["failed", "cancelled", "reaped", "job_timeout"],
)
async def test_the_run_ending_while_the_retry_waits_clears_it(end):
    run_id, task_id = await _failed_task_of_a_running_run(f"RetryDueRunEnds-{end.__name__}")
    await _schedule(run_id)
    assert await _retry_due(task_id) is not None

    await end(run_id)

    assert await _retry_due(task_id) is None
