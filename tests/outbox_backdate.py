"""Make outbox events a test has just written eligible for its dispatch.

An event's available_at is stamped by Postgres (now()) when it is written,
and the dispatcher takes only events with available_at <= now(). The
database clock on the local Docker VM can step back by more than the few
milliseconds between a test's write and its dispatch; the event just written
is then not yet eligible, the dispatch passes it by, and a test that asserts
it was claimed or dispatched fails. Seen twice in a full integration shard
(11 Nov and 8 Dec 2026) in test_operations_api.py's dead-letter test, and
shown by moving an event's available_at one second ahead.

Each test that writes an event, dispatches it and asserts on its delivery
backdates the events it names before the dispatch. Production needs nothing:
there a step back only delays an event to a later poll.
"""

import uuid
from collections.abc import Iterable
from datetime import timedelta

from sqlalchemy import func, or_, update
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.unit_of_work import UnitOfWork

BACKDATE = timedelta(minutes=1)


async def backdate_outbox_events(
    *,
    ids: Iterable[uuid.UUID] = (),
    aggregate_ids: Iterable[uuid.UUID] = (),
    by: timedelta = BACKDATE,
) -> int:
    """Set available_at to the database's now() minus `by` on the events
    named by id, and on every event of the aggregates named. Fails when
    nothing matches, or when an id names no event, so a wrong name cannot
    leave a test exposed without saying so. Returns the number of rows."""
    ids, aggregate_ids = list(ids), list(aggregate_ids)
    async with UnitOfWork() as uow:
        result = await uow.session.execute(
            update(OutboxEvent)
            .where(or_(OutboxEvent.id.in_(ids), OutboxEvent.aggregate_id.in_(aggregate_ids)))
            .values(available_at=func.now() - by)
            .returning(OutboxEvent.id)
        )
        updated = set(result.scalars().all())
        await uow.commit()
    missing = set(ids) - updated
    assert not missing, f"no outbox event with id {sorted(map(str, missing))}"
    assert updated, "no outbox event matched"
    return len(updated)
