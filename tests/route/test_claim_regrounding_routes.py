"""PR 63 at the HTTP level: Check again, the sign-off while claims are
grounded again, and the blocker the waiver cannot pass.

- POST /tenders/{id}/claim-regrounding is the bid manager's and the admin's
  only, written out here by hand (never read from rbac.py): 202 with the
  operation, the same operation for a second request while it is active,
  one history row; 403 ROLE_NOT_PERMITTED for every other role and
  ORG_ACCESS_DENIED for another organisation's member, with nothing
  written; 404 for no such bid. Every member may follow the operation.
- The sign-off's approval answers 409 CLAIMS_REGROUNDING while a
  claim_regrounding operation is queued or running, before any readiness
  report is stored. A rejection is not held.
- A failed claim_regrounding is readiness's claims_not_regrounded blocker,
  served with waivable false; an approval that waives it answers 409
  READINESS_NOT_WAIVABLE naming it, and the gate stays pending.

Gates are hand-built rows, as in test_final_gate_readiness.py. Every value
is fake.
"""

import uuid
from datetime import timedelta

import pytest
import pytest_asyncio
from fastapi.testclient import TestClient
from file_world import ROLES, FileWorld, build_file_world
from sqlalchemy import func, select
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.readiness import ReadinessReport
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session
from tenderos_backend.orchestration.gates import build_gate_payload

pytestmark = pytest.mark.asyncio

# Written by hand: the roles that may ask for the claims to be checked again.
ASKERS = frozenset({"bid_manager", "admin"})
REQUEST_ACTION = "claim_regrounding_request"
KIND = "claim_regrounding"
WAIVER = {"decision": "approve", "waive": True, "notes": "The client accepted it in writing."}


@pytest_asyncio.fixture(autouse=True)
async def _clean_neo4j():
    yield
    async with get_neo4j_session() as session:
        await session.run("MATCH (n) DETACH DELETE n")


def _ask(client: TestClient, world: FileWorld, role: str, tender_id: str | None = None):
    return client.post(
        f"/tenders/{tender_id or world.tender_id}/claim-regrounding", headers=world.headers[role]
    )


async def _operations(tender_id: str) -> list[AsyncOperation]:
    async with get_session() as session:
        result = await session.execute(
            select(AsyncOperation)
            .where(AsyncOperation.tender_id == uuid.UUID(tender_id), AsyncOperation.kind == KIND)
            .order_by(AsyncOperation.created_at)
        )
        return list(result.scalars().all())


async def _request_rows(tender_id: str) -> list[AuditEvent]:
    async with get_session() as session:
        result = await session.execute(
            select(AuditEvent).where(
                AuditEvent.tender_id == uuid.UUID(tender_id), AuditEvent.action == REQUEST_ACTION
            )
        )
        return list(result.scalars().all())


async def _reports(tender_id: str) -> int:
    async with get_session() as session:
        return (
            await session.execute(
                select(func.count())
                .select_from(ReadinessReport)
                .where(ReadinessReport.tender_id == uuid.UUID(tender_id))
            )
        ).scalar_one()


async def _set_status(operation_id: str, status: str) -> None:
    """The operation, moved by hand: running (as the worker's claim), or
    failed (as one never dispatched ends)."""
    async with UnitOfWork() as uow:
        if status == "failed":
            assert await uow.operations.fail_undispatched(uuid.UUID(operation_id)) is True
        else:
            claimed = await uow.operations.claim(uuid.UUID(operation_id), timedelta(minutes=5))
            assert claimed is not None
        await uow.commit()


async def _final_gate(tender_id: str) -> str:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=uuid.UUID(tender_id), prompt_bundle_version="test", model_config={}
        )
        gate_id = uuid.uuid4()
        await uow.gates.create(
            gate_id=gate_id,
            tender_id=uuid.UUID(tender_id),
            workflow_run_id=run.id,
            gate_key="final_readiness:plan-0",
            gate_type="final_readiness",
            request_payload=build_gate_payload(
                gate_id,
                "final_readiness",
                run.id,
                targets=[],
                summary={"ready": False, "blockers": [], "counts": None, "degraded_stages": []},
            ),
        )
        await uow.commit()
    return str(gate_id)


def _decide(client: TestClient, world: FileWorld, gate_id: str, body: dict):
    return client.post(
        f"/gates/{gate_id}/decision",
        json=body,
        headers={**world.headers["admin"], "Idempotency-Key": uuid.uuid4().hex},
    )


def _gate_status(client: TestClient, world: FileWorld, gate_id: str) -> str:
    response = client.get(f"/gates/{gate_id}", headers=world.headers["admin"])
    assert response.status_code == 200, response.text
    return response.json()["status"]


async def test_only_the_bid_manager_and_the_admin_may_check_again(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)

    for role in sorted(set(ROLES) - ASKERS):
        response = _ask(client, world, role)
        assert response.status_code == 403, (role, response.text)
        assert response.json()["error"]["code"] == "ROLE_NOT_PERMITTED", role
    assert await _operations(world.tender_id) == []
    assert await _request_rows(world.tender_id) == []

    first = _ask(client, world, "bid_manager")
    assert first.status_code == 202, first.text
    body = first.json()
    assert (body["kind"], body["status"], body["target_id"]) == (KIND, "queued", None)
    second = _ask(client, world, "admin")
    assert second.status_code == 202, second.text
    assert second.json()["operation_id"] == body["operation_id"]

    [operation] = await _operations(world.tender_id)
    assert operation.requested_by == uuid.UUID(world.user_ids["bid_manager"])
    [row] = await _request_rows(world.tender_id)
    assert (row.actor_type, row.actor_id) == ("user", world.user_ids["bid_manager"])
    assert row.event_metadata == {"operation_id": body["operation_id"]}

    # Every member may follow it, and find it as the bid's active one.
    for role in ROLES:
        followed = client.get(f"/operations/{body['operation_id']}", headers=world.headers[role])
        assert followed.status_code == 200, (role, followed.text)
    active = client.get(
        f"/tenders/{world.tender_id}/operations/active",
        params={"kind": KIND},
        headers=world.headers["approver"],
    )
    assert active.status_code == 200, active.text
    assert active.json()["operation_id"] == body["operation_id"]

    history = client.get(f"/tenders/{world.tender_id}/history", headers=world.headers["approver"])
    assert history.status_code == 200, history.text
    counts = [entry["counts"] for entry in history.json()["entries"]]
    assert sum(c.get("claims_check_again_requested", 0) for c in counts) == 1


async def test_another_organisation_and_no_such_bid(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    their_headers, _, _ = register_actor()

    theirs = client.post(f"/tenders/{world.tender_id}/claim-regrounding", headers=their_headers)
    missing = _ask(client, world, "admin", tender_id=str(uuid.uuid4()))

    assert theirs.status_code == 403, theirs.text
    assert theirs.json()["error"]["code"] == "ORG_ACCESS_DENIED"
    assert missing.status_code == 404, missing.text
    assert await _operations(world.tender_id) == []


@pytest.mark.parametrize("status", ["queued", "running"])
async def test_the_sign_off_is_refused_while_claims_are_checked_again(
    client: TestClient, register_actor, add_member_with_role, status
):
    world = build_file_world(client, register_actor, add_member_with_role)
    gate_id = await _final_gate(world.tender_id)
    operation = _ask(client, world, "admin").json()["operation_id"]
    if status == "running":
        await _set_status(operation, "running")
    reports = await _reports(world.tender_id)

    refused = _decide(client, world, gate_id, WAIVER)

    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "CLAIMS_REGROUNDING"
    # Refused before readiness was read: no report stored.
    assert await _reports(world.tender_id) == reports
    assert _gate_status(client, world, gate_id) == "pending"

    # A rejection is not held: only an approval reads the claims.
    rejected = _decide(client, world, gate_id, {"decision": "reject", "notes": "Not this time."})
    assert rejected.status_code == 200, rejected.text


async def test_a_failed_regrounding_blocks_and_cannot_be_waived(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    gate_id = await _final_gate(world.tender_id)
    operation = _ask(client, world, "admin").json()["operation_id"]
    await _set_status(operation, "failed")

    generated = client.post(
        f"/tenders/{world.tender_id}/readiness/generate", headers=world.headers["admin"]
    )
    assert generated.status_code == 200, generated.text
    blockers = generated.json()["blockers"]
    [blocker] = [b for b in blockers if b["category"] == "claims_not_regrounded"]
    assert (blocker["reason"], blocker["target_type"], blocker["target_id"]) == (
        "failed",
        "tender",
        world.tender_id,
    )
    assert blocker["title"] == "Claims not checked again"
    assert blocker["waivable"] is False
    assert all(b["waivable"] for b in blockers if b["category"] != "claims_not_regrounded")

    refused = _decide(client, world, gate_id, WAIVER)

    assert refused.status_code == 409, refused.text
    error = refused.json()["error"]
    assert error["code"] == "READINESS_NOT_WAIVABLE"
    assert error["details"] == {"blockers": ["claims_not_regrounded"]}
    assert _gate_status(client, world, gate_id) == "pending"

    # Check again is its remedy: once that succeeds the blocker is gone.
    again = _ask(client, world, "bid_manager")
    assert again.status_code == 202, again.text
    assert again.json()["operation_id"] != operation
