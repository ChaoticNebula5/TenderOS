"""PR 60: the sign-off's Request changes racing another writer on the same
gate, run together through the routes, not argued by reading.

The method is test_send_back_races.py's, and its helpers are copied from
there (this codebase's convention): the first writer is paused inside its
own transaction, holding the gate's row lock; the second is started, and
the test waits until Postgres shows it waiting on a lock; then the first is
released, and both answers and what was written are read.

- Two sign-off send-backs naming different steps: the first wins; the
  second is a 409 GATE_ALREADY_DECIDED, not a replay (the replay compares
  the step too). One audit row, one outbox event, the first's step.
- The same sign-off send-back twice: the second is the first's answer
  replayed.
- A sign-off send-back against an approve, each order: the first wins, the
  second is a 409, one outbox event.
- A sign-off send-back against a cancel, each order: no deadlock (the
  decision never locks the run's row). Either the gate ends
  changes_requested on a cancelled run and its resume is refused, or the
  cancel closed the gate and the send-back is a 409.

Every value is fake.
"""

import asyncio
import contextlib
import uuid

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select, text
from tenderos_api.main import app
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.repositories.gates import CLOSED_BY_CANCEL_PAYLOAD, GateRepository
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import EVENT_GATE_DECISION_RECORDED
from tenderos_backend.domain.services import workflow_service
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key

pytestmark = pytest.mark.asyncio

NOTE = "Add the 2025 framework contract."
WAIVER = "The client accepted the open items in writing."


async def _pending_sign_off(tender_id: uuid.UUID) -> uuid.UUID:
    gate_id = uuid.uuid4()
    summary = {"ready": False, "blockers": [], "counts": None, "degraded_stages": []}
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(tender_id, "v1", {})
        await uow.gates.create(
            gate_id,
            tender_id,
            run.id,
            derive_gate_key("final_readiness", 0),
            "final_readiness",
            build_gate_payload(gate_id, "final_readiness", run.id, targets=[], summary=summary),
        )
        await uow.commit()
    return gate_id


@contextlib.asynccontextmanager
async def _api_sign_off():
    """An HTTP client, its owner's auth header, a pending sign-off on the
    owner's tender with a readiness report stored (an approval compares
    against the latest), and the run's id."""
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-TenderOS-Client": "web"},
    ) as client:
        registered = await client.post(
            "/auth/register",
            json={
                "email": f"sign-off-race-{uuid.uuid4().hex[:8]}@example.com",
                # A throwaway account: the token below is all the test uses.
                "password": uuid.uuid4().hex,
                "organization_name": "Sign-off Race Org",
                "display_name": "Test User",
            },
        )
        auth = {"Authorization": f"Bearer {registered.json()['access_token']}"}
        org_id = uuid.UUID(registered.json()["organization_id"])
        tender = await client.post(
            f"/organizations/{org_id}/tenders", json={"name": "Sign-off Race RFP"}, headers=auth
        )
        tender_id = uuid.UUID(tender.json()["id"])
        gate_id = await _pending_sign_off(tender_id)
        generated = await client.post(f"/tenders/{tender_id}/readiness/generate", headers=auth)
        assert generated.status_code == 200, generated.text
        async with UnitOfWork() as uow:
            gate = await uow.gates.get(gate_id)
            assert gate is not None
            run_id = gate.workflow_run_id
        yield client, auth, gate_id, run_id


def _decide(
    client: AsyncClient, auth: dict, gate_id: uuid.UUID, decision: str, key: str, step=None
):
    body: dict = {"decision": decision}
    if decision == "request_changes":
        body |= {"notes": NOTE, "send_back_to": step}
    else:
        body |= {"notes": WAIVER, "waive": True}
    return client.post(
        f"/gates/{gate_id}/decision", json=body, headers={**auth, "Idempotency-Key": key}
    )


def _cancel(client: AsyncClient, auth: dict, run_id: uuid.UUID):
    return client.post(f"/workflow-runs/{run_id}/cancel", headers=auth)


def _paused(monkeypatch, method: str, *, before: bool) -> tuple[asyncio.Event, asyncio.Event]:
    """Wrap GateRepository.<method> so it stops, inside its caller's
    transaction, before or after its own statement. Only the first call
    stops; a later one (the loser re-reading) runs straight on."""
    held, release = asyncio.Event(), asyncio.Event()
    original = getattr(GateRepository, method)

    async def wrapped(self, *args, **kwargs):
        first = not held.is_set()
        if before and first:
            held.set()
            await release.wait()
        result = await original(self, *args, **kwargs)
        if not before and first:
            held.set()
            await release.wait()
        return result

    monkeypatch.setattr(GateRepository, method, wrapped)
    return held, release


_LOCKED_READ_WAITING = text(
    "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' "
    "AND query ILIKE '%FROM approval_gates%' AND query ILIKE '%FOR UPDATE%'"
)
_GATE_UPDATE_WAITING = text(
    "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' "
    "AND query ILIKE 'UPDATE approval_gates%'"
)


async def _waiting_on(query, task: asyncio.Task, what: str) -> None:
    for _ in range(200):
        if task.done():
            break
        async with UnitOfWork() as uow:
            if (await uow.session.execute(query)).scalar_one() > 0:
                return
        await asyncio.sleep(0.05)
    raise AssertionError(f"{what}: {task!r}")


async def _race(monkeypatch, first, second, *, first_pause: str, first_before: bool, wait_query):
    held, release = _paused(monkeypatch, first_pause, before=first_before)
    first_task = asyncio.create_task(first())
    second_task: asyncio.Task | None = None
    try:
        await asyncio.wait_for(held.wait(), 10)
        second_task = asyncio.create_task(second())
        await _waiting_on(wait_query, second_task, "the second writer never waited on the gate")
    except BaseException:
        # Let the paused writer go and both requests end before the failure
        # is reported, or teardown waits on its locks for ever.
        release.set()
        pending = [t for t in (first_task, second_task) if t is not None]
        await asyncio.wait(pending, timeout=20)
        raise
    release.set()
    return await asyncio.wait_for(asyncio.gather(first_task, second_task), 20)


async def _what_remains(gate_id: uuid.UUID) -> tuple[str, str | None, str | None, int, int]:
    """The gate's status, its decision, the step it was sent back to, its
    GateDecisionRecorded outbox rows, and its gate_sent_back audit rows."""
    async with UnitOfWork() as uow:
        gate = await uow.gates.get(gate_id)
        assert gate is not None
        outbox = await uow.session.execute(
            select(func.count())
            .select_from(OutboxEvent)
            .where(
                OutboxEvent.aggregate_id == gate_id,
                OutboxEvent.event_type == EVENT_GATE_DECISION_RECORDED,
            )
        )
        audit = await uow.session.execute(
            select(func.count())
            .select_from(AuditEvent)
            .where(AuditEvent.target_id == gate_id, AuditEvent.action == "gate_sent_back")
        )
        payload = gate.decision_payload or {}
        return (
            gate.status,
            payload.get("decision"),
            payload.get("send_back_to"),
            outbox.scalar_one(),
            audit.scalar_one(),
        )


async def _run_status(run_id: uuid.UUID) -> str:
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
    assert run is not None
    return run.status


# --- two sign-off send-backs ------------------------------------------------


async def test_two_sign_off_send_backs_with_different_steps(monkeypatch):
    """Mutation 12's killer: a replay must match the step too, or the second
    would be answered with the first's decision as if it were its own."""
    async with _api_sign_off() as (client, auth, gate_id, _run_id):
        first, second = await _race(
            monkeypatch,
            lambda: _decide(client, auth, gate_id, "request_changes", "one", "compliance"),
            lambda: _decide(client, auth, gate_id, "request_changes", "two", "pricing"),
            first_pause="record_decision",
            first_before=True,
            wait_query=_LOCKED_READ_WAITING,
        )

    assert first.status_code == 200, first.text
    assert second.status_code == 409, second.text
    assert second.json()["error"]["code"] == "GATE_ALREADY_DECIDED"
    assert await _what_remains(gate_id) == (
        "changes_requested",
        "request_changes",
        "compliance",
        1,
        1,
    )


async def test_the_same_sign_off_send_back_twice_is_a_replay(monkeypatch):
    async with _api_sign_off() as (client, auth, gate_id, _run_id):
        first, second = await _race(
            monkeypatch,
            lambda: _decide(client, auth, gate_id, "request_changes", "one", "team"),
            lambda: _decide(client, auth, gate_id, "request_changes", "two", "team"),
            first_pause="record_decision",
            first_before=True,
            wait_query=_LOCKED_READ_WAITING,
        )

    assert (first.status_code, second.status_code) == (200, 200), (first.text, second.text)
    assert second.json()["decision_payload"] == first.json()["decision_payload"]
    assert await _what_remains(gate_id) == ("changes_requested", "request_changes", "team", 1, 1)


# --- against an approve ------------------------------------------------------


@pytest.mark.parametrize(
    ("winner", "loser", "status", "step"),
    [
        ("approve", "request_changes", "approved", None),
        ("request_changes", "approve", "changes_requested", "requirements"),
    ],
)
async def test_sign_off_send_back_against_approve(monkeypatch, winner, loser, status, step):
    async with _api_sign_off() as (client, auth, gate_id, _run_id):
        won, lost = await _race(
            monkeypatch,
            lambda: _decide(client, auth, gate_id, winner, "first", "requirements"),
            lambda: _decide(client, auth, gate_id, loser, "second", "requirements"),
            first_pause="record_decision",
            first_before=True,
            wait_query=_LOCKED_READ_WAITING,
        )

    assert won.status_code == 200, won.text
    assert lost.status_code == 409, lost.text
    assert lost.json()["error"]["code"] == "GATE_ALREADY_DECIDED"
    sent_back_rows = 1 if winner == "request_changes" else 0
    assert await _what_remains(gate_id) == (status, winner, step, 1, sent_back_rows)


# --- against a cancel --------------------------------------------------------


async def test_sign_off_send_back_against_cancel_the_send_back_holds_the_gate(monkeypatch):
    """Mutation 17's killer: the send-back holds the gate; the cancel updates
    the run's row and waits on the gate. Both finish, no deadlock, and the
    redo never starts: the resume is refused on a cancelled run."""
    async with _api_sign_off() as (client, auth, gate_id, run_id):
        sent_back, cancelled = await _race(
            monkeypatch,
            lambda: _decide(client, auth, gate_id, "request_changes", "send-back", "team"),
            lambda: _cancel(client, auth, run_id),
            first_pause="record_decision",
            first_before=True,
            wait_query=_GATE_UPDATE_WAITING,
        )

    assert sent_back.status_code == 200, sent_back.text
    assert (cancelled.status_code, cancelled.json()["status"]) == (200, "cancelled")
    assert await _what_remains(gate_id) == ("changes_requested", "request_changes", "team", 1, 1)
    assert await _run_status(run_id) == "cancelled"
    assert await workflow_service.claim_run_for_resume(run_id, gate_id) is False


async def test_sign_off_send_back_against_cancel_the_cancel_holds_the_gate(monkeypatch):
    async with _api_sign_off() as (client, auth, gate_id, run_id):
        cancelled, sent_back = await _race(
            monkeypatch,
            lambda: _cancel(client, auth, run_id),
            lambda: _decide(client, auth, gate_id, "request_changes", "send-back", "team"),
            first_pause="close_pending_for_run",
            first_before=False,
            wait_query=_LOCKED_READ_WAITING,
        )

    assert (cancelled.status_code, cancelled.json()["status"]) == (200, "cancelled")
    assert sent_back.status_code == 409, sent_back.text
    assert sent_back.json()["error"]["code"] == "GATE_ALREADY_DECIDED"
    assert await _what_remains(gate_id) == ("rejected", None, None, 0, 0)
    async with UnitOfWork() as uow:
        gate = await uow.gates.get(gate_id)
    assert gate is not None and gate.decision_payload == CLOSED_BY_CANCEL_PAYLOAD
