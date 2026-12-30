"""Two people, or a person and a write that ends something, at the moment a
requirement's check or its compliance check is asked for
(manual_analysis_service.request_requirement_check, request_compliance_check).

The two requests share one way in (_bid_for_check), so each test here runs
for both kinds. It takes the bid's row lock before it reads a refusal, and
holds it until the operation is stored. So of the two at the same moment the
second waits for the first and is judged against what it committed:

- two requests: one operation, one outbox event, one model call;
- a close: the check is refused, or was asked for before the bid closed;
- a set aside: the same (it moves the bid's version, which takes that lock).

No sleeps: the first writer is held inside its transaction, the second is
started, and the test waits until Postgres shows it waiting on a lock
(_lock_waits.py). What each check does when it runs is
test_requirement_check_operation.py and test_compliance_check_operation.py.
"""

import asyncio
import uuid

import pytest
import review_world
from _lock_waits import first_then_second, pause_once
from sqlalchemy import func, select
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.requirements import VerificationOutput
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.repositories.async_operations import AsyncOperationRepository
from tenderos_backend.db.repositories.tenders import TenderRepository
from tenderos_backend.db.session import get_session
from tenderos_backend.domain.events.outbox_events import EVENT_OPERATION_REQUESTED
from tenderos_backend.domain.services import (
    manual_analysis_service,
    requirement_service,
    tender_service,
)
from tenderos_backend.domain.services.manual_analysis_service import (
    BidClosedError,
    RequirementSetAsideError,
)
from tenderos_worker.jobs import operations as operation_jobs
from tenderos_worker.jobs.operations import run_operation

pytestmark = pytest.mark.asyncio


REQUIREMENT, COMPLIANCE = "requirement_check", "compliance_check"
_REQUESTS = {
    REQUIREMENT: manual_analysis_service.request_requirement_check,
    COMPLIANCE: manual_analysis_service.request_compliance_check,
}


@pytest.fixture(params=[REQUIREMENT, COMPLIANCE])
def kind(request) -> str:
    return request.param


def _ask(kind: str, world: dict, requirement_id: uuid.UUID):
    return _REQUESTS[kind](requirement_id, world["org"], world["actor"])


def _close(world: dict):
    return tender_service.update_tender(
        world["tender"], actor_user_id=world["actor"], status="submitted"
    )


def _set_aside(world: dict, requirement_id: uuid.UUID):
    return requirement_service.patch_requirement(
        requirement_id, world["org"], world["actor"], action="reject"
    )


async def _written(kind: str, world: dict, requirement_id: uuid.UUID) -> tuple[int, int, int]:
    """The requirement's checks of this kind, their outbox events, their
    history rows."""
    async with get_session() as session:
        ids = (
            (
                await session.execute(
                    select(AsyncOperation.id).where(
                        AsyncOperation.tender_id == world["tender"],
                        AsyncOperation.kind == kind,
                        AsyncOperation.target_id == requirement_id,
                    )
                )
            )
            .scalars()
            .all()
        )
        events = await session.scalar(
            select(func.count())
            .select_from(OutboxEvent)
            .where(
                OutboxEvent.event_type == EVENT_OPERATION_REQUESTED,
                OutboxEvent.aggregate_id.in_(ids),
            )
        )
        rows = await session.scalar(
            select(func.count())
            .select_from(AuditEvent)
            .where(
                AuditEvent.target_id == requirement_id,
                AuditEvent.action == f"{kind}_request",
            )
        )
    return len(ids), events, rows


def _waited_for_the_bid(waiting_sql: list[str]) -> bool:
    return any("tenders" in sql for sql in waiting_sql)


async def _asked_twice_at_once(monkeypatch, kind: str, world: dict, requirement_id: uuid.UUID):
    """Both requests' answers, once they are one operation."""
    reached, release = pause_once(
        monkeypatch, AsyncOperationRepository, "create_queued", after=True
    )

    first, second, waiting_sql = await first_then_second(
        asyncio.create_task(_ask(kind, world, requirement_id)),
        reached,
        release,
        lambda: _ask(kind, world, requirement_id),
        "the second request did not wait for the first",
    )

    assert _waited_for_the_bid(waiting_sql), waiting_sql
    assert (first.created, second.created) == (True, False), (first, second)
    assert first.operation.id == second.operation.id
    assert await _written(kind, world, requirement_id) == (1, 1, 1)
    return first, second


async def test_two_compliance_requests_at_once_are_one_operation(monkeypatch):
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)

    await _asked_twice_at_once(monkeypatch, COMPLIANCE, world, requirement_id)


async def test_two_requests_at_once_are_one_operation_and_one_model_call(monkeypatch):
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)

    first, second = await _asked_twice_at_once(monkeypatch, REQUIREMENT, world, requirement_id)

    fake = FakeLLMClient()
    fake.script(
        "requirement_verification",
        VerificationOutput,
        [
            VerificationOutput(
                reasoning_summary="The page states it.",
                mandatory_language_supported=True,
                supported_by_source=True,
                verification_confidence=0.9,
            )
        ]
        * 2,
    )
    monkeypatch.setattr(operation_jobs, "_build_llm_client", lambda _organization_id: fake)
    # Both workers are handed it, as both people would have been paid for.
    await asyncio.gather(
        run_operation(str(first.operation.id)), run_operation(str(second.operation.id))
    )
    assert len(fake.calls) == 1
    assert (await review_world.stored(requirement_id)).verified is True


async def test_a_check_that_meets_a_close_waits_for_it_and_is_refused(monkeypatch, kind):
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)
    reached, release = pause_once(monkeypatch, TenderRepository, "update", after=True)

    closed, refused, waiting_sql = await first_then_second(
        asyncio.create_task(_close(world)),
        reached,
        release,
        lambda: _ask(kind, world, requirement_id),
        "the check did not wait for the close",
    )

    assert _waited_for_the_bid(waiting_sql), waiting_sql
    assert closed.status == "submitted"
    assert isinstance(refused, BidClosedError), refused
    assert refused.status == "submitted"
    assert await _written(kind, world, requirement_id) == (0, 0, 0)


async def test_a_close_that_meets_a_check_waits_for_it_and_the_check_is_there(monkeypatch, kind):
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)
    reached, release = pause_once(
        monkeypatch, AsyncOperationRepository, "create_queued", after=True
    )

    asked, closed, waiting_sql = await first_then_second(
        asyncio.create_task(_ask(kind, world, requirement_id)),
        reached,
        release,
        lambda: _close(world),
        "the close did not wait for the check",
    )

    assert _waited_for_the_bid(waiting_sql), waiting_sql
    assert asked.created is True
    assert closed.status == "submitted"
    assert await _written(kind, world, requirement_id) == (1, 1, 1)
    # Asked again on the closed bid: the one still active is the answer.
    again = await _ask(kind, world, requirement_id)
    assert (again.created, again.operation.id) == (False, asked.operation.id)


async def test_a_check_that_meets_a_set_aside_waits_for_it_and_is_refused(monkeypatch, kind):
    """The requirement was read before the lock, still live. It is read
    again under it."""
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)
    reached, release = pause_once(monkeypatch, TenderRepository, "bump_state_version", after=True)

    aside, refused, waiting_sql = await first_then_second(
        asyncio.create_task(_set_aside(world, requirement_id)),
        reached,
        release,
        lambda: _ask(kind, world, requirement_id),
        "the check did not wait for the set aside",
    )

    assert _waited_for_the_bid(waiting_sql), waiting_sql
    assert aside.rejected_at is not None
    assert isinstance(refused, RequirementSetAsideError), refused
    assert await _written(kind, world, requirement_id) == (0, 0, 0)


async def test_a_set_aside_that_meets_a_check_waits_for_it_and_neither_blocks_the_other(
    monkeypatch, kind
):
    """The set aside holds the requirement and waits for the bid; the check
    holds the bid and takes no lock on the requirement, so there is no
    circle."""
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)
    reached, release = pause_once(
        monkeypatch, AsyncOperationRepository, "create_queued", after=True
    )

    asked, aside, waiting_sql = await first_then_second(
        asyncio.create_task(_ask(kind, world, requirement_id)),
        reached,
        release,
        lambda: _set_aside(world, requirement_id),
        "the set aside did not wait for the check",
    )

    assert _waited_for_the_bid(waiting_sql), waiting_sql
    assert asked.created is True
    assert aside.rejected_at is not None
    assert await _written(kind, world, requirement_id) == (1, 1, 1)
