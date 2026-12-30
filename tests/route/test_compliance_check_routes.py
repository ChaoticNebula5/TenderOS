"""PR 56: POST /requirements/{id}/compliance-check as the route serves it.

- Who may ask: the four roles that may approve a compliance answer. The
  other three get 403 and nothing is stored.
- What a request answers: 202 with a queued compliance_check operation whose
  target is the requirement, and one history row. A second request while
  that operation is active, from anyone allowed, gets the same operation and
  writes no second row.
- Each refusal (404, set aside, a closed bid, the run's compliance step
  running, a cost check pending, the daily limit) stores nothing and releases
  its key: once the cause is gone, the same key is accepted. An active check
  is answered before any of them.
- The daily limit at its edge: it counts both manual kinds on this bid in
  the last 24 hours, and nothing else.

What the check then writes is tests/integration/
test_compliance_check_operation.py. Real routes; no worker runs here, so an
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
from tenderos_backend.db.models.tender import CLOSED_TENDER_STATUSES
from tenderos_backend.db.models.workflow import ApprovalGate, WorkflowTask
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import operation_service
from tenderos_backend.domain.services.claim_regrounding import CLAIM_REGROUNDING_KIND

pytestmark = pytest.mark.asyncio

TEXT = "The bidder shall hold a valid ISO 27001 certificate."
MAY_CHECK = {"bid_manager", "solution_architect", "approver", "admin"}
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
        f"/requirements/{requirement_id}/compliance-check",
        headers={**headers, "Idempotency-Key": key or str(uuid.uuid4())},
    )


async def _stored(tender_id: str) -> dict[str, int]:
    """What a request leaves: the bid's compliance_check operations, its
    request history rows, and every idempotency record (the tables are
    emptied per test). PR 63: and, counted apart, the bid's claim_regrounding
    operations, which a set-aside or a restore queues (no worker runs here),
    so a request is never credited with one of those."""
    tid = uuid.UUID(tender_id)
    async with get_session() as session:

        async def count(stmt) -> int:
            return (await session.execute(stmt)).scalar_one()

        def operations(kind: str):
            return (
                select(func.count())
                .select_from(AsyncOperation)
                .where(AsyncOperation.tender_id == tid, AsyncOperation.kind == kind)
            )

        return {
            "operations": await count(operations("compliance_check")),
            "regroundings": await count(operations(CLAIM_REGROUNDING_KIND)),
            "history": await count(
                select(func.count())
                .select_from(AuditEvent)
                .where(
                    AuditEvent.tender_id == tid,
                    AuditEvent.action == "compliance_check_request",
                )
            ),
            "keys": await count(select(func.count()).select_from(IdempotencyRecord)),
        }


NOTHING = {"operations": 0, "regroundings": 0, "history": 0, "keys": 0}
ONE = {"operations": 1, "regroundings": 0, "history": 1, "keys": 1}


async def test_the_roles_named_here_are_every_role():
    """So a new role cannot arrive without this file saying whether it may
    ask for a check."""
    assert len(ROLES) == 7
    assert set(ROLES) >= MAY_CHECK and len(MAY_CHECK) == 4


async def test_the_four_roles_that_approve_compliance_may_ask_and_no_other(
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
            assert (body["kind"], body["status"]) == ("compliance_check", "queued"), role
            assert (body["tender_id"], body["target_id"]) == (bid["tender"], requirement_id), role
            assert (body["error_code"], body["error_message"]) == (None, None), role
            expected = (1, 1)
        else:
            assert response.status_code == 403, f"{role}: {response.text}"
            expected = (0, 0)
        # Keys are counted across the organization's bids, so not here.
        stored = await _stored(bid["tender"])
        assert (stored["operations"], stored["history"]) == expected, role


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
    # One operation, one history row: three keys, each with the same answer.
    assert await _stored(bid["tender"]) == {
        "operations": 1,
        "regroundings": 0,
        "history": 1,
        "keys": 3,
    }
    async with get_session() as session:
        row = (
            await session.execute(
                select(AuditEvent).where(AuditEvent.action == "compliance_check_request")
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
    assert (read.json()["kind"], read.json()["target_id"]) == ("compliance_check", requirement_id)


async def test_a_request_with_no_key_is_refused(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)

    response = client.post(
        f"/requirements/{bid['requirements'][0]}/compliance-check", headers=headers
    )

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
    aside = client.patch(
        f"/requirements/{requirement_id}", json={"action": "reject"}, headers=headers
    )
    assert aside.status_code == 200, aside.text
    key = str(uuid.uuid4())

    refused = _check(client, requirement_id, headers, key)

    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "REQUIREMENT_SET_ASIDE"
    assert refused.json()["error"]["message"] == (
        "This requirement is set aside. Restore it, then check its compliance."
    )
    # The set-aside queued the bid's claim check (PR 63); the refused
    # request stored nothing.
    assert await _stored(bid["tender"]) == {**NOTHING, "regroundings": 1}

    restored = client.patch(
        f"/requirements/{requirement_id}", json={"action": "restore"}, headers=headers
    )
    assert restored.status_code == 200, restored.text
    accepted = _check(client, requirement_id, headers, key)

    assert accepted.status_code == 202, accepted.text
    # The restore joined the claim check still queued.
    assert await _stored(bid["tender"]) == {**ONE, "regroundings": 1}


async def test_a_requirement_set_aside_while_its_check_is_active_still_answers_with_that_check(
    client: TestClient, register_actor
):
    """The order is: the requirement's active operation first, then the
    refusals. A second click gets the operation the first click made, even
    when the requirement was set aside in between: the operation exists and
    the screen has to follow it."""
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)
    (requirement_id,) = bid["requirements"]
    first = _check(client, requirement_id, headers)
    assert first.status_code == 202, first.text
    aside = client.patch(
        f"/requirements/{requirement_id}", json={"action": "reject"}, headers=headers
    )
    assert aside.status_code == 200, aside.text

    second = _check(client, requirement_id, headers)

    assert second.status_code == 202, second.text
    assert second.json()["operation_id"] == first.json()["operation_id"]
    assert await _stored(bid["tender"]) == {
        "operations": 1,
        "regroundings": 1,
        "history": 1,
        "keys": 2,
    }


@pytest.mark.parametrize("status", CLOSED_TENDER_STATUSES)
async def test_a_closed_bid_refuses_until_it_is_opened_again(
    client: TestClient, register_actor, status: str
):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id, count=2)
    asked, other = bid["requirements"]
    first = _check(client, asked, headers)
    assert first.status_code == 202, first.text
    path, key = f"/tenders/{bid['tender']}", str(uuid.uuid4())
    closed = client.patch(path, json={"status": status}, headers=headers)
    assert closed.status_code == 200, closed.text

    refused = _check(client, other, headers, key)

    assert refused.status_code == 409, refused.text
    error = refused.json()["error"]
    assert (error["code"], error["message"]) == (
        "BID_CLOSED",
        "This bid is closed, so its compliance cannot be checked again.",
    )
    assert error["details"] == {"status": status}
    assert await _stored(bid["tender"]) == ONE
    # The check asked for before the bid closed is still the answer.
    again = _check(client, asked, headers)
    assert (again.status_code, again.json()["operation_id"]) == (
        202,
        first.json()["operation_id"],
    )

    opened = client.patch(path, json={"status": "created"}, headers=headers)
    assert opened.status_code == 200, opened.text
    accepted = _check(client, other, headers, key)

    assert accepted.status_code == 202, accepted.text
    stored = await _stored(bid["tender"])
    assert (stored["operations"], stored["history"]) == (2, 2)


async def test_the_refusals_come_in_their_order(client: TestClient, register_actor, monkeypatch):
    """Everything that refuses, true at once. As each cause is lifted, the
    next one answers."""
    headers, _, org_id = register_actor()
    bid = await _bid(org_id, count=2)
    asked, other = bid["requirements"]
    assert _check(client, asked, headers).status_code == 202
    monkeypatch.setattr(settings, "manual_analysis_daily_limit", 1)
    run_id = await active_run(bid["tender"])
    task_id = await task(run_id, "compliance_analysis", running=True)
    gate_id = await gate(bid["tender"], run_id, "cost_budget")
    tender_id = uuid.UUID(bid["tender"])

    async def write(statement: str, target: uuid.UUID) -> None:
        # Directly: the routes may refuse some of these while the run is
        # active.
        async with get_session() as session:
            await session.execute(text(statement), {"id": target})
            await session.commit()

    def refusal() -> str:
        return _check(client, other, headers).json()["error"]["code"]

    await write("UPDATE requirements SET rejected_at = now() WHERE id = :id", uuid.UUID(other))
    await write("UPDATE tenders SET status = 'submitted' WHERE id = :id", tender_id)

    assert refusal() == "REQUIREMENT_SET_ASIDE"
    await write("UPDATE requirements SET rejected_at = NULL WHERE id = :id", uuid.UUID(other))
    assert refusal() == "BID_CLOSED"
    await write("UPDATE tenders SET status = 'created' WHERE id = :id", tender_id)
    assert refusal() == "COMPLIANCE_STEP_RUNNING"
    await write(
        "UPDATE workflow_tasks SET status = 'completed', completed_at = now() WHERE id = :id",
        task_id,
    )
    assert refusal() == "COST_CHECK_PENDING"
    await write(
        "UPDATE approval_gates SET status = 'approved', decided_at = now() WHERE id = :id", gate_id
    )
    assert refusal() == "MANUAL_ANALYSIS_LIMIT_REACHED"
    monkeypatch.setattr(settings, "manual_analysis_daily_limit", 2)
    assert _check(client, other, headers).status_code == 202


async def test_a_check_is_refused_while_the_runs_compliance_step_is_running(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)
    (requirement_id,) = bid["requirements"]
    run_id = await active_run(bid["tender"])
    task_id = await task(run_id, "compliance_analysis", running=True)
    key = str(uuid.uuid4())

    refused = _check(client, requirement_id, headers, key)

    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "COMPLIANCE_STEP_RUNNING"
    assert refused.json()["error"]["message"] == (
        "TenderOS is checking compliance for this bid now. Try again when that has finished."
    )
    assert await _stored(bid["tender"]) == NOTHING

    # The step finishes; the run stays active (waiting at its review).
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(WorkflowTask)
            .where(WorkflowTask.id == task_id)
            .values(status="completed", completed_at=func.now())
        )
        await uow.commit()
    accepted = _check(client, requirement_id, headers, key)

    assert accepted.status_code == 202, accepted.text
    assert await _stored(bid["tender"]) == ONE


@pytest.mark.parametrize(
    ("task_type", "running"),
    [("compliance_analysis", False), ("proposal_drafting", True)],
    ids=["the-compliance-step-not-yet-running", "another-step-running"],
)
async def test_only_the_compliance_step_while_it_runs_refuses_a_check(
    client: TestClient, register_actor, task_type, running
):
    """A run waiting at the compliance review, drafting or at the final
    check is the main time a person checks one requirement."""
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)
    run_id = await active_run(bid["tender"])
    await task(run_id, task_type, running=running)

    response = _check(client, bid["requirements"][0], headers)

    assert response.status_code == 202, response.text


async def test_a_check_is_refused_while_a_cost_check_is_pending(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)
    (requirement_id,) = bid["requirements"]
    run_id = await active_run(bid["tender"])
    gate_id = await gate(bid["tender"], run_id, "cost_budget")
    key = str(uuid.uuid4())

    refused = _check(client, requirement_id, headers, key)

    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "COST_CHECK_PENDING"
    assert refused.json()["error"]["message"] == (
        "This bid is waiting for a cost check. Decide it first."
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


async def test_a_pending_review_that_is_not_a_cost_check_refuses_nothing(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)
    run_id = await active_run(bid["tender"])
    await gate(bid["tender"], run_id, "compliance_review")

    response = _check(client, bid["requirements"][0], headers)

    assert response.status_code == 202, response.text


async def test_the_daily_limit_counts_both_manual_kinds_on_this_bid_in_24_hours(
    client: TestClient, register_actor, monkeypatch
):
    monkeypatch.setattr(settings, "manual_analysis_daily_limit", 3)
    headers, user_id, org_id = register_actor()
    bid = await _bid(org_id, count=4)
    first, second, third, fourth = bid["requirements"]
    other_bid = await _bid(org_id, count=4)
    # Another bid at its own limit changes nothing here.
    for requirement_id in other_bid["requirements"][:3]:
        assert _check(client, requirement_id, headers).status_code == 202
    assert _check(client, other_bid["requirements"][3], headers).status_code == 429
    # Two checks and one re-run on this bid: three manual operations.
    assert _check(client, first, headers).status_code == 202
    assert _check(client, second, headers).status_code == 202
    rerun = await operation_service.request_operation(
        uuid.UUID(org_id),
        uuid.UUID(bid["tender"]),
        "reanalysis_rerun",
        uuid.UUID(user_id),
        target_id=uuid.uuid4(),
    )
    assert rerun.created is True
    # A bid-wide operation is not a manual analysis.
    generate = client.post(
        f"/tenders/{bid['tender']}/proposal/generate",
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )
    assert generate.status_code == 202, generate.text
    before = await _stored(bid["tender"])
    key = str(uuid.uuid4())

    refused = _check(client, third, headers, key)

    assert refused.status_code == 429, refused.text
    error = refused.json()["error"]
    assert error["code"] == "MANUAL_ANALYSIS_LIMIT_REACHED"
    assert error["message"] == (
        "This bid has reached its limit of 3 manual checks in 24 hours. Try again later."
    )
    assert error["details"] == {"limit": "3"}
    assert await _stored(bid["tender"]) == before
    # At the limit, a requirement whose check is still active is answered
    # with it: nothing new is created, so nothing is counted.
    again = _check(client, first, headers)
    assert again.status_code == 202, again.text

    # One of the three is now older than 24 hours.
    async with get_session() as session:
        await session.execute(
            text(
                "UPDATE async_operations SET created_at = now() - interval '24 hours 1 minute' "
                "WHERE id = :id"
            ),
            {"id": rerun.operation.id},
        )
        await session.commit()
    accepted = _check(client, third, headers, key)

    assert accepted.status_code == 202, accepted.text
    # And the bid is at its limit again.
    assert _check(client, fourth, headers).status_code == 429
