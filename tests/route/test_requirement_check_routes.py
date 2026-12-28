"""POST /requirements/{id}/verify, "check it again", as the route serves it.

- Who may ask: the four roles that may review requirements. The other three
  get 403 and nothing is stored.
- What a request answers: 202 with a queued requirement_check operation whose
  target is the requirement, and one history row. A second request while that
  operation is active, from anyone allowed, gets the same operation and
  writes no second row, whatever has changed since: it is answered before any
  refusal.
- Each refusal (404, set aside, the bid closed, a cost check pending, the
  daily limit) stores nothing and releases its key: once the cause is gone,
  the same key is accepted. When two are true, the first in that order is the
  one named.
- Not refused while the run's compliance step is running: that step does not
  do this work.
- The daily limit is one for every kind of check a person asks for on the
  bid.

What the check then writes is tests/integration/
test_requirement_check_operation.py, and two requests at the same moment
test_requirement_check_races.py. Real routes; no worker runs here, so an
operation stays queued. Every value is fake.
"""

import uuid

import pytest
from citation_seed import chunk_on_new_document, new_bid
from fastapi.testclient import TestClient
from manual_analysis_seed import active_run, gate, task
from sqlalchemy import func, select, text, update
from tenderos_backend.core.config import settings
from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.idempotency import IdempotencyRecord
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.models.tender import CLOSED_TENDER_STATUSES
from tenderos_backend.db.models.workflow import ApprovalGate
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import EVENT_OPERATION_REQUESTED

pytestmark = pytest.mark.asyncio

TEXT = "The bidder shall hold a valid ISO 27001 certificate."
MAY_CHECK = {"bid_manager", "solution_architect", "proposal_writer", "admin"}
ROLES = tuple(role.value for role in Role)


async def _bid(org_id: str, count: int = 1) -> dict:
    """A bid with `count` requirements citing one chunk: the tender's id
    under "tender", the requirements' ids, in order, under "requirements"."""
    async with UnitOfWork() as uow:
        tender = await new_bid(uow, org_id)
        _, chunk = await chunk_on_new_document(
            uow, kind="rfp", filename="rfp.pdf", text=TEXT, tender_id=tender.id, page_num=3
        )
        ids = []
        for number in range(1, count + 1):
            requirement = await uow.requirements.create(
                tender_id=tender.id,
                display_code=f"SEC-{number:03d}",
                requirement_text=TEXT,
                normalized_text=TEXT.lower(),
                category="security",
                mandatory=True,
                source_chunk_id=chunk.id,
                content_fingerprint=uuid.uuid4().hex,
            )
            ids.append(str(requirement.id))
        await uow.commit()
        return {"tender": str(tender.id), "requirements": ids}


def _check(client: TestClient, requirement_id: str, headers: dict, key: str | None = None):
    return client.post(
        f"/requirements/{requirement_id}/verify",
        headers={**headers, "Idempotency-Key": key or str(uuid.uuid4())},
    )


async def _stored(tender_id: str) -> dict[str, int]:
    """What a request leaves: the bid's requirement_check operations, the
    outbox events that would run them, its history rows, and every
    idempotency record (the tables are emptied per test)."""
    tid = uuid.UUID(tender_id)
    checks = select(AsyncOperation.id).where(
        AsyncOperation.tender_id == tid, AsyncOperation.kind == "requirement_check"
    )
    async with get_session() as session:

        async def count(model, *where) -> int:
            statement = select(func.count()).select_from(model).where(*where)
            return (await session.execute(statement)).scalar_one()

        return {
            "operations": await count(AsyncOperation, AsyncOperation.id.in_(checks)),
            "events": await count(
                OutboxEvent,
                OutboxEvent.event_type == EVENT_OPERATION_REQUESTED,
                OutboxEvent.aggregate_id.in_(checks),
            ),
            "history": await count(
                AuditEvent,
                AuditEvent.tender_id == tid,
                AuditEvent.action == "requirement_check_request",
            ),
            "keys": await count(IdempotencyRecord),
        }


NOTHING = {"operations": 0, "events": 0, "history": 0, "keys": 0}
ONE = {"operations": 1, "events": 1, "history": 1, "keys": 1}


def _refused(response, status: int, code: str, message: str) -> dict:
    assert response.status_code == status, response.text
    error = response.json()["error"]
    assert (error["code"], error["message"]) == (code, message)
    return error


async def test_the_roles_named_here_are_every_role():
    """So a new role cannot arrive without this file saying whether it may
    ask for a check."""
    assert len(ROLES) == 7
    assert set(ROLES) >= MAY_CHECK and len(MAY_CHECK) == 4


async def test_the_four_roles_that_review_requirements_may_ask_and_no_other(
    client: TestClient, register_actor, add_member_with_role
):
    admin, _, org_id = register_actor()
    headers = {"admin": admin}
    for role in ROLES:
        if role == "admin":
            continue
        email = f"{uuid.uuid4()}@example.com"
        member, _, _ = register_actor(email=email)
        add_member_with_role(admin, org_id, email, role)
        headers[role] = member
    # One bid per role, so no role's operation is the next role's answer.
    for role in ROLES:
        bid = await _bid(org_id)
        (requirement_id,) = bid["requirements"]

        response = _check(client, requirement_id, headers[role])

        if role in MAY_CHECK:
            assert response.status_code == 202, f"{role}: {response.text}"
            body = response.json()
            assert (body["kind"], body["status"]) == ("requirement_check", "queued"), role
            assert (body["tender_id"], body["target_id"]) == (bid["tender"], requirement_id), role
            assert (body["error_code"], body["error_message"]) == (None, None), role
            expected = (1, 1, 1)
        else:
            assert response.status_code == 403, f"{role}: {response.text}"
            expected = (0, 0, 0)
        # Keys are counted across the organization's bids, so not here.
        stored = await _stored(bid["tender"])
        assert (stored["operations"], stored["events"], stored["history"]) == expected, role


async def test_a_second_request_gets_the_same_operation_and_writes_no_second_history_row(
    client: TestClient, register_actor, add_member_with_role
):
    admin, admin_id, org_id = register_actor()
    email = f"{uuid.uuid4()}@example.com"
    manager, _, _ = register_actor(email=email)
    add_member_with_role(admin, org_id, email, "bid_manager")
    bid = await _bid(org_id)
    (requirement_id,) = bid["requirements"]
    key = str(uuid.uuid4())

    first = _check(client, requirement_id, admin, key)
    replay = _check(client, requirement_id, admin, key)
    double_click = _check(client, requirement_id, admin)
    colleague = _check(client, requirement_id, manager)

    assert [r.status_code for r in (first, replay, double_click, colleague)] == [202] * 4
    operation_id = first.json()["operation_id"]
    assert replay.json() == first.json()
    assert double_click.json()["operation_id"] == operation_id
    assert colleague.json()["operation_id"] == operation_id
    # One operation, one event, one history row: three keys, each with the
    # same answer.
    assert await _stored(bid["tender"]) == {**ONE, "keys": 3}
    async with get_session() as session:
        row = (
            await session.execute(
                select(AuditEvent).where(AuditEvent.action == "requirement_check_request")
            )
        ).scalar_one()
    assert (row.actor_id, row.target_type, str(row.target_id)) == (
        admin_id,
        "requirement",
        requirement_id,
    )
    assert row.event_metadata == {"operation_id": operation_id}
    # The operation is read where every operation is.
    read = client.get(f"/operations/{operation_id}", headers=manager)
    assert read.status_code == 200, read.text
    assert (read.json()["kind"], read.json()["target_id"]) == ("requirement_check", requirement_id)


async def test_the_bids_history_shows_the_request(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)
    assert _check(client, bid["requirements"][0], headers).status_code == 202

    page = client.get(f"/tenders/{bid['tender']}/history", headers=headers)

    assert page.status_code == 200, page.text
    (entry,) = [e for e in page.json()["entries"] if e["family"] == "requirements"]
    assert entry["counts"] == {"requirement_check_requested": 1}


async def test_a_request_with_no_key_is_refused(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)

    response = client.post(f"/requirements/{bid['requirements'][0]}/verify", headers=headers)

    assert response.status_code == 400, response.text
    assert response.json()["error"]["code"] == "IDEMPOTENCY_KEY_REQUIRED"
    assert await _stored(bid["tender"]) == NOTHING


async def test_a_requirement_that_does_not_exist_or_is_another_organizations_is_not_found(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    stranger, _, _ = register_actor(email=f"{uuid.uuid4()}@example.com", org_name="Other Org")
    bid = await _bid(org_id)

    unknown = _check(client, str(uuid.uuid4()), headers)
    theirs = _check(client, bid["requirements"][0], stranger)

    assert unknown.status_code == 404, unknown.text
    # Another organization's requirement is refused as every route keyed on
    # a requirement refuses it.
    assert theirs.status_code == 403, theirs.text
    assert theirs.json()["error"]["code"] == "ORG_ACCESS_DENIED"
    assert await _stored(bid["tender"]) == NOTHING


async def test_a_set_aside_requirement_is_refused_until_it_is_restored(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)
    (requirement_id,) = bid["requirements"]
    path, key = f"/requirements/{requirement_id}", str(uuid.uuid4())
    assert client.patch(path, json={"action": "reject"}, headers=headers).status_code == 200

    refused = _check(client, requirement_id, headers, key)

    _refused(
        refused,
        409,
        "REQUIREMENT_SET_ASIDE",
        "This requirement is set aside. Restore it, then check it.",
    )
    assert await _stored(bid["tender"]) == NOTHING

    assert client.patch(path, json={"action": "restore"}, headers=headers).status_code == 200
    accepted = _check(client, requirement_id, headers, key)

    assert accepted.status_code == 202, accepted.text
    assert await _stored(bid["tender"]) == ONE


@pytest.mark.parametrize("status", CLOSED_TENDER_STATUSES)
async def test_a_closed_bid_refuses_until_it_is_opened_again(
    client: TestClient, register_actor, status: str
):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)
    (requirement_id,) = bid["requirements"]
    path, key = f"/tenders/{bid['tender']}", str(uuid.uuid4())
    closed = client.patch(path, json={"status": status}, headers=headers)
    assert closed.status_code == 200, closed.text

    refused = _check(client, requirement_id, headers, key)

    error = _refused(
        refused,
        409,
        "BID_CLOSED",
        "This bid is closed, so its requirements cannot be checked again.",
    )
    assert error["details"] == {"status": status}
    assert await _stored(bid["tender"]) == NOTHING

    opened = client.patch(path, json={"status": "created"}, headers=headers)
    assert opened.status_code == 200, opened.text
    accepted = _check(client, requirement_id, headers, key)

    assert accepted.status_code == 202, accepted.text
    assert await _stored(bid["tender"]) == ONE


async def test_a_check_is_refused_while_a_cost_check_is_pending(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)
    (requirement_id,) = bid["requirements"]
    run_id = await active_run(bid["tender"])
    gate_id = await gate(bid["tender"], run_id, "cost_budget")
    key = str(uuid.uuid4())

    refused = _check(client, requirement_id, headers, key)

    _refused(
        refused,
        409,
        "COST_CHECK_PENDING",
        "This bid is waiting for a cost check. Decide it first.",
    )
    assert await _stored(bid["tender"]) == NOTHING

    # Someone approves the extra spend.
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(ApprovalGate)
            .where(ApprovalGate.id == gate_id)
            .values(status="approved", decided_at=func.now())
        )
        await uow.commit()
    accepted = _check(client, requirement_id, headers, key)

    assert accepted.status_code == 202, accepted.text
    assert await _stored(bid["tender"]) == ONE


async def test_the_daily_limit_is_shared_with_the_other_kinds_a_person_asks_for(
    client: TestClient, register_actor, monkeypatch
):
    monkeypatch.setattr(settings, "manual_analysis_daily_limit", 2)
    headers, _, org_id = register_actor()
    bid = await _bid(org_id, count=3)
    first, second, third = bid["requirements"]
    # One of each kind on this bid, and another bid at its own limit.
    other = await _bid(org_id, count=2)
    for requirement_id in (first, *other["requirements"]):
        assert _check(client, requirement_id, headers).status_code == 202
    compliance = client.post(
        f"/requirements/{second}/compliance-check",
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )
    assert compliance.status_code == 202, compliance.text
    before = await _stored(bid["tender"])
    key = str(uuid.uuid4())

    refused = _check(client, third, headers, key)

    error = _refused(
        refused,
        429,
        "MANUAL_ANALYSIS_LIMIT_REACHED",
        "This bid has reached its limit of 2 manual checks in 24 hours. Try again later.",
    )
    assert error["details"] == {"limit": "2"}
    assert await _stored(bid["tender"]) == before
    # The other way round: this kind counts against a compliance check.
    also_refused = client.post(
        f"/requirements/{third}/compliance-check",
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )
    assert also_refused.status_code == 429, also_refused.text
    # At the limit, a requirement whose check is still active is answered
    # with it: nothing new is created, so nothing is counted.
    assert _check(client, first, headers).status_code == 202

    # One of the two is now older than 24 hours.
    async with get_session() as session:
        await session.execute(
            text(
                "UPDATE async_operations SET created_at = now() - interval '24 hours 1 minute' "
                "WHERE id = :id"
            ),
            {"id": uuid.UUID(compliance.json()["operation_id"])},
        )
        await session.commit()
    accepted = _check(client, third, headers, key)

    assert accepted.status_code == 202, accepted.text


@pytest.mark.parametrize("task_type", ["compliance_analysis", "proposal_drafting"])
async def test_a_running_step_refuses_nothing(client: TestClient, register_actor, task_type: str):
    """The compliance step answers every requirement's compliance, so a
    compliance check waits for it. It does not check them against their
    pages."""
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)
    (requirement_id,) = bid["requirements"]
    run_id = await active_run(bid["tender"])
    await task(run_id, task_type, running=True)
    await gate(bid["tender"], run_id, "compliance_review")

    response = _check(client, requirement_id, headers)

    assert response.status_code == 202, response.text
    if task_type == "compliance_analysis":
        compliance = client.post(
            f"/requirements/{requirement_id}/compliance-check",
            headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
        )
        assert compliance.json()["error"]["code"] == "COMPLIANCE_STEP_RUNNING", "the premise"


async def test_the_active_check_is_answered_first_and_then_the_refusals_in_their_order(
    client: TestClient, register_actor, monkeypatch
):
    """Everything that refuses, true at once. The requirement with an active
    check gets it. The other is refused for the first cause, and as each is
    lifted, for the next."""
    headers, _, org_id = register_actor()
    bid = await _bid(org_id, count=2)
    asked, other = bid["requirements"]
    operation_id = _check(client, asked, headers).json()["operation_id"]
    monkeypatch.setattr(settings, "manual_analysis_daily_limit", 1)
    run_id = await active_run(bid["tender"])
    gate_id = await gate(bid["tender"], run_id, "cost_budget")
    for requirement_id in (asked, other):
        aside = client.patch(
            f"/requirements/{requirement_id}", json={"action": "reject"}, headers=headers
        )
        assert aside.status_code == 200, aside.text
    async with get_session() as session:
        # Directly: the route may refuse to close a bid with an active run.
        await session.execute(
            text("UPDATE tenders SET status = 'submitted' WHERE id = :id"),
            {"id": uuid.UUID(bid["tender"])},
        )
        await session.commit()

    again = _check(client, asked, headers)
    assert (again.status_code, again.json().get("operation_id")) == (202, operation_id)

    async def lift(statement: str, target: uuid.UUID) -> None:
        async with get_session() as session:
            await session.execute(text(statement), {"id": target})
            await session.commit()

    def refusal() -> str:
        return _check(client, other, headers).json()["error"]["code"]

    assert refusal() == "REQUIREMENT_SET_ASIDE"
    await lift("UPDATE requirements SET rejected_at = NULL WHERE id = :id", uuid.UUID(other))
    assert refusal() == "BID_CLOSED"
    await lift("UPDATE tenders SET status = 'created' WHERE id = :id", uuid.UUID(bid["tender"]))
    assert refusal() == "COST_CHECK_PENDING"
    await lift(
        "UPDATE approval_gates SET status = 'approved', decided_at = now() WHERE id = :id", gate_id
    )
    assert refusal() == "MANUAL_ANALYSIS_LIMIT_REACHED"
    monkeypatch.setattr(settings, "manual_analysis_daily_limit", 2)
    assert _check(client, other, headers).status_code == 202
