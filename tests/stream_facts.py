"""A viewer for an event stream (PR 48, decision 0144).

An open stream checks on every poll that its viewer is still an active
member of the organization, and ends when not (tenderos_api/outbox_stream.py).
A test that drives a stream directly gives it a real member here, made the
way the app makes one, so the stream runs for as long as the test needs.
"""

import uuid

from tenderos_api.outbox_stream import StreamViewer
from tenderos_backend.core.enums import Role
from tenderos_backend.db.unit_of_work import UnitOfWork


async def member_of(organization_id: uuid.UUID, role: Role = Role.BID_MANAGER) -> StreamViewer:
    """A new active user, a member of the organization with this role."""
    async with UnitOfWork() as uow:
        user = await uow.users.create(
            email=f"stream-viewer-{uuid.uuid4().hex}@example.com",
            password_hash="x",
            display_name="Stream Viewer",
        )
        await uow.memberships.create(organization_id, user.id, role)
        await uow.commit()
        return StreamViewer(user_id=user.id, organization_id=organization_id)


async def member_of_tender_org(tender_id: uuid.UUID) -> StreamViewer:
    """A member of the organization that owns the tender."""
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
    assert tender is not None
    return await member_of(tender.organization_id)


async def member_of_run_org(run_id: uuid.UUID) -> StreamViewer:
    """A member of the organization that owns the workflow run's tender."""
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
    assert run is not None
    return await member_of_tender_org(run.tender_id)
