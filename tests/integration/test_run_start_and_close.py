"""A run's start against a write that ends something: the bid being closed,
or the run before it being cancelled.

The start locks the bid's row first and reads its status under the lock
(workflow_service.create_workflow_run), and a close takes the same lock first
(tender_service.update_tender). So of the two at the same moment the second
waits for the first and is judged against what it committed: a run is there
before the bid closes, or the start is refused. Both can never pass.

A cancel ends the run the start would collide with. The start then holds the
bid's row and waits for the cancel at the one-active-run index, while the
cancel inserts its audit row, which references the bid. The start's lock is
FOR NO KEY UPDATE, which lets that insert through: under FOR UPDATE each
would wait for the other.

No sleeps: the first writer is held inside its transaction, the second is
started, and the test waits until Postgres shows it waiting on a lock
(_lock_waits.py). What the route answers is
tests/route/test_workflow_routes.py's.
"""

import asyncio
import uuid

import pytest
from _helpers import make_ready_run_inputs
from _lock_waits import first_then_second, pause_once
from sqlalchemy import func, select
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.workflow import WorkflowRun
from tenderos_backend.db.repositories.tenders import TenderRepository
from tenderos_backend.db.repositories.workflow import WorkflowRepository
from tenderos_backend.db.session import get_session
from tenderos_backend.domain.events.outbox_events import EVENT_WORKFLOW_RUN_CREATED
from tenderos_backend.domain.services import tender_service, workflow_service

pytestmark = pytest.mark.asyncio


async def _ready():
    email = f"close-{uuid.uuid4().hex[:8]}@example.com"
    return await make_ready_run_inputs(email, f"{email} org", f"{email} tender")


def _start(registered, tender):
    return workflow_service.create_workflow_run(
        tender.id, registered.organization.id, registered.user.id
    )


def _close(registered, tender):
    return tender_service.update_tender(
        tender.id, actor_user_id=registered.user.id, status="submitted"
    )


async def _written(tender_id: uuid.UUID) -> tuple[str, int, int, int]:
    """The bid's status, and its runs, their outbox rows and their audit
    rows."""
    async with get_session() as session:
        status = await session.scalar(select(Tender.status).where(Tender.id == tender_id))
        runs = await session.scalar(
            select(func.count()).select_from(WorkflowRun).where(WorkflowRun.tender_id == tender_id)
        )
        events = await session.scalar(
            select(func.count())
            .select_from(OutboxEvent)
            .where(
                OutboxEvent.event_type == EVENT_WORKFLOW_RUN_CREATED,
                OutboxEvent.payload["tender_id"].astext == str(tender_id),
            )
        )
        rows = await session.scalar(
            select(func.count())
            .select_from(AuditEvent)
            .where(
                AuditEvent.tender_id == tender_id,
                AuditEvent.action == "create_workflow_run",
            )
        )
    return status, runs, events, rows


def _waited_for_the_bid(waiting_sql: list[str]) -> bool:
    return any("FROM tenders" in sql and "FOR NO KEY UPDATE" in sql for sql in waiting_sql)


async def test_a_start_that_meets_a_close_waits_for_it_and_is_refused(monkeypatch):
    registered, tender = await _ready()
    reached, release = pause_once(monkeypatch, TenderRepository, "update", after=True)

    closed, refused, waiting_sql = await first_then_second(
        asyncio.create_task(_close(registered, tender)),
        reached,
        release,
        lambda: _start(registered, tender),
        "the start did not wait for the close",
    )

    assert _waited_for_the_bid(waiting_sql), waiting_sql
    assert closed.status == "submitted"
    assert isinstance(refused, workflow_service.BidClosedError), refused
    assert refused.status == "submitted"
    assert await _written(tender.id) == ("submitted", 0, 0, 0)


async def test_a_close_that_meets_a_start_waits_for_it_and_the_run_is_there(monkeypatch):
    registered, tender = await _ready()
    reached, release = pause_once(monkeypatch, WorkflowRepository, "create_run", after=True)

    run, closed, waiting_sql = await first_then_second(
        asyncio.create_task(_start(registered, tender)),
        reached,
        release,
        lambda: _close(registered, tender),
        "the close did not wait for the start",
    )

    assert _waited_for_the_bid(waiting_sql), waiting_sql
    assert isinstance(run, WorkflowRun), run
    assert closed.status == "submitted"
    assert await _written(tender.id) == ("submitted", 1, 1, 1)
    # The next start is refused, for the bid and not for the run.
    with pytest.raises(workflow_service.BidClosedError):
        await _start(registered, tender)


async def test_a_start_that_meets_a_cancel_waits_for_it_and_starts(monkeypatch):
    registered, tender = await _ready()
    old = await _start(registered, tender)
    reached, release = pause_once(monkeypatch, WorkflowRepository, "update_run_status", after=True)

    cancelled, new, waiting_sql = await first_then_second(
        asyncio.create_task(
            workflow_service.cancel_workflow_run(
                old.id, registered.organization.id, registered.user.id
            )
        ),
        reached,
        release,
        lambda: _start(registered, tender),
        "the start did not wait for the cancel",
    )

    # It waited at its insert, holding the bid's row.
    assert any("INSERT INTO workflow_runs" in sql for sql in waiting_sql), waiting_sql
    assert isinstance(cancelled, WorkflowRun) and cancelled.status == "cancelled", cancelled
    assert isinstance(new, WorkflowRun) and new.id != old.id, new
