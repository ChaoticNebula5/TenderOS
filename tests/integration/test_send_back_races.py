"""PR 59 (section 10): a send-back racing another writer on the same gate,
run together through the routes, not argued by reading.

The method is test_gate_decision_race.py's, and its helpers are copied from
there (this codebase's convention): the first writer is paused inside its
own transaction, holding the gate's row lock (a GateRepository method
wrapped to stop before or after its statement); the second writer is
started, and the test waits until Postgres shows it waiting on a lock; then
the first is released, and both answers and what was written are read.

- Two send-backs of one gate: the first wins; the same approver's second is
  a replay, another approver's is a 409. One outbox event, one
  gate_sent_back audit row, send-back number 1: one resume, so one
  reopened review.
- A send-back against an approve, each order: the first wins, the second
  is a 409, one outbox event.
- A send-back against a cancel, each order: no deadlock (the decision never
  locks the run's row). Either the gate ends changes_requested on a
  cancelled run and its resume is refused, or the cancel closed the gate and
  the send-back is a 409.
- No pending gate while a step runs: once a review is sent back, its run has
  no pending gate until the gate node opens the reopened one after the step.
  A decision on the sent-back gate meanwhile is a replay or a 409, never a
  second send-back. The refusal comes from the decided gate; nothing reads
  the run's status (design call (k), Stop 2).

The cancel during a send-back's re-run is in test_requirements_send_back.py
(test_cancel_during_send_back_rerun), beside the step it cancels.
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
from tenderos_backend.domain.services import gate_service, workflow_service
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key

pytestmark = pytest.mark.asyncio

NOTE = "The performance bond in clause 4 was missed."


async def _pending_gate(tender_id: uuid.UUID) -> uuid.UUID:
    """A pending requirement_review gate, a review that offers a send-back,
    with the request payload a real one has."""
    gate_id = uuid.uuid4()
    summary = dict.fromkeys(
        (
            "requirement_count",
            "mandatory_count",
            "unverified_mandatory_count",
            "submission_item_count",
            "clarification_count",
        ),
        0,
    )
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(tender_id, "v1", {})
        await uow.gates.create(
            gate_id,
            tender_id,
            run.id,
            derive_gate_key("requirement_review", 0),
            "requirement_review",
            build_gate_payload(gate_id, "requirement_review", run.id, targets=[], summary=summary),
        )
        await uow.commit()
    return gate_id


@contextlib.asynccontextmanager
async def _api_gate():
    """An HTTP client, its owner's auth header, a pending gate on the owner's
    tender, its run's id, and the owner's organization id."""
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-TenderOS-Client": "web"},
    ) as client:
        registered = await client.post(
            "/auth/register",
            json={
                "email": f"send-back-race-{uuid.uuid4().hex[:8]}@example.com",
                # A throwaway account: the token below is all the test uses.
                "password": uuid.uuid4().hex,
                "organization_name": "Send-back Race Org",
                "display_name": "Test User",
            },
        )
        auth = {"Authorization": f"Bearer {registered.json()['access_token']}"}
        org_id = uuid.UUID(registered.json()["organization_id"])
        tender = await client.post(
            f"/organizations/{org_id}/tenders", json={"name": "Send-back Race RFP"}, headers=auth
        )
        gate_id = await _pending_gate(uuid.UUID(tender.json()["id"]))
        async with UnitOfWork() as uow:
            gate = await uow.gates.get(gate_id)
            assert gate is not None
            run_id = gate.workflow_run_id
        yield client, auth, gate_id, run_id, org_id


def _decide(client: AsyncClient, auth: dict, gate_id: uuid.UUID, decision: str, key: str):
    body: dict = {"decision": decision}
    if decision == "request_changes":
        body["notes"] = NOTE
    return client.post(
        f"/gates/{gate_id}/decision", json=body, headers={**auth, "Idempotency-Key": key}
    )


def _cancel(client: AsyncClient, auth: dict, run_id: uuid.UUID):
    return client.post(f"/workflow-runs/{run_id}/cancel", headers=auth)


def _paused(monkeypatch, method: str, *, before: bool) -> tuple[asyncio.Event, asyncio.Event]:
    """Wrap GateRepository.<method> so it stops, inside its caller's
    transaction, before or after its own statement. Returns (held, release):
    held is set when it stops, and it goes on once release is set. Only the
    first call stops; a later one (the loser re-reading) runs straight on."""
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


# The decision's locked read (GateRepository.get_for_update) waiting on a
# gate's row lock.
_LOCKED_READ_WAITING = text(
    "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' "
    "AND query ILIKE '%FROM approval_gates%' AND query ILIKE '%FOR UPDATE%'"
)
# The cancel's close_pending_for_run waiting on a gate's row lock.
_GATE_UPDATE_WAITING = text(
    "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' "
    "AND query ILIKE 'UPDATE approval_gates%'"
)


async def _waiting_on(query, task: asyncio.Task, what: str) -> None:
    """Wait at most 10 s until `query` counts a lock wait, with `task` still
    running."""
    for _ in range(200):
        if task.done():
            break
        async with UnitOfWork() as uow:
            if (await uow.session.execute(query)).scalar_one() > 0:
                return
        await asyncio.sleep(0.05)
    raise AssertionError(f"{what}: {task!r}")


async def _race(monkeypatch, first, second, *, first_pause: str, first_before: bool, wait_query):
    """The first request is started and paused holding the gate; the second
    is started and waits on a lock; then the first is released. Returns both
    responses, in that order."""
    held, release = _paused(monkeypatch, first_pause, before=first_before)
    first_task = asyncio.create_task(first())
    second_task: asyncio.Task | None = None
    try:
        await asyncio.wait_for(held.wait(), 10)
        second_task = asyncio.create_task(second())
        await _waiting_on(wait_query, second_task, "the second writer never waited on the gate")
    except BaseException:
        # Let the paused writer go and both requests end before the failure
        # is reported: a writer left paused holds its transaction open, and
        # the test's teardown would then wait on its locks for ever (seen
        # with mutation 14, where the cancel waits on the run's row instead).
        release.set()
        pending = [t for t in (first_task, second_task) if t is not None]
        await asyncio.wait(pending, timeout=20)
        raise
    release.set()
    return await asyncio.wait_for(asyncio.gather(first_task, second_task), 20)


async def _what_remains(gate_id: uuid.UUID) -> tuple[str, str | None, int, int]:
    """The gate's status, its recorded decision, its GateDecisionRecorded
    outbox rows, and its gate_sent_back audit rows."""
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
        return (
            gate.status,
            (gate.decision_payload or {}).get("decision"),
            outbox.scalar_one(),
            audit.scalar_one(),
        )


async def _run_status(run_id: uuid.UUID) -> str:
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
    assert run is not None
    return run.status


async def _pending_gates(run_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        return sum(1 for g in await uow.gates.list_for_run(run_id) if g.status == "pending")


# --- two send-backs of one gate ----------------------------------------------


async def test_two_send_backs_at_once(monkeypatch):
    async with _api_gate() as (client, auth, gate_id, run_id, org_id):
        first, second = await _race(
            monkeypatch,
            lambda: _decide(client, auth, gate_id, "request_changes", "send-back-1"),
            lambda: _decide(client, auth, gate_id, "request_changes", "send-back-2"),
            first_pause="record_decision",
            first_before=True,
            wait_query=_LOCKED_READ_WAITING,
        )
        # Another approver's send-back, after both: told who decided.
        with pytest.raises(gate_service.GateAlreadyDecidedError):
            await gate_service.record_decision(
                gate_id, org_id, uuid.uuid4(), "request_changes", NOTE
            )

    assert (first.status_code, second.status_code) == (200, 200), (first.text, second.text)
    # The second is the first's answer replayed: the same number, nothing new.
    assert first.json()["decision_payload"]["send_back_number"] == 1
    assert second.json()["decision_payload"] == first.json()["decision_payload"]
    assert await _what_remains(gate_id) == ("changes_requested", "request_changes", 1, 1)
    assert await _pending_gates(run_id) == 0


# --- a send-back against an approve ------------------------------------------


@pytest.mark.parametrize(
    ("winner", "loser", "status"),
    [
        ("approve", "request_changes", "approved"),
        ("request_changes", "approve", "changes_requested"),
    ],
)
async def test_send_back_against_approve(monkeypatch, winner, loser, status):
    async with _api_gate() as (client, auth, gate_id, _run_id, _org_id):
        won, lost = await _race(
            monkeypatch,
            lambda: _decide(client, auth, gate_id, winner, "first"),
            lambda: _decide(client, auth, gate_id, loser, "second"),
            first_pause="record_decision",
            first_before=True,
            wait_query=_LOCKED_READ_WAITING,
        )

    assert won.status_code == 200, won.text
    assert lost.status_code == 409, lost.text
    assert lost.json()["error"]["code"] == "GATE_ALREADY_DECIDED"
    sent_back_rows = 1 if winner == "request_changes" else 0
    assert await _what_remains(gate_id) == (status, winner, 1, sent_back_rows)


# --- a send-back against a cancel --------------------------------------------


async def test_send_back_against_cancel_the_send_back_holds_the_gate(monkeypatch):
    """The send-back holds the gate (paused before its update); the cancel
    updates the run's row and waits on the gate. Both finish, no deadlock:
    the gate ends changes_requested on a cancelled run, which its resume
    refuses, so the step never runs again."""
    async with _api_gate() as (client, auth, gate_id, run_id, _org_id):
        sent_back, cancelled = await _race(
            monkeypatch,
            lambda: _decide(client, auth, gate_id, "request_changes", "send-back"),
            lambda: _cancel(client, auth, run_id),
            first_pause="record_decision",
            first_before=True,
            wait_query=_GATE_UPDATE_WAITING,
        )

    assert sent_back.status_code == 200, sent_back.text
    assert sent_back.json()["status"] == "changes_requested"
    assert (cancelled.status_code, cancelled.json()["status"]) == (200, "cancelled")
    assert await _what_remains(gate_id) == ("changes_requested", "request_changes", 1, 1)
    async with UnitOfWork() as uow:
        gate = await uow.gates.get(gate_id)
    assert gate is not None and gate.decision_payload != CLOSED_BY_CANCEL_PAYLOAD
    assert await _run_status(run_id) == "cancelled"
    # The outbox's resume would claim the run first; a cancelled run is not
    # waiting, so the claim is refused and nothing resumes.
    assert await workflow_service.claim_run_for_resume(run_id, gate_id) is False
    assert await _run_status(run_id) == "cancelled"


async def test_send_back_against_cancel_the_cancel_holds_the_gate(monkeypatch):
    """The cancel has closed the run's pending gate (paused before its
    commit); the send-back waits on the gate at its locked read, then reads
    it closed: 409, nothing of the send-back written."""
    async with _api_gate() as (client, auth, gate_id, run_id, _org_id):
        cancelled, sent_back = await _race(
            monkeypatch,
            lambda: _cancel(client, auth, run_id),
            lambda: _decide(client, auth, gate_id, "request_changes", "send-back"),
            first_pause="close_pending_for_run",
            first_before=False,
            wait_query=_LOCKED_READ_WAITING,
        )

    assert (cancelled.status_code, cancelled.json()["status"]) == (200, "cancelled")
    assert sent_back.status_code == 409, sent_back.text
    assert sent_back.json()["error"]["code"] == "GATE_ALREADY_DECIDED"
    assert await _what_remains(gate_id) == ("rejected", None, 0, 0)
    async with UnitOfWork() as uow:
        gate = await uow.gates.get(gate_id)
    assert gate is not None and gate.decision_payload == CLOSED_BY_CANCEL_PAYLOAD


# --- no pending gate while a step runs ---------------------------------------


async def test_no_pending_gate_while_step_runs():
    """Between a send-back and the reopened review the step runs, and the
    run has no pending gate. What a person can still send is a decision on
    the sent-back gate: the same send-back is a replay, anything else a 409,
    and neither writes. Nothing here reads the run's status: the gate is
    decided, and the reopened gate is opened only by the gate node after
    the step (design call (k))."""
    async with _api_gate() as (client, auth, gate_id, run_id, _org_id):
        sent_back = await _decide(client, auth, gate_id, "request_changes", "send-back")
        assert sent_back.status_code == 200, sent_back.text
        # The step is now running, as the resume leaves the run.
        async with UnitOfWork() as uow:
            assert await uow.workflow.update_run_status(run_id, "running")
            await uow.commit()
        assert await _pending_gates(run_id) == 0

        approve = await _decide(client, auth, gate_id, "approve", "approve-meanwhile")
        again = await _decide(client, auth, gate_id, "request_changes", "send-back-again")

    assert approve.status_code == 409, approve.text
    assert approve.json()["error"]["code"] == "GATE_ALREADY_DECIDED"
    assert again.status_code == 200, again.text
    assert again.json()["decision_payload"] == sent_back.json()["decision_payload"]
    assert await _what_remains(gate_id) == ("changes_requested", "request_changes", 1, 1)
    assert await _run_status(run_id) == "running"
