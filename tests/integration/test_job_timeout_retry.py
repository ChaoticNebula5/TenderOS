"""Plan item 123a (the user's addition, option a): a requirement extraction
that RQ's job timeout killed is retried like a provider failure, since its
re-run resumes from the adapter's answer cache and every write it makes is
safe to repeat (orchestration/retry.py RESUMABLE_AFTER_JOB_TIMEOUT). Any
other task a timeout kills still fails its run, as before.

jobs/workflow.py: _run_sync's recovery calls _retry_after_job_timeout, which
finds the killed task (still running, or failed by its node's own except
block with the timeout's class name), marks a running one failed, and hands
it to _handle_graph_failure with JobTimedOutError. The three workflow jobs
pass a JobTimeoutException that lands in their own code to that recovery,
not to their retry.

Real Postgres and Redis; no model call.
"""

import asyncio
import contextlib
import uuid

import pytest
from redis import Redis
from rq import Queue
from rq.timeouts import JobTimeoutException
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.session import engine, get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services.workflow_service import (
    resume_job_id,
    retry_job_id,
    start_job_id,
)
from tenderos_worker.jobs import workflow as workflow_jobs
from tenderos_worker.settings import settings


async def _run_with_task(name: str, task_type: str, *, failed_by: str | None = None):
    """A running run under its start job, with one task of `task_type`:
    running, or (failed_by) already failed with that error code."""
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
            run.id, f"{task_type}:{run.id}", task_type, "agent", 10, {}
        )
        assert await uow.workflow.mark_task_running(task.id)
        if failed_by is not None:
            assert await uow.workflow.mark_task_failed(task.id, failed_by)
        run.status = "running"
        run.current_job_id = start_job_id(run.id)
        await uow.commit()
        return run.id, task.id


async def _state(run_id: uuid.UUID, task_id: uuid.UUID):
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
        (task,) = [t for t in await uow.workflow.list_tasks(run_id) if t.id == task_id]
    assert run is not None
    return run, task


def _scheduled(run_id: uuid.UUID) -> list[str]:
    connection = Redis.from_url(settings.redis_url)
    try:
        queue = Queue("workflow", connection=connection)
        return [
            job_id
            for job_id in queue.scheduled_job_registry.get_job_ids()
            if job_id.startswith(f"retry_{run_id}_")
        ]
    finally:
        connection.close()


@pytest.mark.asyncio
async def test_a_killed_extraction_still_running_is_failed_once_and_retried():
    run_id, task_id = await _run_with_task("KilledRunning", "requirement_extraction")

    assert await workflow_jobs._retry_after_job_timeout(run_id, start_job_id(run_id))

    run, task = await _state(run_id, task_id)
    assert (task.status, task.error_code, task.attempt_count) == (
        "failed",
        workflow_jobs.JOB_TIMEOUT_TASK_ERROR,
        1,
    )
    assert task.retry_due_at is not None
    assert (run.status, run.current_job_id, run.retry_count) == (
        "running",
        retry_job_id(run_id, 1),
        1,
    )
    assert _scheduled(run_id) == [retry_job_id(run_id, 1)]


@pytest.mark.asyncio
async def test_a_killed_extraction_its_node_already_failed_is_retried():
    """The timeout landed in the node's own code: its except block marked
    the task failed with the class name, and the job passed the exception
    on to the recovery."""
    run_id, task_id = await _run_with_task(
        "KilledInNode", "requirement_extraction", failed_by=workflow_jobs.JOB_TIMEOUT_TASK_ERROR
    )

    assert await workflow_jobs._retry_after_job_timeout(run_id, start_job_id(run_id))

    _run, task = await _state(run_id, task_id)
    assert task.attempt_count == 1, "the node counted the attempt; the recovery did not again"
    assert _scheduled(run_id) == [retry_job_id(run_id, 1)]


@pytest.mark.asyncio
@pytest.mark.parametrize("failed_by", [None, workflow_jobs.JOB_TIMEOUT_TASK_ERROR])
async def test_any_other_killed_task_is_not_retried_and_nothing_is_written(failed_by):
    run_id, task_id = await _run_with_task(
        f"KilledOther-{failed_by}", "compliance_analysis", failed_by=failed_by
    )
    _run, before = await _state(run_id, task_id)

    assert not await workflow_jobs._retry_after_job_timeout(run_id, start_job_id(run_id))

    run, task = await _state(run_id, task_id)
    assert (task.status, task.attempt_count, task.retry_due_at) == (
        before.status,
        before.attempt_count,
        None,
    )
    assert (run.status, run.retry_count) == ("running", 0)
    assert _scheduled(run_id) == []


@pytest.mark.asyncio
async def test_a_kill_with_no_task_running_and_an_earlier_other_failure_is_not_retried():
    """Nothing was running, and the latest failure is not this kill (a
    provider failure whose retry is the job RQ killed between nodes): no
    retry from here."""
    run_id, task_id = await _run_with_task(
        "KilledBetweenNodes", "requirement_extraction", failed_by="RateLimitedError"
    )

    assert not await workflow_jobs._retry_after_job_timeout(run_id, start_job_id(run_id))

    assert _scheduled(run_id) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("entry", ["run", "retry"])
async def test_a_timeout_in_a_jobs_own_code_goes_to_the_recovery_not_its_retry(monkeypatch, entry):
    """run_workflow and retry_workflow_run (and resume_workflow, the same
    clause, not driven here: it needs a paused graph) re-raise a
    JobTimeoutException at once. Taken by their `except Exception`, it was
    classified as an unknown error and given a 15 s retry, which the
    recovery's run failure then overrode."""
    run_id, _task_id = await _run_with_task(
        f"TimeoutInJob-{entry}",
        "requirement_extraction",
        failed_by=workflow_jobs.JOB_TIMEOUT_TASK_ERROR,
    )
    own_job = start_job_id(run_id) if entry == "run" else retry_job_id(run_id, 0)
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
        assert run is not None
        if entry == "run":
            # run_workflow claims a queued run as it starts.
            run.status = "queued"
            run.current_job_id = None
        else:
            run.current_job_id = own_job
        await uow.commit()

    @contextlib.asynccontextmanager
    async def no_checkpointer():
        yield None

    class _Graph:
        async def ainvoke(self, _input, _config):
            raise JobTimeoutException("Task exceeded maximum timeout value (1800 seconds)")

    monkeypatch.setattr(workflow_jobs, "get_checkpointer", no_checkpointer)
    monkeypatch.setattr(workflow_jobs, "build_graph", lambda _checkpointer: _Graph())

    with pytest.raises(JobTimeoutException):
        if entry == "run":
            await workflow_jobs.run_workflow(str(run_id))
        else:
            await workflow_jobs.retry_workflow_run(str(run_id), 0)

    run, _task = await _state(run_id, _task_id)
    assert (run.status, run.retry_count, run.current_job_id) == ("running", 0, own_job)
    assert _scheduled(run_id) == []


def test_each_job_entry_hands_the_recovery_its_own_job_id(monkeypatch):
    """The retry's reservation checks the run is still running under the
    killed job, so each entry point passes its own RQ id: the start job's,
    the resume job's, the retry's."""
    seen: list[tuple[uuid.UUID, str | None]] = []

    def capture(coro, run_id, job_id=None):
        coro.close()
        seen.append((run_id, job_id))

    monkeypatch.setattr(workflow_jobs, "_run_sync", capture)
    run_id, gate_id = uuid.uuid4(), uuid.uuid4()

    workflow_jobs.run_workflow_job(str(run_id))
    workflow_jobs.resume_workflow_job(str(run_id), str(gate_id))
    workflow_jobs.retry_workflow_run_job(str(run_id), 3)
    workflow_jobs.retry_workflow_run_job(str(run_id))

    assert seen == [
        (run_id, start_job_id(run_id)),
        (run_id, resume_job_id(run_id, gate_id)),
        (run_id, retry_job_id(run_id, 3)),
        (run_id, None),
    ]


# Sync, like test_workflow_timeout_handling.py's _run_sync tests: _run_sync
# owns its asyncio.run(), so it cannot run inside pytest-asyncio's loop.


def _reset_engine_for_new_loop() -> None:
    asyncio.run(engine.dispose())


def test_run_sync_retries_a_killed_extraction_instead_of_failing_the_run():
    _reset_engine_for_new_loop()
    run_id, task_id = asyncio.run(_run_with_task("RunSyncKilled", "requirement_extraction"))
    _reset_engine_for_new_loop()

    async def _killed() -> None:
        raise JobTimeoutException("Task exceeded maximum timeout value (1800 seconds)")

    with pytest.raises(JobTimeoutException):
        workflow_jobs._run_sync(_killed(), run_id, start_job_id(run_id))
    _reset_engine_for_new_loop()

    run, task = asyncio.run(_state(run_id, task_id))
    _reset_engine_for_new_loop()
    assert (run.status, run.error_code, run.current_job_id) == (
        "running",
        None,
        retry_job_id(run_id, 1),
    )
    assert task.status == "failed"
    assert _scheduled(run_id) == [retry_job_id(run_id, 1)]


def test_run_sync_still_fails_the_run_when_another_task_was_killed():
    _reset_engine_for_new_loop()
    run_id, task_id = asyncio.run(_run_with_task("RunSyncKilledOther", "proposal_drafting"))
    _reset_engine_for_new_loop()

    async def _killed() -> None:
        raise JobTimeoutException("Task exceeded maximum timeout value (1800 seconds)")

    with pytest.raises(JobTimeoutException):
        workflow_jobs._run_sync(_killed(), run_id, start_job_id(run_id))
    _reset_engine_for_new_loop()

    run, task = asyncio.run(_state(run_id, task_id))
    _reset_engine_for_new_loop()
    assert (run.status, run.error_code) == ("failed", "JOB_TIMEOUT")
    assert task.status == "skipped"
    assert _scheduled(run_id) == []
