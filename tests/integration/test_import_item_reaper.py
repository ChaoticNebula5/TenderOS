"""Plan item 122 (Q2 a): the import item reaper fails a resume's pending item
whose job will never end it, and never one whose job may still run or has
not been enqueued yet.

Real RQ on the test Redis's workflow queue and real Postgres, with the run
reaper's own registry states (_rq_registry.py) and the dispatcher's own RQ
check (outbox_dispatcher.RunJobInspector): import jobs are on that queue.
The rules and the writes are import_item_reaper's.

Other tests leave items pending with jobs RQ never had, and a reap pass
fails those too, so these tests look only at their own items, and pass a
batch size large enough to reach them.
"""

import logging
import types
import uuid

import pytest
from _rq_registry import Clock, RqRegistry
from outbox_backdate import backdate_outbox_events
from redis import Redis
from sqlalchemy import delete, text, update
from tenderos_backend.db.models.knowledge import KnowledgeImportItem
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import import_failures
from tenderos_backend.domain.events.outbox_events import (
    AGGREGATE_DOCUMENT,
    EVENT_KNOWLEDGE_DOCUMENT_UPLOADED,
)
from tenderos_backend.domain.run_endings import (
    JOB_ABANDONED,
    JOB_CANCELED,
    JOB_FAILED,
    JOB_FINISHED,
    JOB_UNKNOWN,
)
from tenderos_backend.domain.services import (
    auth_service,
    document_service,
    import_item_reaper,
    knowledge_service,
)
from tenderos_worker import outbox_dispatcher
from tenderos_worker.outbox_dispatcher import RunJobInspector
from tenderos_worker.settings import settings

pytestmark = pytest.mark.asyncio

_EVERY_ITEM = 10_000
_DEAD_REDIS_URL = "redis://127.0.0.1:1/0"
_LOST = import_failures.WORKER_LOST


@pytest.fixture
def rq():
    jobs = RqRegistry()
    yield jobs
    jobs.cleanup()


async def _pending(label: str, dispatched: bool = True):
    """A resume's pending item, as the upload writes it, its event marked
    dispatched (the dispatcher enqueued its job) unless told otherwise.
    Returns (org id, user id, item, job id)."""
    registered = await auth_service.register(
        email=f"{label}-{uuid.uuid4().hex[:8]}@example.com",
        password=uuid.uuid4().hex,
        organization_name=f"{label} org",
        display_name="Test User",
    )
    org_id, user_id = registered.organization.id, registered.user.id
    document, _ = await document_service.create_document(
        organization_id=org_id,
        actor_user_id=user_id,
        filename="CV.docx",
        content=f"placeholder:{uuid.uuid4().hex}".encode(),
        mime_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        side="company",
        doc_type="resume",
    )
    progress = await knowledge_service.create_resume_import_batch(
        org_id, user_id, [(document.id, document.filename)]
    )
    async with UnitOfWork() as uow:
        (item,) = await uow.knowledge.list_import_items_for_batch(progress.id)
    if dispatched:
        await _dispatched(item.import_event_id)
    return (
        org_id,
        user_id,
        item,
        knowledge_service.knowledge_import_job_id(document.id, item.import_event_id),
    )


async def _dispatched(event_id: uuid.UUID) -> None:
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(OutboxEvent).where(OutboxEvent.id == event_id).values(status="dispatched")
        )
        await uow.commit()


async def _reload(item_id: uuid.UUID) -> KnowledgeImportItem:
    async with UnitOfWork() as uow:
        item = await uow.knowledge.get_import_item(item_id)
        assert item is not None
        return item


async def _set(item_id: uuid.UUID, **values) -> None:
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(KnowledgeImportItem).where(KnowledgeImportItem.id == item_id).values(**values)
        )
        await uow.commit()


async def _reap(rq: RqRegistry, inspector: RunJobInspector | None = None) -> dict:
    inspector = inspector or RunJobInspector(rq.connection)
    reaped = await import_item_reaper.reap_lost_import_items(_EVERY_ITEM, inspector.verdict)
    return {r.item_id: r for r in reaped}


# --- lost: RQ says the job will never end the item ---------------------------


@pytest.mark.parametrize(
    ("where", "rule"),
    [("failed", JOB_FAILED), ("canceled", JOB_CANCELED), ("finished", JOB_FINISHED)],
)
async def test_a_job_rq_will_never_run_again_fails_its_item_as_worker_lost(rq, where, rule):
    """A finished job with its item still pending returned without ending
    it (the job always ends its item, or raises)."""
    _org, _user, item, job_id = await _pending(f"import-reap-{where}")
    getattr(rq, where)(job_id)

    reaped = await _reap(rq)

    assert reaped[item.id] == import_item_reaper.ReapedImportItem(item.id, _LOST, rule, job_id)
    ended = await _reload(item.id)
    assert (ended.status, ended.error_code) == ("failed", _LOST)
    assert ended.error_message == import_failures.MESSAGES[_LOST]
    assert item.id not in await _reap(rq), "a failed item is not reaped again"


async def test_a_dispatched_job_unknown_to_rq_fails_its_item_at_once(rq):
    """The case Redis losing its data leaves (observed: RQ holds no import
    job today). No grace: the event is marked dispatched only after its job
    was enqueued."""
    _org, _user, item, _job_id = await _pending("import-reap-unknown")

    reaped = await _reap(rq)

    assert reaped[item.id].rule == JOB_UNKNOWN
    assert (await _reload(item.id)).error_code == _LOST


@pytest.mark.parametrize("where", ["live", "queued", "scheduled"])
async def test_a_job_that_may_still_run_keeps_its_item_pending(rq, where):
    _org, _user, item, job_id = await _pending(f"import-reap-{where}")
    if where == "live":
        rq.started(job_id, live=True)
    else:
        getattr(rq, where)(job_id)

    assert item.id not in await _reap(rq)
    assert (await _reload(item.id)).status == "pending"


async def test_an_item_whose_event_is_not_dispatched_yet_is_left_alone(rq):
    """Its job does not exist yet (the outbox may be retrying the enqueue,
    or a retry was just written), so RQ not knowing it means nothing."""
    _org, _user, item, _job_id = await _pending("import-reap-undispatched", dispatched=False)

    assert item.id not in await _reap(rq)
    assert (await _reload(item.id)).status == "pending"


async def test_a_lost_worker_fails_the_item_on_the_second_look_only(rq):
    """The run reaper's lost-worker simulation: a started entry past due.
    First look: suspected, left alone. Two minutes on with the score
    unchanged: abandoned. A score that moved is a live worker."""
    _o1, _u1, dead, dead_job = await _pending("import-reap-dead-worker")
    _o2, _u2, alive, alive_job = await _pending("import-reap-alive-worker")
    rq.started(dead_job, live=False)
    rq.started(alive_job, live=False)
    clock = Clock()
    inspector = RunJobInspector(rq.connection, clock=clock)

    first = await _reap(rq, inspector)
    assert dead.id not in first and alive.id not in first

    rq.move_started_score(alive_job, by=1.0)
    clock.now += outbox_dispatcher.ABANDONED_CONFIRM_SECONDS + 1
    second = await _reap(rq, inspector)

    assert second[dead.id].rule == JOB_ABANDONED
    assert (await _reload(dead.id)).status == "failed"
    assert alive.id not in second
    assert (await _reload(alive.id)).status == "pending"


# --- the cap, with Redis down --------------------------------------------------


async def test_with_redis_down_the_cap_still_fails_an_item_pending_too_long(caplog):
    """The RQ rule fails its pass (logged, nothing written); the cap, which
    needs no Redis, fails the item pending for over six hours and leaves a
    fresh one."""
    _o1, _u1, old, _ = await _pending("import-reap-capped")
    _o2, _u2, fresh, _ = await _pending("import-reap-fresh")
    await _set(old.id, updated_at=text("now() - interval '6 hours 1 minute'"))
    dead = Redis.from_url(_DEAD_REDIS_URL, socket_connect_timeout=0.5, socket_timeout=0.5)

    try:
        with caplog.at_level(logging.WARNING, logger=outbox_dispatcher.logger.name):
            await outbox_dispatcher._reap_lost_import_items(RunJobInspector(dead))
    finally:
        dead.close()

    assert any("import item reaper failed" in r.getMessage() for r in caplog.records)
    assert (await _reload(old.id)).error_code == _LOST
    assert (await _reload(fresh.id)).status == "pending"


_PAST_THE_CAP = "now() - interval '6 hours 1 minute'"


@pytest.mark.parametrize("where", ["queued", "live", "scheduled"])
async def test_an_item_past_the_cap_whose_job_may_still_run_is_left_alone(rq, where):
    """PR 41's review: one workflow worker runs an upload's resumes one at a
    time, behind workflow runs, so a large upload can still have resumes
    queued after six hours. Waiting is not lost: the cap asks RQ first."""
    _org, _user, item, job_id = await _pending(f"import-cap-{where}")
    await _set(item.id, updated_at=text(_PAST_THE_CAP))
    if where == "live":
        rq.started(job_id, live=True)
    else:
        getattr(rq, where)(job_id)

    capped = await import_item_reaper.reap_import_items_past_cap(
        _EVERY_ITEM, RunJobInspector(rq.connection).verdict
    )

    assert item.id not in {r.item_id for r in capped}
    assert (await _reload(item.id)).status == "pending"


async def test_the_same_item_with_redis_unreachable_is_failed_by_the_cap(rq):
    """Its job is queued, but RQ cannot be asked: the cap applies without
    asking, rule cap."""
    _org, _user, item, job_id = await _pending("import-cap-redis-down")
    await _set(item.id, updated_at=text(_PAST_THE_CAP))
    rq.queued(job_id)
    dead = Redis.from_url(_DEAD_REDIS_URL, socket_connect_timeout=0.5, socket_timeout=0.5)

    try:
        capped = await import_item_reaper.reap_import_items_past_cap(
            _EVERY_ITEM, RunJobInspector(dead).verdict
        )
    finally:
        dead.close()

    assert {r.item_id: r for r in capped}[item.id] == import_item_reaper.ReapedImportItem(
        item.id, _LOST, import_item_reaper.RULE_CAP, job_id
    )
    assert (await _reload(item.id)).error_code == _LOST


@pytest.mark.parametrize("case", ["no event", "event row pruned", "event not dispatched"])
async def test_an_item_past_the_cap_whose_job_rq_cannot_see_is_failed(rq, case):
    """No event to build a job id from, an outbox row the retention deleted,
    or an event never enqueued: RQ has nothing to say, so the cap fails the
    item, rule cap."""
    _org, _user, item, _job_id = await _pending(
        f"import-cap-{case.replace(' ', '-')}", dispatched=case != "event not dispatched"
    )
    await _set(item.id, updated_at=text(_PAST_THE_CAP))
    if case == "no event":
        await _set(item.id, import_event_id=None, updated_at=text(_PAST_THE_CAP))
    elif case == "event row pruned":
        async with UnitOfWork() as uow:
            await uow.session.execute(
                delete(OutboxEvent).where(OutboxEvent.id == item.import_event_id)
            )
            await uow.commit()

    capped = await import_item_reaper.reap_import_items_past_cap(
        _EVERY_ITEM, RunJobInspector(rq.connection).verdict
    )

    assert {r.item_id: r.rule for r in capped}[item.id] == import_item_reaper.RULE_CAP
    ended = await _reload(item.id)
    assert (ended.status, ended.error_code) == ("failed", _LOST)


async def test_a_retry_starts_the_caps_clock_again():
    """User's Q2 condition: a failed item whose last change is over six
    hours old, once retried, is pending under a fresh clock, so the cap
    leaves it."""
    org_id, user_id, item, _ = await _pending("import-reap-retry-clock")
    async with UnitOfWork() as uow:
        await uow.knowledge.finish_import_item(
            item.id, item.import_event_id, status="failed", error_code=_LOST, error_message="x"
        )
        await uow.commit()
    await _set(item.id, updated_at=text("now() - interval '7 hours'"))
    before = (await _reload(item.id)).updated_at

    await knowledge_service.retry_import_item(item.id, org_id, user_id)

    retried = await _reload(item.id)
    assert retried.status == "pending"
    assert retried.updated_at > before

    async def lost(_job_id: str) -> str:
        return JOB_UNKNOWN

    capped = await import_item_reaper.reap_import_items_past_cap(_EVERY_ITEM, lost)
    assert item.id not in {r.item_id for r in capped}
    assert (await _reload(item.id)).status == "pending"


async def test_a_database_error_in_the_import_reaper_is_logged_and_swallowed(monkeypatch, caplog):
    """Both passes fail, both are logged, and the call returns, so the
    dispatcher's loop goes on (test_outbox_dispatcher.py's tick test runs
    it after the claim reaper, with the same inspector)."""

    async def broken(*args, **kwargs):
        raise ConnectionError("fake database outage")

    monkeypatch.setattr(import_item_reaper, "reap_lost_import_items", broken)
    monkeypatch.setattr(import_item_reaper, "reap_import_items_past_cap", broken)
    connection = Redis.from_url(settings.redis_url)

    try:
        with caplog.at_level(logging.WARNING, logger=outbox_dispatcher.logger.name):
            await outbox_dispatcher._reap_lost_import_items(RunJobInspector(connection))
    finally:
        connection.close()

    messages = [r.getMessage() for r in caplog.records]
    assert any("import item reaper failed" in m for m in messages)
    assert any("import item cap reaper failed" in m for m in messages)


# --- races, bounds and the shared job id --------------------------------------


async def test_an_item_the_job_ends_between_the_read_and_the_write_keeps_its_ending():
    """The job imports the item after the reaper read it pending and before
    the reaper's write (here, while RQ is asked): the write names the status
    and event it read, so it matches nothing."""
    _org, _user, item, job_id = await _pending("import-reap-race")

    async def the_job_finishes_meanwhile(asked: str) -> str | None:
        if asked == job_id:
            async with UnitOfWork() as uow:
                await uow.knowledge.finish_import_item(
                    item.id, item.import_event_id, status="approved"
                )
                await uow.commit()
            return JOB_FINISHED
        return None

    reaped = await import_item_reaper.reap_lost_import_items(
        _EVERY_ITEM, the_job_finishes_meanwhile
    )

    assert item.id not in {r.item_id for r in reaped}
    ended = await _reload(item.id)
    assert (ended.status, ended.error_code) == ("approved", None)


async def test_a_pass_takes_at_most_its_batch_oldest_first():
    """Two items older than any other (changed in 2000): a batch of one
    fails the older only."""
    _o1, _u1, older, _ = await _pending("import-reap-older")
    _o2, _u2, newer, _ = await _pending("import-reap-newer")
    await _set(older.id, updated_at=text("'2000-01-01'::timestamptz"))
    await _set(newer.id, updated_at=text("'2000-01-02'::timestamptz"))

    async def lost(_job_id: str) -> str:
        return JOB_UNKNOWN

    reaped = await import_item_reaper.reap_lost_import_items(1, lost)

    assert [r.item_id for r in reaped] == [older.id]
    assert (await _reload(newer.id)).status == "pending"
    await import_item_reaper.reap_lost_import_items(_EVERY_ITEM, lost)


async def test_the_reapers_job_id_and_arguments_are_the_dispatchers():
    """The id the reaper asks RQ about is the id the dispatcher enqueued
    the job under, and the job gets its event id as its token."""
    document_id, batch_id, event_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    event = types.SimpleNamespace(
        id=event_id, payload={"document_id": str(document_id), "batch_id": str(batch_id)}
    )

    queue, _job, args, job_id = outbox_dispatcher._knowledge_document_uploaded_dispatch(event)

    assert queue == "workflow"
    assert args == (str(document_id), str(batch_id), str(event_id))
    assert job_id == knowledge_service.knowledge_import_job_id(document_id, event_id)
    assert job_id == f"knowledge_import_{document_id}_{event_id}"


# --- a dead letter -------------------------------------------------------------


async def test_a_dead_lettered_event_fails_its_item_as_dispatch_failed(monkeypatch):
    """The event's job is never enqueued: on the last failed attempt the
    dispatcher's dead-letter transaction fails the item waiting on it."""
    _org, _user, item, _ = await _pending("import-dead-letter", dispatched=False)
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(OutboxEvent)
            .where(OutboxEvent.id == item.import_event_id)
            .values(attempt_count=outbox_dispatcher.MAX_ATTEMPTS - 1)
        )
        await uow.commit()
    await backdate_outbox_events(ids=[item.import_event_id])

    def broken_dispatch(event):
        raise RuntimeError("route builder broke")

    monkeypatch.setitem(
        outbox_dispatcher._ROUTES,
        (AGGREGATE_DOCUMENT, EVENT_KNOWLEDGE_DOCUMENT_UPLOADED),
        broken_dispatch,
    )
    await outbox_dispatcher._dispatch_claimed_event({}, item.import_event_id)

    async with UnitOfWork() as uow:
        event = await uow.session.get(OutboxEvent, item.import_event_id)
    assert event is not None and event.status == "failed"
    ended = await _reload(item.id)
    assert (ended.status, ended.error_code) == ("failed", import_failures.DISPATCH_FAILED)
    assert ended.error_message == import_failures.MESSAGES[import_failures.DISPATCH_FAILED]
