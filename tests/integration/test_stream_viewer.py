"""PR 48 (decision 0144, user Q2): an open event stream ends at its next poll
once its viewer is no longer an active member of the organization, removed
or deactivated, checked in the same unit of work as the poll's event query.

Driven directly through the workflow stream's generator, with the poll
interval set to 0, so nothing here waits in real time: each anext() is one
poll. Real Postgres; every value is fake.
"""

import uuid

import pytest
from sqlalchemy import update
from stream_facts import member_of
from tenderos_api import outbox_stream
from tenderos_api.routes.workflow import _workflow_progress_stream
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.user import User
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import membership_service

pytestmark = pytest.mark.asyncio

HEARTBEAT = ": heartbeat\n\n"


@pytest.fixture(autouse=True)
def _no_wait_between_polls(monkeypatch):
    monkeypatch.setattr(outbox_stream, "POLL_INTERVAL_SECONDS", 0)


async def _run() -> tuple[uuid.UUID, uuid.UUID]:
    """A run on a tender of a new organization: (organization id, run id)."""
    async with get_session() as session:
        org = Organization(name=f"Stream Viewer Org {uuid.uuid4().hex[:8]}")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="Stream Viewer Tender")
        session.add(tender)
        await session.flush()
        await session.commit()
        org_id, tender_id = org.id, tender.id
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(tender_id, "v1", {})
        await uow.commit()
    return org_id, run.id


async def test_the_stream_keeps_running_while_the_viewer_is_a_member():
    org_id, run_id = await _run()
    viewer = await member_of(org_id)
    gen = await _workflow_progress_stream(run_id, viewer)

    assert [await anext(gen) for _ in range(3)] == [HEARTBEAT] * 3
    await gen.aclose()


async def test_the_stream_ends_at_the_next_poll_after_the_viewer_is_removed():
    org_id, run_id = await _run()
    viewer = await member_of(org_id)
    gen = await _workflow_progress_stream(run_id, viewer)
    assert await anext(gen) == HEARTBEAT

    await membership_service.remove_member(org_id, viewer.user_id, actor_user_id=uuid.uuid4())

    with pytest.raises(StopAsyncIteration):
        await anext(gen)


async def test_the_stream_ends_at_the_next_poll_after_the_viewer_is_deactivated():
    org_id, run_id = await _run()
    viewer = await member_of(org_id)
    gen = await _workflow_progress_stream(run_id, viewer)
    assert await anext(gen) == HEARTBEAT

    async with get_session() as session:
        await session.execute(update(User).where(User.id == viewer.user_id).values(is_active=False))
        await session.commit()

    with pytest.raises(StopAsyncIteration):
        await anext(gen)


async def test_a_stream_for_a_non_member_ends_at_its_first_poll():
    org_id, run_id = await _run()
    other_org, _ = await _run()
    outsider = await member_of(other_org)
    gen = await _workflow_progress_stream(
        run_id, outbox_stream.StreamViewer(user_id=outsider.user_id, organization_id=org_id)
    )

    with pytest.raises(StopAsyncIteration):
        await anext(gen)
