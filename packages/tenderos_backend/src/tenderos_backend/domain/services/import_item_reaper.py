"""The import item reaper: fail a resume's pending import item whose job will
never end it (plan item 122, user decisions 2026-11-28, Q2 a).

Item 44's rule, as the run reaper's: fail work that is lost, never work that
is only waiting. A resume waiting behind a workflow run's 30-minute job on
the one workflow worker is waiting; one whose worker was killed, whose job
RQ filed as failed, or whose job Redis lost, is lost. Before this, a pending
item stayed pending for good and its batch read Processing.

The outbox dispatcher, which owns the Redis connection, calls these once a
minute with the run reaper's RunJobInspector (import jobs run on the same
workflow queue):

- reap_lost_import_items: a pending item whose event was dispatched, and
  whose job RQ says is failed, canceled, finished, unknown, or abandoned on
  two looks two minutes apart. An event still pending is not looked at: its
  job does not exist yet. A dispatched event's job was enqueued before the
  event was marked, so an unknown job is lost at once, with no grace (the run
  reaper's rule for a queued run's start job).
- reap_import_items_past_cap: pending for longer than MAX_PENDING_AGE, and
  not waiting on a job RQ says may still run. A large upload can still have
  resumes legitimately queued after six hours (one workflow worker, up to
  1,000 files an upload), so an item whose dispatched job RQ reports as
  queued, started or scheduled is left alone (PR 41's review). The cap
  applies only where RQ cannot be asked (Redis unreachable) or cannot see
  the item's job: an item with no event, an event not enqueued yet, or an
  outbox row the retention pruned.
- fail_dead_lettered_import_items: called by the dispatcher inside the
  transaction that dead-letters a KnowledgeDocumentUploaded event.

Every fail is one conditional UPDATE naming the event it checked
(KnowledgeRepository.finish_import_item), so a job that ended the item
between the read and the write wins, and a person's retry (a new event) is
never failed for its predecessor's loss. Nothing is re-run: the person
retries the item, and decides whether to spend the call.

Plan item 128 (Q4 a): the same three rules for an imported resume's project
links (knowledge_import_items.project_links_*), whose WORKED_ON job ends
them linked or failed: reap_lost_project_links, reap_project_links_past_cap
and fail_dead_lettered_project_links, each ending the links failed
(WORKER_LOST, or DISPATCH_FAILED) under the event it checked
(KnowledgeRepository.end_project_links). The job is the event's: a new
import's links wait on its import job, a merge's or a retry's on the
ResumeMergeApproved job. A finished job counts as lost here too: the job
writes the links state before it returns.
"""

import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import import_failures
from tenderos_backend.domain.events.outbox_events import (
    AGGREGATE_DOCUMENT,
    AGGREGATE_KNOWLEDGE_IMPORT_ITEM,
    EVENT_KNOWLEDGE_DOCUMENT_UPLOADED,
    EVENT_RESUME_MERGE_APPROVED,
)
from tenderos_backend.domain.services.knowledge_service import (
    knowledge_import_job_id,
    resume_merge_job_id,
)
from tenderos_backend.domain.services.run_reaper import MAX_RUN_JOB_AGE

logger = logging.getLogger(__name__)

# The run reaper's cap, for the same reasons (run_reaper.py): an import job
# waits on the same workflow queue, behind jobs of up to 1800 s each. Unlike
# a run's, an upload's resumes queue behind one another too, so the cap also
# asks RQ before it fails an item whose job it can see.
MAX_PENDING_AGE = MAX_RUN_JOB_AGE
RULE_CAP = "cap"

JobVerdict = Callable[[str], Awaitable[str | None]]


@dataclass(frozen=True)
class ReapedImportItem:
    item_id: uuid.UUID
    error_code: str
    rule: str
    job_id: str | None


async def _fail(item_id: uuid.UUID, import_event_id: uuid.UUID | None, code: str) -> bool:
    async with UnitOfWork() as uow:
        failed = await uow.knowledge.finish_import_item(
            item_id,
            import_event_id,
            status="failed",
            error_code=code,
            error_message=import_failures.MESSAGES[code],
        )
        await uow.commit()
        return failed is not None


async def reap_lost_import_items(
    batch_size: int, job_verdict: JobVerdict
) -> list[ReapedImportItem]:
    """Fail pending items whose dispatched job RQ says will never end them,
    at most batch_size, oldest first, each in its own transaction. Any error
    from job_verdict (Redis unreachable) propagates: nothing is failed on
    that pass, and the cap still runs."""
    async with UnitOfWork() as uow:
        items = await uow.knowledge.list_pending_import_items_to_check(batch_size)
    reaped: list[ReapedImportItem] = []
    for item_id, import_event_id, payload in items:
        document_id = payload.get("document_id") if isinstance(payload, dict) else None
        if document_id is None:
            continue
        job_id = knowledge_import_job_id(document_id, import_event_id)
        rule = await job_verdict(job_id)
        if rule is None:
            continue
        if await _fail(item_id, import_event_id, import_failures.WORKER_LOST):
            reaped.append(ReapedImportItem(item_id, import_failures.WORKER_LOST, rule, job_id))
    return reaped


async def reap_import_items_past_cap(
    batch_size: int, job_verdict: JobVerdict
) -> list[ReapedImportItem]:
    """Fail items pending for longer than MAX_PENDING_AGE (rule "cap"), at
    most batch_size, oldest first, unless RQ says the item's job may still
    run.

    PR 41's review: resumes run one at a time on the one workflow worker,
    behind workflow runs, and one upload may carry up to 1,000 files, so a
    large upload can still have resumes legitimately queued after six hours.
    So an item whose dispatched event's job RQ reports as queued, started or
    scheduled (the verdict None) is waiting, not lost, and is left alone.
    The cap fails the others: an item RQ cannot see (no event, an event not
    enqueued yet, or an outbox row the retention pruned), and every item
    once Redis cannot be asked. The first error from job_verdict ends the
    asking for the rest of the pass (one timeout, not one per item), and is
    logged."""
    async with UnitOfWork() as uow:
        items = await uow.knowledge.list_pending_import_items_older_than(
            MAX_PENDING_AGE, batch_size
        )
    ask: JobVerdict | None = job_verdict
    reaped: list[ReapedImportItem] = []
    for item_id, import_event_id, payload in items:
        document_id = payload.get("document_id") if isinstance(payload, dict) else None
        job_id = (
            knowledge_import_job_id(document_id, import_event_id)
            if document_id is not None and import_event_id is not None
            else None
        )
        if job_id is not None and ask is not None:
            try:
                if await ask(job_id) is None:
                    continue
            except Exception:
                logger.warning(
                    "import item cap: RQ could not be asked about job %s; the cap applies "
                    "without asking for the rest of this pass",
                    job_id,
                    exc_info=True,
                )
                ask = None
        if await _fail(item_id, import_event_id, import_failures.WORKER_LOST):
            reaped.append(ReapedImportItem(item_id, import_failures.WORKER_LOST, RULE_CAP, job_id))
    return reaped


async def fail_dead_lettered_import_items(uow: UnitOfWork, event: OutboxEvent) -> list[uuid.UUID]:
    """A dead-lettered KnowledgeDocumentUploaded never reaches the worker,
    so the items naming it would stay pending until the cap: they are failed
    as DISPATCH_FAILED in the dispatcher's own transaction instead. Any other
    event is not ours, and nothing is written."""
    if (event.aggregate_type, event.event_type) != (
        AGGREGATE_DOCUMENT,
        EVENT_KNOWLEDGE_DOCUMENT_UPLOADED,
    ):
        return []
    failed = await uow.knowledge.fail_pending_import_items_for_event(
        event.id,
        import_failures.DISPATCH_FAILED,
        import_failures.MESSAGES[import_failures.DISPATCH_FAILED],
    )
    if failed:
        logger.warning(
            "outbox event %s dead-lettered: failed %d pending import item(s) as %s: %s",
            event.id,
            len(failed),
            import_failures.DISPATCH_FAILED,
            ", ".join(str(item_id) for item_id in failed),
        )
    return failed


# --- plan item 128: an imported resume's project links ------------------------


def _links_job_id(event_id: uuid.UUID, event_type: str | None, payload: dict | None) -> str | None:
    """The RQ job the links' event enqueued, built as the dispatcher built
    it, or None when it cannot be (an event type that links nothing, or a
    payload without the id its route reads)."""
    if not isinstance(payload, dict):
        return None
    if event_type == EVENT_KNOWLEDGE_DOCUMENT_UPLOADED:
        document_id = payload.get("document_id")
        return knowledge_import_job_id(document_id, event_id) if document_id else None
    if event_type == EVENT_RESUME_MERGE_APPROVED:
        import_item_id = payload.get("import_item_id")
        return resume_merge_job_id(import_item_id, event_id) if import_item_id else None
    return None


async def _fail_links(item_id: uuid.UUID, event_id: uuid.UUID | None, code: str) -> bool:
    async with UnitOfWork() as uow:
        failed = await uow.knowledge.end_project_links(item_id, event_id, "failed", code)
        await uow.commit()
        return failed


async def reap_lost_project_links(
    batch_size: int, job_verdict: JobVerdict
) -> list[ReapedImportItem]:
    """End pending links failed (WORKER_LOST) when their dispatched job is
    one RQ says will never end them, at most batch_size, oldest first, each
    in its own transaction. reap_lost_import_items' rule and errors."""
    async with UnitOfWork() as uow:
        rows = await uow.knowledge.list_pending_project_links_to_check(batch_size)
    reaped: list[ReapedImportItem] = []
    for item_id, event_id, event_type, payload in rows:
        job_id = _links_job_id(event_id, event_type, payload)
        if job_id is None:
            continue
        rule = await job_verdict(job_id)
        if rule is None:
            continue
        if await _fail_links(item_id, event_id, import_failures.WORKER_LOST):
            reaped.append(ReapedImportItem(item_id, import_failures.WORKER_LOST, rule, job_id))
    return reaped


async def reap_project_links_past_cap(
    batch_size: int, job_verdict: JobVerdict
) -> list[ReapedImportItem]:
    """End links pending for longer than MAX_PENDING_AGE failed
    (WORKER_LOST, rule "cap"), unless RQ says their job may still run:
    reap_import_items_past_cap's rule, with its one-timeout-per-pass ask."""
    async with UnitOfWork() as uow:
        rows = await uow.knowledge.list_pending_project_links_older_than(
            MAX_PENDING_AGE, batch_size
        )
    ask: JobVerdict | None = job_verdict
    reaped: list[ReapedImportItem] = []
    for item_id, event_id, event_type, payload in rows:
        job_id = _links_job_id(event_id, event_type, payload) if event_id is not None else None
        if job_id is not None and ask is not None:
            try:
                if await ask(job_id) is None:
                    continue
            except Exception:
                logger.warning(
                    "project links cap: RQ could not be asked about job %s; the cap applies "
                    "without asking for the rest of this pass",
                    job_id,
                    exc_info=True,
                )
                ask = None
        if await _fail_links(item_id, event_id, import_failures.WORKER_LOST):
            reaped.append(ReapedImportItem(item_id, import_failures.WORKER_LOST, RULE_CAP, job_id))
    return reaped


async def fail_dead_lettered_project_links(uow: UnitOfWork, event: OutboxEvent) -> list[uuid.UUID]:
    """A dead-lettered ResumeMergeApproved (a merge approval's or a retry's)
    never reaches the worker: the links waiting on it are failed as
    DISPATCH_FAILED in the dispatcher's own transaction. A new import's
    links wait on an event already dispatched, so no other event is ours."""
    if (event.aggregate_type, event.event_type) != (
        AGGREGATE_KNOWLEDGE_IMPORT_ITEM,
        EVENT_RESUME_MERGE_APPROVED,
    ):
        return []
    failed = await uow.knowledge.fail_pending_project_links_for_event(
        event.id, import_failures.DISPATCH_FAILED
    )
    if failed:
        logger.warning(
            "outbox event %s dead-lettered: failed the project links of %d import item(s) as "
            "%s: %s",
            event.id,
            len(failed),
            import_failures.DISPATCH_FAILED,
            ", ".join(str(item_id) for item_id in failed),
        )
    return failed
