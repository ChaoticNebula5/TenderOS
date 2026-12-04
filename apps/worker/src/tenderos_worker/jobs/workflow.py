import asyncio
import logging
import uuid
from collections.abc import Coroutine
from datetime import UTC, datetime, timedelta
from typing import Any

from langchain_core.runnables import RunnableConfig
from langgraph.types import Command
from redis import Redis
from rq import Queue
from rq.timeouts import JobTimeoutException
from tenderos_backend.core.log_context import job_meta
from tenderos_backend.db.session import engine
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import run_reaper
from tenderos_backend.domain.services.workflow_service import (
    RunNoLongerActiveError,
    claim_run_for_resume,
    claim_run_for_start,
    is_cancelled,
    mark_run_failed_on_timeout,
    resume_job_id,
    retry_job_id,
    start_job_id,
    sync_run_status,
)
from tenderos_backend.orchestration.checkpoint import get_checkpointer
from tenderos_backend.orchestration.graph import build_graph
from tenderos_backend.orchestration.retry import (
    RESUMABLE_AFTER_JOB_TIMEOUT,
    JobTimedOutError,
    classify_task_failure,
)
from tenderos_backend.orchestration.state import TenderState

from tenderos_worker.settings import settings

logger = logging.getLogger(__name__)


def _stop_quietly(exc: RunNoLongerActiveError) -> None:
    """Plan item 44: the run was completed, failed or cancelled while this
    job worked on it, and a status write or a gate was refused. That is the
    run's outcome, not this job's failure: one INFO line, and the job
    returns normally (no traceback, no RQ failure, no retry, no "failed"
    write)."""
    logger.info(
        "workflow run %s is no longer active; refused %s, job stopped", exc.run_id, exc.attempted
    )


# Every workflow-queue job's RQ timeout: run, resume, verification,
# knowledge import, reanalysis (outbox_dispatcher._QUEUE_TIMEOUTS_SECONDS
# reads this) and the scheduled retry below. One number, so the retry
# cannot drift from the rest again (plan item 44: it was enqueued with RQ's
# 180 s default).
WORKFLOW_JOB_TIMEOUT_SECONDS = 1800

# TenderState.retry_budget_remaining's own seed value (jobs/workflow.py's
# initial_state below), reused here as a constant ceiling - see
# _handle_graph_failure's own docstring for why the LIVE countdown lives in
# WorkflowRun.retry_count instead of that LangGraph-checkpointed field.
_RETRY_BUDGET_CEILING = 10
# Plan item 22: a scheduled retry outlasts the run cap by this much, so RQ's
# TTL can only ever drop a retry whose run the cap has already failed. It
# bounds an orphaned retry left in Redis (a run gone in a reset, a worker
# stopped for days), which the scheduler then skips at no cost. Age alone
# never makes a retry orphaned before that: while the run can still be
# waiting on it, it stays. A design number, not measured.
_RETRY_TTL_MARGIN = timedelta(hours=1)


def retry_job_ttl_seconds() -> int:
    """RQ's ttl for a scheduled retry: the run cap plus _RETRY_TTL_MARGIN."""
    return int((run_reaper.MAX_RUN_JOB_AGE + _RETRY_TTL_MARGIN).total_seconds())


async def _handle_graph_failure(run_id: uuid.UUID, exc: Exception, job_id: str | None) -> bool:
    """Shared by run_workflow/resume_workflow/retry_workflow_run's own
    except blocks - major finding #17's real fix (B16 Group 4/1). Returns
    True if a retry was scheduled (caller should NOT mark the run
    'failed' - it's expected to recover), False otherwise.

    Classifies the failure (orchestration/retry.py::classify_task_failure)
    against the most recently failed WorkflowTask for this run - the one
    whose own `except Exception: mark_task_failed(...); raise` put it
    there right before this exception reached here - and this run's own
    retry_count/ceiling.

    If retryable, schedules a NEW RQ job via Queue.enqueue_in - real
    backoff (classify_task_failure's own delay_seconds), survives a
    worker crash (once enqueue_in returns, the schedule lives in Redis,
    not this process's memory), and does NOT re-enter the failed node
    in-process. The new job (retry_workflow_run) resumes the SAME
    LangGraph checkpoint thread with `ainvoke(None, config)` - LangGraph's
    own idiom for "continue from the last committed checkpoint, no new
    external input" - which naturally re-executes only the super-step
    that never got checkpointed (the one that crashed), not the whole
    workflow from scratch.

    Deliberately does not itself mark the run failed or re-raise -
    callers still do both regardless of this function's return value, so
    THIS attempt stays inspectable in RQ's own failed-job registry (I4:
    "failed jobs remain inspectable") even when a retry is already
    scheduled to fix it.

    Plan item 19: `job_id` is the failing job's own RQ id. The retry is
    numbered by the reserved retry_count and recorded as the run's current
    job in the same transaction as the reservation, only while the run is
    still running under `job_id` (WorkflowRepository.record_retry_job);
    that commits, and only then is the retry enqueued under that id. So the
    run reaper always knows which job a run waiting for its retry waits on,
    and a run reaped or cancelled meanwhile gets no retry. If the enqueue
    then fails (Redis down), the run names a job RQ never had, and the
    reaper fails it a minute later: right, since no retry was scheduled.

    Plan item 22: the retry carries a TTL (retry_job_ttl_seconds). Once it
    lapses RQ's scheduler skips the job and removes its id, so it never runs.

    Plan item 123a: the same transaction writes the failed task's
    retry_due_at (now plus the delay), so the screen can say the task is
    retrying and roughly when; the retry's start and the run's end clear it.
    A JobTimedOutError (RQ killed the job) is retried only for a task type in
    RESUMABLE_AFTER_JOB_TIMEOUT, whose re-run resumes from the adapter's
    cache; for any other the run fails as before.
    """
    async with UnitOfWork() as uow:
        tasks = await uow.workflow.list_tasks(run_id)
        failed_task = max(
            (t for t in tasks if t.status == "failed"),
            key=lambda t: t.completed_at or t.created_at,
            default=None,
        )
        run = await uow.workflow.get_run(run_id)

    if failed_task is None or run is None:
        # No WorkflowTask recorded this failure (an exception from outside
        # any node's own try/except, or the run itself vanished) - nothing
        # to classify against, and no reliable per-task ceiling to check.
        # Not retried; the caller's own sync_run_status("failed") stands.
        return False

    if (
        isinstance(exc, JobTimedOutError)
        and failed_task.task_type not in RESUMABLE_AFTER_JOB_TIMEOUT
    ):
        return False

    decision = classify_task_failure(
        exc,
        attempt_count=failed_task.attempt_count,
        max_attempts=failed_task.max_attempts,
        retry_budget_remaining=_RETRY_BUDGET_CEILING - run.retry_count,
    )
    if not decision.should_retry:
        return False

    async with UnitOfWork() as uow:
        retry_number = await uow.workflow.try_reserve_retry_budget(
            run_id, cost=decision.budget_cost, ceiling=_RETRY_BUDGET_CEILING
        )
        if retry_number is None:
            # classify_task_failure's own decision above was computed
            # against a plain read of run.retry_count, taken before this
            # reservation - correct advice most of the time, but not a
            # guarantee under real concurrency (two failure handlers for
            # the same run, racing). The atomic reservation above is the
            # actual source of truth: if it didn't happen, either this
            # decision's own read was already stale (a concurrent caller
            # spent the last unit first) or the run was genuinely already
            # at the ceiling - either way, do not schedule a retry the
            # budget doesn't actually cover.
            return False
        retry_id = retry_job_id(run_id, retry_number)
        if not await uow.workflow.record_retry_job(run_id, job_id, retry_id):
            # Not committed, so the reservation is undone too.
            logger.info(
                "workflow run %s: no retry scheduled; the run is no longer running under job %s",
                run_id,
                job_id,
            )
            return False
        await uow.workflow.set_retry_due(
            failed_task.id, datetime.now(UTC) + timedelta(seconds=decision.delay_seconds)
        )
        await uow.commit()

    connection = Redis.from_url(settings.redis_url)
    queue = Queue("workflow", connection=connection)
    queue.enqueue_in(
        timedelta(seconds=decision.delay_seconds),
        retry_workflow_run_job,
        str(run_id),
        retry_number,
        job_id=retry_id,
        job_timeout=WORKFLOW_JOB_TIMEOUT_SECONDS,
        ttl=retry_job_ttl_seconds(),
        # PR 30: the failed job's ids (the request that started the run,
        # the run itself) carry over to its retry; the retry's own job id is
        # bound by the worker from job.id.
        meta=job_meta(),
    )
    logger.info(
        "workflow run %s: scheduled retry %s in %.1fs after %s (task %s, attempt %d/%d)",
        run_id,
        retry_id,
        decision.delay_seconds,
        type(exc).__name__,
        failed_task.task_key,
        failed_task.attempt_count,
        failed_task.max_attempts,
    )
    return True


async def run_workflow(workflow_run_id: str) -> None:
    """Enqueued on WorkflowRunCreated (see outbox_dispatcher.py's routing table).

    Builds the graph's initial TenderState from the workflow_run + tender rows
    and invokes it fresh - runs until the graph either completes or pauses at
    the first interrupt() (requirement_gate).
    """
    run_id = uuid.UUID(workflow_run_id)
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
        if run is None:
            raise ValueError(f"WorkflowRun {run_id} not found")
        tender = await uow.tenders.get(run.tender_id)
        if tender is None:
            raise ValueError(f"Tender {run.tender_id} not found")

    # Phase 4 blocker 3: the outbox delivers WorkflowRunCreated at least
    # once, so this job can run twice for one run, even at the same time. A
    # second graph.ainvoke(initial_state) on the same thread would start the
    # whole workflow again. Only the delivery that moves the run from
    # 'queued' to 'running' (one conditional UPDATE,
    # WorkflowRepository.claim_queued_run) invokes the graph. This also
    # covers I6: a cancelled run is not 'queued', so it never starts.
    if not await claim_run_for_start(run_id):
        async with UnitOfWork() as uow:
            current = await uow.workflow.get_run(run_id)
        logger.info(
            "workflow run %s not started: no longer queued (status %s); "
            "duplicate or concurrent delivery, or cancelled",
            run_id,
            current.status if current is not None else "missing",
        )
        return

    initial_state: TenderState = {
        "tender_id": str(tender.id),
        "organization_id": str(tender.organization_id),
        "workflow_run_id": str(run.id),
        "langgraph_thread_id": run.langgraph_thread_id,
        "status": "created",
        "plan_version": 0,
        "active_gate_id": None,
        "revision_count": 0,
        # PR 51: the limit the run was created with (the max_revisions
        # setting then), never the setting now. From here it lives in the
        # checkpoint, so resumes and retries keep it too.
        "max_revisions": run.max_revisions,
        "retry_budget_remaining": 10,
        "dispatch_task_ids": [],
        "completed_task_ids": [],
        "failed_task_ids": [],
        "unverified_requirement_ids": [],
        "open_critical_finding_ids": [],
        "changed_knowledge_item_ids": [],
        "readiness_report_id": None,
        "graph_projection_version": None,
        "degraded_stages": [],
    }
    config: RunnableConfig = {"configurable": {"thread_id": run.langgraph_thread_id}}

    logger.info("starting workflow run %s", run_id)
    try:
        async with get_checkpointer() as checkpointer:
            graph = build_graph(checkpointer)
            await graph.ainvoke(initial_state, config)
        logger.info("workflow run %s paused or completed", run_id)
    except RunNoLongerActiveError as exc:
        _stop_quietly(exc)
        return
    except JobTimeoutException:
        # Plan item 123a: RQ's timeout landing inside our own code (rather
        # than in the event loop's select) goes to _run_sync's recovery, the
        # one place a killed job is handled, not to the retry below.
        raise
    except Exception as exc:
        # Individual specialist nodes mark their own WorkflowTask failed
        # before re-raising (see orchestration/nodes/compliance.py etc.),
        # but nothing upstream of graph.ainvoke() previously caught that
        # re-raise to move the RUN to a terminal status - an exception here
        # left workflow_runs.status stuck at whatever non-terminal value it
        # last had, forever (see KNOWN_LIMITATIONS.md's B0-B11 catch-up
        # review). ingestion.py's parse_and_embed_document is the one job
        # in this codebase that already does this correctly; mirrored here.
        logger.exception("workflow run %s failed", run_id)
        # The status==cancelled check above only covers the moment BEFORE
        # ainvoke() started - a cancellation recorded while a node is
        # mid-flight lands here too when that node's own work then raises.
        # Re-checking here, not just before, is what stops "failed" from
        # silently overwriting a real, deliberate cancellation.
        if not await is_cancelled(run_id):
            retried = await _handle_graph_failure(run_id, exc, start_job_id(run_id))
            if not retried:
                await sync_run_status(run_id, "failed")
        raise


async def resume_workflow(workflow_run_id: str, gate_id: str) -> None:
    """Enqueued on GateDecisionRecorded (see outbox_dispatcher.py's routing
    table). Resumes the exact paused thread with the recorded decision -
    NOT a fresh invocation (R1: "resume the exact checkpointed thread").
    """
    run_id = uuid.UUID(workflow_run_id)
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
        gate = await uow.gates.get(uuid.UUID(gate_id))
    if run is None:
        raise ValueError(f"WorkflowRun {run_id} not found")
    if gate is None or gate.decision_payload is None:
        raise ValueError(f"ApprovalGate {gate_id} has no recorded decision")

    if run.status == "cancelled":
        logger.info("workflow run %s is cancelled, skipping resume", run_id)
        return

    config: RunnableConfig = {"configurable": {"thread_id": run.langgraph_thread_id}}

    try:
        async with get_checkpointer() as checkpointer:
            graph = build_graph(checkpointer)

            # Phase 4 consumer guard. GateDecisionRecorded is delivered at
            # least once, and a plain Command(resume=payload) is stored as
            # a resume value tied to no particular interrupt (langgraph
            # pregel/_io.py:74-75) that the next interrupt() to run takes
            # (types.py:913-920, pregel/_algo.py:1320-1331). A duplicate
            # resume for gate A arriving after the thread had moved on to
            # gate B would therefore decide gate B with gate A's payload.
            #
            # 1. Only resume if the thread is paused at THIS gate's
            #    interrupt (gate payloads carry their gate_id,
            #    orchestration/gates.py:75-76). Checked before the claim:
            #    claiming first would flip a run legitimately waiting at a
            #    different gate to running.
            snapshot = await graph.aget_state(config)
            pending = next(
                (
                    i
                    for i in snapshot.interrupts
                    if isinstance(i.value, dict) and i.value.get("gate_id") == str(gate.id)
                ),
                None,
            )
            if pending is None:
                logger.info(
                    "workflow run %s: no pending interrupt for gate %s; duplicate or stale "
                    "resume, not resuming",
                    run_id,
                    gate.id,
                )
                return

            # 2. Claim the run waiting_for_human -> running, so of two
            #    concurrent resumes for the same gate only one proceeds.
            if not await claim_run_for_resume(run_id, gate.id):
                logger.info(
                    "workflow run %s: no longer waiting_for_human; another resume for gate %s "
                    "claimed it, not resuming",
                    run_id,
                    gate.id,
                )
                return

            # 3. Resume that interrupt by id (the resume-map path,
            #    pregel/_loop.py:910-914), so the decision can only answer
            #    the interrupt it was made for.
            resume_command: Command[str] = Command(resume={pending.id: gate.decision_payload})
            await graph.ainvoke(resume_command, config)
    except RunNoLongerActiveError as exc:
        _stop_quietly(exc)
        return
    except JobTimeoutException:
        # Plan item 123a: as in run_workflow.
        raise
    except Exception as exc:
        # See run_workflow's identical catch above - same gap, same fix,
        # including the re-check of cancellation-during-execution.
        logger.exception("workflow run %s failed while resuming", run_id)
        if not await is_cancelled(run_id):
            retried = await _handle_graph_failure(run_id, exc, resume_job_id(run_id, gate.id))
            if not retried:
                await sync_run_status(run_id, "failed")
        raise


async def retry_workflow_run(workflow_run_id: str, retry_number: int | None = None) -> None:
    """B16 Group 1/4's real retry mechanism - scheduled by
    _handle_graph_failure via Queue.enqueue_in, never called directly by
    an outbox route. Resumes the SAME LangGraph checkpoint thread with no
    new input (`ainvoke(None, config)`) - LangGraph's own idiom for
    "continue from the last committed checkpoint." Since a crashed
    super-step never gets checkpointed (a real Neo4j-style auto-commit-
    per-statement risk does NOT apply to LangGraph's own Postgres
    checkpointer, which commits a whole super-step atomically or not at
    all), this naturally re-executes only the super-step that failed -
    the same one `run_workflow`/`resume_workflow` were mid-way through -
    not the entire workflow from scratch. Deliberately not "re-enter the
    node": no node function is called directly here at all, only the
    compiled graph's own `ainvoke`, the same entry point every other real
    invocation in this file uses.

    Plan item 19: it starts only if the run is still running AND this
    retry is its current job (`retry_number` gives this job's own id,
    workflow_service.retry_job_id). A run failed by the timeout path or the
    run reaper, or cancelled, is not running; before, only "cancelled" was
    checked, so a retry on a failed run built the graph and made LLM calls
    until its first status write was refused. A retry enqueued before
    migration 024 has no number, and matches only a run with no job
    recorded.

    Plan item 22: those two checks and this one are the orphan rule. A retry
    is orphaned if its run's row is gone, its run is not running, or its
    run's current job is not this retry; age alone never counts. A missing
    row (a database reset or restore; no code path deletes one) logs one
    WARNING and returns. It used to raise, which logged an ERROR for a job
    with nothing to fix and kept a failure record in Redis for a year.
    """
    run_id = uuid.UUID(workflow_run_id)
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)

    own_job_id = retry_job_id(run_id, retry_number) if retry_number is not None else None
    if run is None:
        logger.warning(
            "workflow run %s: retry %s not started; the run no longer exists",
            run_id,
            own_job_id,
        )
        return

    if run.status != "running" or run.current_job_id != own_job_id:
        logger.info(
            "workflow run %s: retry %s not started; the run is %s, its current job %s",
            run_id,
            own_job_id,
            run.status,
            run.current_job_id,
        )
        return

    config: RunnableConfig = {"configurable": {"thread_id": run.langgraph_thread_id}}

    # Plan item 123a: the wait is over; the task no longer reads Retrying.
    async with UnitOfWork() as uow:
        await uow.workflow.clear_retry_due(run_id)
        await uow.commit()

    logger.info("retrying workflow run %s (attempt %d)", run_id, run.retry_count)
    try:
        async with get_checkpointer() as checkpointer:
            graph = build_graph(checkpointer)
            await graph.ainvoke(None, config)
        logger.info("workflow run %s paused or completed after retry", run_id)
    except RunNoLongerActiveError as exc:
        _stop_quietly(exc)
        return
    except JobTimeoutException:
        # Plan item 123a: as in run_workflow.
        raise
    except Exception as exc:
        logger.exception("workflow run %s failed again during retry", run_id)
        if not await is_cancelled(run_id):
            retried = await _handle_graph_failure(run_id, exc, own_job_id)
            if not retried:
                await sync_run_status(run_id, "failed")
        raise


def _run_sync(
    coro: Coroutine[Any, None, None], run_id: uuid.UUID, job_id: str | None = None
) -> None:
    """The actual RQ job entrypoint for run_workflow/resume_workflow/
    retry_workflow_run - see outbox_dispatcher.py's own dispatch functions
    and _handle_graph_failure's enqueue_in call above, all three now point
    at *_job below instead of the bare coroutine functions.

    Why this exists: rq/job.py::_execute detects that a directly-enqueued
    async function returns a coroutine and calls `loop.run_until_complete`
    on OUR BEHALF - which means when RQ's own death-penalty SIGALRM fires
    on a job that's run too long, it interrupts asyncio's event loop
    itself (confirmed against a real stuck run: the traceback bottoms out
    inside asyncio's own _run_once/selectors.select, deep inside RQ's own
    job.py, not at any awaited line inside run_workflow's own try block).
    Nothing of OURS is on the call stack at that point, so run_workflow's
    own `except Exception` never runs, and the run is left at whatever
    non-terminal status it last had - forever, since nothing else
    reconciles a run stuck this way (checked: no sweeper exists).

    Providing our OWN asyncio.run() call as the thing RQ calls directly
    instead puts a real stack frame of ours in the path a
    JobTimeoutException unwinds through on its way up - it's a plain
    Exception subclass (rq.timeouts.JobTimeoutException -> BaseTimeoutException
    -> Exception), no special signal-handling needed on our side, just an
    ordinary except clause in a position that's actually reachable.

    Deliberately narrow: catches ONLY JobTimeoutException, not a bare
    `except Exception`. Every OTHER failure mode is already handled
    correctly inside run_workflow/resume_workflow/retry_workflow_run's own
    try/except (which marks the run failed or schedules a retry, then
    re-raises) - by the time any other exception reaches here, that
    handling has already run, and re-raising it unchanged is what keeps it
    in RQ's own FailedJobRegistry (I4: "failed jobs remain inspectable"),
    the same reason those functions re-raise instead of swallowing.

    Plan item 123a (user's addition, option a): before failing the run, the
    recovery tries a retry (_retry_after_job_timeout): a requirement
    extraction RQ killed is retried like a provider failure, and the retry
    resumes from the adapter's answer cache. `job_id` is this job's own RQ
    id, which the retry's reservation checks the run is still running under.
    """
    try:
        asyncio.run(coro)
    except JobTimeoutException:
        # A fresh asyncio.run(), not a continuation of the one above - the
        # loop that just died is gone. db/session.py's `engine` is a
        # module-level singleton whose connection pool can still be
        # holding connections bound to that now-closed loop (confirmed
        # directly - reproducing this exact sequence without disposing
        # first raised "Future attached to a different loop" from asyncpg
        # deep inside pool cleanup); SQLAlchemy's own documented remedy for
        # reusing an async engine across more than one asyncio.run() call
        # in the same process is AsyncEngine.dispose(), which resets the
        # pool so the new loop opens fresh connections instead of reusing
        # ones the old loop's shutdown left behind.
        async def _recover() -> None:
            await engine.dispose()
            if await _retry_after_job_timeout(run_id, job_id):
                return
            await mark_run_failed_on_timeout(run_id)

        asyncio.run(_recover())
        raise


# The error_code a task killed by RQ's job timeout is marked failed with:
# the class name, as a node's own except block writes for every exception.
JOB_TIMEOUT_TASK_ERROR = JobTimeoutException.__name__


async def _retry_after_job_timeout(run_id: uuid.UUID, job_id: str | None) -> bool:
    """Plan item 123a: whether a retry was scheduled for a run whose job RQ
    killed. The killed task is either still "running" (the timeout landed in
    the event loop, so no except block of ours ran) or already "failed" with
    JOB_TIMEOUT_TASK_ERROR (it landed in a node's own code, whose except
    block marked it; the job's except then re-raised it to here).

    Only when every running task is of a type in RESUMABLE_AFTER_JOB_TIMEOUT
    are they marked failed (one attempt counted, as for any failure), and
    the retry policy then decides as for a provider failure
    (_handle_graph_failure, with JobTimedOutError). Otherwise, or when
    nothing was running and the latest failure was not this kill, nothing is
    written here and the caller fails the run as before."""
    async with UnitOfWork() as uow:
        tasks = await uow.workflow.list_tasks(run_id)
        running = [t for t in tasks if t.status == "running"]
        if running:
            if any(t.task_type not in RESUMABLE_AFTER_JOB_TIMEOUT for t in running):
                return False
            for task in running:
                await uow.workflow.mark_task_failed(task.id, error_code=JOB_TIMEOUT_TASK_ERROR)
            await uow.commit()
        else:
            failed = [t for t in tasks if t.status == "failed"]
            latest = max(failed, key=lambda t: t.completed_at or t.created_at, default=None)
            if latest is None or latest.error_code != JOB_TIMEOUT_TASK_ERROR:
                return False
    retried = await _handle_graph_failure(
        run_id, JobTimedOutError(f"RQ's {WORKFLOW_JOB_TIMEOUT_SECONDS} s job timeout"), job_id
    )
    if retried:
        logger.warning(
            "workflow run %s: job %s hit RQ's %d s timeout; its task is retried and resumes "
            "from the answer cache",
            run_id,
            job_id,
            WORKFLOW_JOB_TIMEOUT_SECONDS,
        )
    return retried


def run_workflow_job(workflow_run_id: str) -> None:
    run_id = uuid.UUID(workflow_run_id)
    _run_sync(run_workflow(workflow_run_id), run_id, start_job_id(run_id))


def resume_workflow_job(workflow_run_id: str, gate_id: str) -> None:
    run_id = uuid.UUID(workflow_run_id)
    _run_sync(
        resume_workflow(workflow_run_id, gate_id),
        run_id,
        resume_job_id(run_id, uuid.UUID(gate_id)),
    )


def retry_workflow_run_job(workflow_run_id: str, retry_number: int | None = None) -> None:
    run_id = uuid.UUID(workflow_run_id)
    _run_sync(
        retry_workflow_run(workflow_run_id, retry_number),
        run_id,
        retry_job_id(run_id, retry_number) if retry_number is not None else None,
    )
