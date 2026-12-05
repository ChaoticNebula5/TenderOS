import importlib
import logging
import os
import sys

from redis import Redis
from redis.client import Pipeline
from rq import Queue, Worker
from rq.defaults import DEFAULT_WORKER_TTL
from rq.job import Job
from rq.worker import BaseWorker
from tenderos_backend.agents.llm.factory import log_llm_provider
from tenderos_backend.agents.llm.fake_fallbacks import install_fake_fallback_responses
from tenderos_backend.core.log_context import (
    JOB_META_KEY,
    bind_log_context,
    log_context_from,
    reset_log_context,
)
from tenderos_backend.core.log_redaction import configure_logging

from tenderos_worker.heartbeats import write_worker_heartbeat

# Re-exported: the names moved to queues.py (observability PR 31).
from tenderos_worker.queues import KNOWN_QUEUE_NAMES, OPERATIONS_QUEUE, QUEUE_NAMES
from tenderos_worker.settings import settings

logger = logging.getLogger(__name__)


# Plan item 45. An idle RQ worker blocks in BLPOP for its dequeue timeout
# (worker_ttl - 15 s, rq/worker/base.py) and Redis answers that wait on its
# own wall clock. RQ gives the client socket only 10 s more
# (connection_timeout), and the socket timeout runs on the monotonic clock.
# Measured in the Docker Desktop VM, that clock ran about 2.3% fast: a
# BLPOP(405) took 414.2 s by it, 0.8 s short of the 415 s socket timeout,
# while the wall clock (and the Windows host) counted 405.1 s. Past the
# margin the socket times out first, redis-py raises TimeoutError, which
# RQ's dequeue loop does not retry, and the worker quits. 120 s of margin
# covers drift of about 30% instead of 2.5%. A dead Redis still shows: a
# reset or closed connection raises ConnectionError at once (RQ retries it
# and logs "could not connect"), and redis-py's keepalive (30 s idle, 3
# probes 5 s apart) ends a connection to a host that has gone silently.
# Only a Redis that keeps the connection but stops answering waits for
# this timeout.
WORKER_TTL = DEFAULT_WORKER_TTL
DEQUEUE_SOCKET_MARGIN_SECONDS = 120

# PR 33 (found in PR 32's stack proof, 2026-11-23): a Redis outage kills the
# worker's RQ scheduler process, and RQ starts it again only in
# run_maintenance_tasks, every maintenance_interval (600 s by default), which
# the worker checks between dequeue waits (405 s each when idle). Until then
# no scheduled job (a workflow retry, Queue.enqueue_in) is promoted: observed
# 6.5 minutes, up to about 17 minutes by RQ 2.12's code. 60 s takes the
# interval out of the worst case, leaving about one dequeue wait. The cost is
# RQ's registry cleanup running every 60 s instead of every 600 s, a few
# Redis commands per registry. The exporter's tenderos_rq_scheduled_jobs_overdue
# and the ScheduledJobsOverdue alert show any delay that remains.
MAINTENANCE_INTERVAL_SECONDS = 60


def worker_socket_timeout(worker_ttl: int = WORKER_TTL) -> int:
    """The socket timeout for a worker's Redis connection: RQ's dequeue
    timeout for this worker_ttl (BaseWorker.dequeue_timeout) plus the
    margin. RQ only raises a connection's timeout that is below its own
    connection_timeout (BaseWorker._set_connection), so it keeps this one."""
    dequeue_timeout = max(1, worker_ttl - 15)
    return dequeue_timeout + DEQUEUE_SOCKET_MARGIN_SECONDS


def worker_connection(redis_url: str, worker_ttl: int = WORKER_TTL) -> Redis:
    """The Redis connection an RQ worker blocks on, with a socket timeout
    well past its dequeue wait (see WORKER_TTL's comment). Only the workers
    use it: the API's rate limiter and the outbox dispatcher keep their own
    short timeouts."""
    return Redis.from_url(redis_url, socket_timeout=worker_socket_timeout(worker_ttl))


def queue_names_from(argv: list[str]) -> list[str]:
    """The queues this worker process serves: the ones named on the command
    line, or every queue except the operations queue when none is named."""
    if not argv:
        return list(QUEUE_NAMES)
    unknown = [name for name in argv if name not in KNOWN_QUEUE_NAMES]
    if unknown:
        raise SystemExit(f"unknown queue name(s): {', '.join(unknown)}")
    return list(argv)


# The module each operations job runs from. RQ forks a fresh work-horse per
# job and imports the job's module there, and this one took 7 to 8 s to
# import (measured; most of it sentence_transformers and torch, pulled in
# through commercial_service -> document_service -> ingestion). Since plan
# item 23 those load only when a model is first used, and the import takes
# 1.6 to 1.8 s (measured 2026-11-13, fresh interpreter in the container, 3
# samples). Importing it once in this parent, before any fork, lets every job
# inherit it. Until PR 56 no operation used a model; a compliance check and a
# reanalysis re-run now do (retrieval embeds the query and reranks), each
# inside its own job's process, so the parent still loads none.
#
# A process that forks while other threads run can hang in the child (a lock
# held by a thread that does not exist there). The import loads no model
# weights and opens no connections, but numpy's bundled OpenBLAS (and
# scipy's, before item 23) starts a pool of worker threads when it loads
# (observed: 1 -> 31 OS threads on 16 CPUs). numpy now arrives through
# openpyxl (openpyxl/compat/numbers.py, observed 2026-11-13). The
# operations_worker service therefore sets
# OPENBLAS_NUM_THREADS=1 and OMP_NUM_THREADS=1 (docker-compose.yml), which
# keeps the import at one thread (observed), and the worker refuses to start
# if the import adds a thread or opens a socket (preload_operations_module).
# The three bid-wide operations do no numeric work, so a single-threaded
# BLAS costs them nothing. PR 56: a compliance check and a reanalysis re-run
# do, in their job's process, which inherits the pins: torch obeys
# OMP_NUM_THREADS, so their rerank runs on one thread (measured on the host,
# 2026-12-05: 30 pairs in 2.0 s pinned against 0.5 s; the query embedding is
# 0.03 s either way). The pins stay: the fork must not inherit threads.
#
# What the check guarantees is that the preload adds no thread. It does not
# make the parent fork single-threaded: once the check has passed, RQ's own
# Worker.bootstrap starts a Redis pubsub listener thread (rq 2.12.0, as in
# 2.10.0: rq/worker/base.py, subscribe -> pubsub.run_in_thread, daemon)
# that runs until teardown, so every RQ worker, this one included, forks
# its jobs with that one thread alive (observed idle: 2 OS threads in the
# parent).
# That is RQ's own design, the same in the default worker.
_OPERATIONS_JOB_MODULE = "tenderos_worker.jobs.operations"
_BLAS_THREAD_VARIABLES = ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS")


def _os_thread_count() -> int | None:
    # Linux only (/proc), the platform the workers run on and the only one
    # where RQ forks; None elsewhere.
    try:
        with open("/proc/self/status") as status:
            for line in status:
                if line.startswith("Threads:"):
                    return int(line.split()[1])
    except OSError:
        pass
    return None


def _open_socket_count() -> int | None:
    try:
        fds = os.listdir("/proc/self/fd")
    except OSError:
        return None
    count = 0
    for fd in fds:
        try:
            if os.readlink(f"/proc/self/fd/{fd}").startswith("socket:"):
                count += 1
        except OSError:
            continue
    return count


def preload_operations_module() -> None:
    """Import the operations job module in this (parent) process, then fail
    fast, exiting non-zero, if that left more than one OS thread or opened
    a socket: better a worker that will not start at deploy time than a rare
    hang inside a forked job. Called before the RQ Worker exists, so the one
    thread it expects is the main thread; RQ's own listener thread starts
    later (see the comment above). Linux only; elsewhere nothing is
    counted."""
    threads_before, sockets_before = _os_thread_count(), _open_socket_count()
    importlib.import_module(_OPERATIONS_JOB_MODULE)
    threads_after, sockets_after = _os_thread_count(), _open_socket_count()
    logger.info(
        "preloaded %s: OS threads %s -> %s, open sockets %s -> %s",
        _OPERATIONS_JOB_MODULE,
        threads_before,
        threads_after,
        sockets_before,
        sockets_after,
    )
    pins = ", ".join(f"{name}={os.environ.get(name, '<unset>')}" for name in _BLAS_THREAD_VARIABLES)
    if threads_after is not None and threads_after > 1:
        logger.error(
            "refusing to start: after preloading %s this process has %d OS threads, not 1; "
            "forking jobs with threads running can hang them. Set %s to 1 for this service "
            "(now: %s), or find the import that starts a thread.",
            _OPERATIONS_JOB_MODULE,
            threads_after,
            " and ".join(_BLAS_THREAD_VARIABLES),
            pins,
        )
        raise SystemExit(1)
    if sockets_before is not None and sockets_after is not None and sockets_after > sockets_before:
        logger.error(
            "refusing to start: preloading %s opened %d socket(s); a connection made before "
            "the fork would be shared by every job.",
            _OPERATIONS_JOB_MODULE,
            sockets_after - sockets_before,
        )
        raise SystemExit(1)


def job_log_context(job: Job) -> dict[str, str]:
    """The ids a job's lines carry: those its enqueuer put in its meta (the
    dispatcher, or a workflow retry; log_context.job_meta), each checked
    again here since meta comes back from Redis, and the job's own id."""
    ids = log_context_from((job.meta or {}).get(JOB_META_KEY))
    ids["job_id"] = job.id
    return ids


class LogContextWorkerMixin(BaseWorker):
    """PR 30: a job's ids are bound for the whole of execute_job, so RQ's own
    lines about the job and every line the job writes carry them. Bound in
    the parent, before Worker.execute_job forks the work horse: a forked
    child keeps its parent's context, and the parent's own lines while it
    watches the horse (a timeout, a killed horse) carry them too. Unbound
    when the job ends, so the next job starts clean.

    RQ's line naming the job as it is dequeued comes before execute_job,
    so it has no ids; it names the job id in its text.

    A mixin, so the same binding goes on RQ's forking Worker here and on its
    SimpleWorker in the tests (which cannot fork on the Windows dev host)."""

    def execute_job(self, job: Job, queue: Queue) -> None:
        token = bind_log_context(**job_log_context(job))
        try:
            super().execute_job(job, queue)
        finally:
            reset_log_context(token)

    def heartbeat(self, timeout: int | None = None, pipeline: Pipeline | None = None) -> None:
        """Observability PR 31: RQ's own heartbeat, then a durable one per
        queue this worker serves (heartbeats.py), on the same pipeline when
        RQ passes one. RQ calls this from its idle loop and while it watches
        a job, so the stamps stop only when the worker does."""
        super().heartbeat(timeout, pipeline)
        write_worker_heartbeat(
            pipeline if pipeline is not None else self.connection, self.queue_names()
        )


class LogContextWorker(LogContextWorkerMixin, Worker):
    """RQ's forking Worker with the job's ids bound (LogContextWorkerMixin)."""


def build_worker(queues: list[Queue], connection: Redis) -> LogContextWorker:
    """The worker main() runs, with its worker_ttl and maintenance interval
    (MAINTENANCE_INTERVAL_SECONDS above); a function so a test can read both
    without starting it."""
    return LogContextWorker(
        queues,
        connection=connection,
        worker_ttl=WORKER_TTL,
        maintenance_interval=MAINTENANCE_INTERVAL_SECONDS,
    )


def main() -> None:
    configure_logging()
    # B17: a real no-op unless LLM_PROVIDER=fake - see that function's own
    # docstring.
    install_fake_fallback_responses()
    # Phase 4 plan item 46: which provider this worker is on, once at start.
    log_llm_provider()
    queue_names = queue_names_from(sys.argv[1:])
    if OPERATIONS_QUEUE in queue_names:
        # Before the Redis client exists, so its sockets cannot be counted.
        preload_operations_module()
    connection = worker_connection(settings.redis_url, WORKER_TTL)
    queues = [Queue(name, connection=connection) for name in queue_names]
    worker = build_worker(queues, connection)
    # After RQ's own setup (Worker.__init__ runs _set_connection), so this is
    # the timeout the blocking wait really gets (plan item 45).
    logger.info(
        "redis socket timeout %s s for a %s s dequeue wait (worker_ttl %s s)",
        connection.connection_pool.connection_kwargs.get("socket_timeout"),
        worker.dequeue_timeout,
        worker.worker_ttl,
    )
    # with_scheduler=True: B16 Group 1's retry mechanism (jobs/workflow.py's
    # _handle_graph_failure) schedules retries via Queue.enqueue_in, which
    # only ever lands a job in RQ's own scheduled-jobs registry - nothing
    # promotes it to a real queue for a worker to pick up unless a
    # scheduler component is running. RQ's own Worker starts one with this
    # flag (in rq 2.12.0, as in 2.10.0, a separate forked process named
    # "Scheduler", not a thread: rq/scheduler.py, ForkProcess); without it,
    # every scheduled retry would sit invisibly in Redis forever, never
    # executing. Both this worker and operations_worker run one; each takes
    # a per-queue lock (SET NX), so only one promotes a given queue's jobs.
    # In 2.10.0 the heartbeat extended each lock's expiry and stop deleted
    # each lock key without checking who held it, so after a lapse two
    # schedulers could both act on one queue, and stopping one could
    # release the other's lock. 2.12.0 refreshes and releases a lock only
    # if it still holds it (a compare-and-set script) and stops scheduling
    # a queue whose lock another scheduler took over (read in the 2.10.0
    # and 2.12.0 wheels, rq/scheduler.py).
    worker.work(with_scheduler=True)


if __name__ == "__main__":
    main()
