"""Plan item 128 (Q4 a): the import item reaper ends an imported resume's
pending project links when their job will never end them, and never links
whose job may still run.

Real RQ on the test Redis's workflow queue and real Postgres, with the run
reaper's own registry states (_rq_registry.py) and the dispatcher's own RQ
check (outbox_dispatcher.RunJobInspector), as test_import_item_reaper.py.
Pending links are written by the real approval (import as a new person:
its ResumeMergeApproved job) or the real import (its KnowledgeDocumentUploaded
job), so the job id the reaper asks about is the one the dispatcher built.

A pass sees every pending link in the database, so these tests look only at
their own items, with a batch size large enough to reach them.
"""

import types
import uuid

import pytest
from _rq_registry import Clock, RqRegistry
from outbox_backdate import backdate_outbox_events
from redis import Redis
from sqlalchemy import text, update
from tenderos_backend.agents.schemas.knowledge import ExtractedEmployeeProfile
from tenderos_backend.db.models.knowledge import KnowledgeImportItem
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import import_failures
from tenderos_backend.domain.events.outbox_events import (
    AGGREGATE_DOCUMENT,
    AGGREGATE_KNOWLEDGE_IMPORT_ITEM,
    EVENT_KNOWLEDGE_DOCUMENT_UPLOADED,
    EVENT_RESUME_MERGE_APPROVED,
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

pytestmark = pytest.mark.asyncio

_EVERY_ITEM = 10_000
_DEAD_REDIS_URL = "redis://127.0.0.1:1/0"
_LOST = import_failures.WORKER_LOST
_PAST_THE_CAP = "now() - interval '6 hours 1 minute'"


@pytest.fixture
def rq():
    jobs = RqRegistry()
    yield jobs
    jobs.cleanup()


async def _pending_links(label: str, dispatched: bool = True):
    """A resume item in review imported as a new person: approved, its
    links pending under the ResumeMergeApproved event the approval wrote,
    that event marked dispatched unless told otherwise. Returns (org id,
    user id, item, the links' job id)."""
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
    batch = await knowledge_service.create_import_batch(org_id, "bulk_resumes", None, user_id)
    profile = ExtractedEmployeeProfile(name="Avery Quill", confidence=0.9)
    async with UnitOfWork() as uow:
        item = await uow.knowledge.create_import_item(
            batch_id=batch.id,
            source_ref=knowledge_service.resume_source_ref(document.id, document.filename),
            extracted_payload=profile.model_dump(),
            source_document_id=document.id,
        )
        await uow.knowledge.update_import_item(item.id, status="needs_review")
        await uow.commit()
    candidates = await knowledge_service.list_resume_candidates(batch.id)
    await knowledge_service.import_item_as_new_employee(
        item.id, org_id, user_id, candidates[item.id].fingerprint
    )
    approved = await _reload(item.id)
    assert approved.project_links_status == "pending"
    assert approved.project_links_event_id is not None
    if dispatched:
        await _dispatched(approved.project_links_event_id)
    return (
        org_id,
        user_id,
        approved,
        knowledge_service.resume_merge_job_id(item.id, approved.project_links_event_id),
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
    reaped = await import_item_reaper.reap_lost_project_links(_EVERY_ITEM, inspector.verdict)
    return {r.item_id: r for r in reaped}


async def _links(item_id: uuid.UUID) -> tuple:
    item = await _reload(item_id)
    return (item.project_links_status, item.project_links_error_code)


# --- lost: RQ says the job will never end the links -----------------------------


@pytest.mark.parametrize(
    ("where", "rule"),
    [("failed", JOB_FAILED), ("canceled", JOB_CANCELED), ("finished", JOB_FINISHED)],
)
async def test_a_job_rq_will_never_run_again_fails_the_links_as_worker_lost(rq, where, rule):
    """Design test 12. A finished job with its links still pending returned
    without ending them (the job always ends them, or raises). The item
    itself stays approved."""
    _org, _user, item, job_id = await _pending_links(f"links-reap-{where}")
    getattr(rq, where)(job_id)

    reaped = await _reap(rq)

    assert reaped[item.id] == import_item_reaper.ReapedImportItem(item.id, _LOST, rule, job_id)
    assert await _links(item.id) == ("failed", _LOST)
    assert (await _reload(item.id)).status == "approved"
    assert item.id not in await _reap(rq), "failed links are not reaped again"


async def test_a_dispatched_job_unknown_to_rq_fails_the_links_at_once(rq):
    _org, _user, item, _job_id = await _pending_links("links-reap-unknown")

    reaped = await _reap(rq)

    assert reaped[item.id].rule == JOB_UNKNOWN
    assert await _links(item.id) == ("failed", _LOST)


async def test_a_lost_worker_fails_the_links_on_the_second_look_only(rq):
    _o1, _u1, dead, dead_job = await _pending_links("links-reap-dead-worker")
    _o2, _u2, alive, alive_job = await _pending_links("links-reap-alive-worker")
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
    assert await _links(dead.id) == ("failed", _LOST)
    assert alive.id not in second
    assert await _links(alive.id) == ("pending", None)


async def test_a_new_imports_links_are_asked_about_by_its_import_job(rq):
    """A new import's links wait on the import's own job
    (knowledge_import_job_id), not a merge job: a failed import job fails
    them; RQ is asked about exactly that id."""
    _org, _user, item, _merge_job = await _pending_links("links-reap-import-job")
    document_id = item.source_document_id
    import_event = uuid.uuid4()
    async with UnitOfWork() as uow:
        uow.session.add(
            OutboxEvent(
                id=import_event,
                aggregate_type=AGGREGATE_DOCUMENT,
                aggregate_id=document_id,
                event_type=EVENT_KNOWLEDGE_DOCUMENT_UPLOADED,
                payload={"document_id": str(document_id), "batch_id": str(item.batch_id)},
                idempotency_key=uuid.uuid4().hex,
                status="dispatched",
            )
        )
        await uow.commit()
    await _set(item.id, project_links_event_id=import_event)
    job_id = knowledge_service.knowledge_import_job_id(document_id, import_event)
    rq.failed(job_id)

    reaped = await _reap(rq)

    assert reaped[item.id] == import_item_reaper.ReapedImportItem(
        item.id, _LOST, JOB_FAILED, job_id
    )


# --- left alone ----------------------------------------------------------------


@pytest.mark.parametrize("where", ["live", "queued", "scheduled"])
async def test_a_job_that_may_still_run_keeps_its_links_pending(rq, where):
    """Design test 13."""
    _org, _user, item, job_id = await _pending_links(f"links-reap-{where}")
    if where == "live":
        rq.started(job_id, live=True)
    else:
        getattr(rq, where)(job_id)

    assert item.id not in await _reap(rq)
    assert await _links(item.id) == ("pending", None)


async def test_links_whose_event_is_not_dispatched_yet_are_left_alone(rq):
    _org, _user, item, _job_id = await _pending_links("links-reap-undispatched", dispatched=False)

    assert item.id not in await _reap(rq)
    assert await _links(item.id) == ("pending", None)


async def test_a_retried_items_links_are_not_failed_for_the_old_events_loss():
    """Design test 16: the reaper read the links pending under the
    approval's event; meanwhile they failed and a person retried them (a
    new event). The reaper's write names the event it read and matches
    nothing; the retry's pending state stands."""
    org_id, user_id, item, job_id = await _pending_links("links-reap-retried")
    old_event = item.project_links_event_id

    async def retried_meanwhile(asked: str) -> str | None:
        if asked == job_id:
            async with UnitOfWork() as uow:
                await uow.knowledge.end_project_links(
                    item.id, old_event, "failed", import_failures.PROVIDER_TIMEOUT
                )
                await uow.commit()
            await knowledge_service.retry_project_links(item.id, org_id, user_id)
            return JOB_FAILED
        return None

    reaped = await import_item_reaper.reap_lost_project_links(_EVERY_ITEM, retried_meanwhile)

    assert item.id not in {r.item_id for r in reaped}
    retried = await _reload(item.id)
    assert (retried.project_links_status, retried.project_links_error_code) == ("pending", None)
    assert retried.project_links_event_id != old_event


# --- the cap ---------------------------------------------------------------------


@pytest.mark.parametrize("case", ["no event", "event row pruned", "event not dispatched"])
async def test_links_past_the_cap_whose_job_rq_cannot_see_are_failed(rq, case):
    """Design test 14: no event to build a job id from, an outbox row the
    retention deleted, or an event never enqueued: the cap fails them."""
    _org, _user, item, _job_id = await _pending_links(
        f"links-cap-{case.replace(' ', '-')}", dispatched=case != "event not dispatched"
    )
    await _set(item.id, project_links_updated_at=text(_PAST_THE_CAP))
    if case == "no event":
        await _set(item.id, project_links_event_id=None)
    elif case == "event row pruned":
        async with UnitOfWork() as uow:
            event = await uow.session.get(OutboxEvent, item.project_links_event_id)
            await uow.session.delete(event)
            await uow.commit()

    capped = await import_item_reaper.reap_project_links_past_cap(
        _EVERY_ITEM, RunJobInspector(rq.connection).verdict
    )

    assert {r.item_id: r.rule for r in capped}[item.id] == import_item_reaper.RULE_CAP
    assert await _links(item.id) == ("failed", _LOST)


@pytest.mark.parametrize("where", ["queued", "live", "scheduled"])
async def test_links_past_the_cap_whose_job_may_still_run_are_left_alone(rq, where):
    _org, _user, item, job_id = await _pending_links(f"links-cap-{where}")
    await _set(item.id, project_links_updated_at=text(_PAST_THE_CAP))
    if where == "live":
        rq.started(job_id, live=True)
    else:
        getattr(rq, where)(job_id)

    capped = await import_item_reaper.reap_project_links_past_cap(
        _EVERY_ITEM, RunJobInspector(rq.connection).verdict
    )

    assert item.id not in {r.item_id for r in capped}
    assert await _links(item.id) == ("pending", None)


async def test_fresh_links_are_not_capped_and_redis_down_still_caps_old_ones():
    """The links passes in the dispatcher's tick: the RQ rule fails its
    pass with Redis down (logged), and the cap, which needs no Redis, fails
    links pending for over six hours and leaves fresh ones."""
    _o1, _u1, old, _ = await _pending_links("links-cap-old")
    _o2, _u2, fresh, _ = await _pending_links("links-cap-fresh")
    await _set(old.id, project_links_updated_at=text(_PAST_THE_CAP))
    dead = Redis.from_url(_DEAD_REDIS_URL, socket_connect_timeout=0.5, socket_timeout=0.5)

    try:
        await outbox_dispatcher._reap_lost_import_items(RunJobInspector(dead))
    finally:
        dead.close()

    assert await _links(old.id) == ("failed", _LOST)
    assert await _links(fresh.id) == ("pending", None)


async def test_a_retry_starts_the_links_caps_clock_again():
    org_id, user_id, item, _ = await _pending_links("links-cap-retry-clock")
    async with UnitOfWork() as uow:
        await uow.knowledge.end_project_links(
            item.id, item.project_links_event_id, "failed", import_failures.WORKER_LOST
        )
        await uow.commit()
    await _set(item.id, project_links_updated_at=text("now() - interval '7 hours'"))

    await knowledge_service.retry_project_links(item.id, org_id, user_id)

    async def lost(_job_id: str) -> str:
        return JOB_UNKNOWN

    capped = await import_item_reaper.reap_project_links_past_cap(_EVERY_ITEM, lost)
    assert item.id not in {r.item_id for r in capped}
    assert await _links(item.id) == ("pending", None)


# --- the dead letter, and the job id the dispatcher builds -----------------------


async def test_a_dead_lettered_merge_event_fails_its_links_as_dispatch_failed(monkeypatch):
    """Design test 15: the event's job is never enqueued: on the last
    failed attempt the dispatcher's dead-letter transaction fails the links
    waiting on it. The item stays approved."""
    _org, _user, item, _ = await _pending_links("links-dead-letter", dispatched=False)
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(OutboxEvent)
            .where(OutboxEvent.id == item.project_links_event_id)
            .values(attempt_count=outbox_dispatcher.MAX_ATTEMPTS - 1)
        )
        await uow.commit()
    await backdate_outbox_events(ids=[item.project_links_event_id])

    def broken_dispatch(event):
        raise RuntimeError("route builder broke")

    monkeypatch.setitem(
        outbox_dispatcher._ROUTES,
        (AGGREGATE_KNOWLEDGE_IMPORT_ITEM, EVENT_RESUME_MERGE_APPROVED),
        broken_dispatch,
    )
    await outbox_dispatcher._dispatch_claimed_event({}, item.project_links_event_id)

    async with UnitOfWork() as uow:
        event = await uow.session.get(OutboxEvent, item.project_links_event_id)
    assert event is not None and event.status == "failed"
    assert await _links(item.id) == ("failed", import_failures.DISPATCH_FAILED)
    assert (await _reload(item.id)).status == "approved"


async def test_the_reapers_merge_job_id_and_arguments_are_the_dispatchers():
    """The id the reaper asks RQ about is the id the dispatcher enqueued
    the merge job under (unchanged from before this change), and the job
    gets its event id as its token."""
    item_id, event_id = uuid.uuid4(), uuid.uuid4()
    event = types.SimpleNamespace(id=event_id, payload={"import_item_id": str(item_id)})

    queue, _job, args, job_id = outbox_dispatcher._resume_merge_approved_dispatch(event)

    assert queue == "workflow"
    assert args == (str(item_id), str(event_id))
    assert job_id == knowledge_service.resume_merge_job_id(item_id, event_id)
    assert job_id == f"resume_merge_{item_id}_{event_id}"
