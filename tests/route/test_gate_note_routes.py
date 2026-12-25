"""Who is served the note on a pricing decision, over HTTP.

The note on a pricing review, and the note that sends the sign-off back to
Pricing, can quote a price. A role without view_pricing gets the gate
without that note, and note_restricted_to says it was left out. The rest of
the decision is served as before, and so is every other note.

- On the list, on one gate, for every role.
- On the decision's own answer and its replay from the stored one.
- Nowhere else: the bid, the list of bids and the bid's history never carry
  a decision's note.

Gates are hand-built rows (no graph run), as test_gate_people_routes.py
does. Every value is fake.
"""

import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient
from file_world import ROLES, FileWorld, build_file_world
from tenderos_backend.core.enums import Role
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.policies.rbac import ACTION_ROLES
from tenderos_backend.orchestration.gates import GATE_TYPE_ACTIONS, build_gate_payload

pytestmark = pytest.mark.asyncio

# Written by hand, never read from rbac.py: the roles that see pricing.
PRICING = {"bid_manager", "commercial_reviewer", "approver", "admin"}

NOTE = "ZXNOTE: the day rate of 41,200 is under cost."
PRICING_SUMMARY = {"finding_count": 1, "pending_count": 0, "critical_count": 0}
SIGN_OFF_SUMMARY = {"ready": True, "blockers": [], "counts": None, "degraded_stages": []}
COMPLIANCE_SUMMARY = {"compliance_entry_count": 1, "pending_count": 0, "high_risk_count": 0}


@pytest.fixture
def world(client: TestClient, register_actor, add_member_with_role) -> FileWorld:
    return build_file_world(client, register_actor, add_member_with_role)


async def _gate(
    world: FileWorld,
    gate_type: str,
    summary: dict[str, Any],
    decided: tuple[str, dict[str, Any]] | None = None,
) -> tuple[str, str]:
    """A run with one gate of this type, decided when `decided` (the status
    and the decision's payload) is given. Returns (run id, gate id)."""
    gate_id = uuid.uuid4()
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(uuid.UUID(world.tender_id), "v1", {})
        await uow.gates.create(
            gate_id,
            uuid.UUID(world.tender_id),
            run.id,
            f"{gate_type}:plan-0",
            gate_type,
            build_gate_payload(gate_id, gate_type, run.id, targets=[], summary=summary),
        )
        if decided is not None:
            status, payload = decided
            await uow.gates.record_decision(
                gate_id,
                uuid.UUID(world.user_ids["approver"]),
                status,
                payload,
                decided_by_role="approver",
            )
            # One run at a time may be active on a bid.
            await uow.workflow.update_run_status(run.id, "cancelled")
        await uow.commit()
    return str(run.id), str(gate_id)


def _served(client: TestClient, world: FileWorld, role: str, run_id: str, gate_id: str) -> dict:
    """The gate as this role is served it, which the list and the one-gate
    read must agree on."""
    one = client.get(f"/gates/{gate_id}", headers=world.headers[role])
    listed = client.get(f"/workflow-runs/{run_id}/gates", headers=world.headers[role])
    assert one.status_code == 200, one.text
    assert listed.status_code == 200, listed.text
    assert listed.json() == [one.json()], role
    return one.json()


REJECTED = {"decision": "reject", "notes": NOTE, "waived": False}
SENT_TO_PRICING = {"decision": "request_changes", "notes": NOTE, "send_back_to": "pricing"}


@pytest.mark.parametrize(
    ("gate_type", "summary", "status", "payload"),
    [
        ("commercial_approval", PRICING_SUMMARY, "rejected", REJECTED),
        ("final_readiness", SIGN_OFF_SUMMARY, "changes_requested", SENT_TO_PRICING),
    ],
    ids=["a pricing review", "a sign-off sent back to Pricing"],
)
async def test_the_note_is_served_to_the_roles_that_see_pricing_and_to_no_other(
    client: TestClient, world: FileWorld, gate_type, summary, status, payload
):
    run_id, gate_id = await _gate(world, gate_type, summary, (status, payload))

    for role in ROLES:
        gate = _served(client, world, role, run_id, gate_id)
        if role in PRICING:
            assert gate["decision_payload"] == payload, role
            assert gate["note_restricted_to"] is None, role
        else:
            # Everything but the note is there, and so is who decided it.
            assert gate["decision_payload"] == {**payload, "notes": None}, role
            assert gate["note_restricted_to"] == "pricing", role
            assert NOTE not in str(gate), role
        assert (gate["status"], gate["decided_by_role"]) == (status, "approver"), role


@pytest.mark.parametrize(
    ("gate_type", "summary", "decided"),
    [
        # Another review's note, and the sign-off's when it is not about pricing.
        ("compliance_review", COMPLIANCE_SUMMARY, ("rejected", REJECTED)),
        ("final_readiness", SIGN_OFF_SUMMARY, ("approved", {"decision": "approve", "notes": NOTE})),
        (
            "final_readiness",
            SIGN_OFF_SUMMARY,
            ("changes_requested", {**SENT_TO_PRICING, "send_back_to": "team"}),
        ),
        # A pricing review with no note to leave out.
        (
            "commercial_approval",
            PRICING_SUMMARY,
            ("approved", {"decision": "approve", "notes": None}),
        ),
        ("commercial_approval", PRICING_SUMMARY, ("rejected", {**REJECTED, "notes": "  "})),
        ("commercial_approval", PRICING_SUMMARY, None),
    ],
    ids=[
        "a compliance review",
        "a sign-off approved",
        "a sign-off sent back to Team",
        "no note",
        "a blank note",
        "not decided",
    ],
)
async def test_any_other_decision_is_served_whole_and_says_nothing_was_left_out(
    client: TestClient, world: FileWorld, gate_type, summary, decided
):
    run_id, gate_id = await _gate(world, gate_type, summary, decided)

    gate = _served(client, world, "proposal_writer", run_id, gate_id)

    assert gate["decision_payload"] == (decided[1] if decided else None)
    assert gate["note_restricted_to"] is None


def _reject(client: TestClient, world: FileWorld, role: str, gate_id: str, key: str) -> dict:
    response = client.post(
        f"/gates/{gate_id}/decision",
        json={"decision": "reject", "notes": NOTE},
        headers={**world.headers[role], "Idempotency-Key": key},
    )
    assert response.status_code == 200, response.text
    return response.json()


async def test_the_decision_answers_its_own_decider_with_the_note_and_no_other_read_has_it(
    client: TestClient, world: FileWorld
):
    _run_id, gate_id = await _gate(world, "commercial_approval", PRICING_SUMMARY)
    key = str(uuid.uuid4())

    first = _reject(client, world, "commercial_reviewer", gate_id, key)
    replayed = _reject(client, world, "commercial_reviewer", gate_id, key)

    assert first["decision_payload"]["notes"] == NOTE
    assert first["note_restricted_to"] is None
    assert replayed == first

    for path in (
        f"/tenders/{world.tender_id}",
        f"/tenders/{world.tender_id}/history",
        f"/organizations/{world.org_id}/tenders",
    ):
        response = client.get(path, headers=world.headers["proposal_writer"])
        assert response.status_code == 200, response.text
        assert "ZXNOTE" not in response.text, path


async def test_the_decision_and_its_replay_are_cut_to_the_role_of_whoever_is_answered(
    client: TestClient, world: FileWorld, monkeypatch
):
    """Everyone who may decide these gates sees pricing today (the test
    below), so nobody is refused their own note. This takes view_pricing from
    the commercial reviewer, to show that the two answers follow the role
    and that what is stored for the replay is whole."""
    _run_id, gate_id = await _gate(world, "commercial_approval", PRICING_SUMMARY)
    key = str(uuid.uuid4())
    with monkeypatch.context() as without_pricing:
        without_pricing.setitem(ACTION_ROLES, "view_pricing", frozenset({Role.ADMIN}))
        first = _reject(client, world, "commercial_reviewer", gate_id, key)
        replayed = _reject(client, world, "commercial_reviewer", gate_id, key)

    for answer in (first, replayed):
        assert answer["decision_payload"]["notes"] is None
        assert answer["note_restricted_to"] == "pricing"
    again = _reject(client, world, "commercial_reviewer", gate_id, key)
    assert again["decision_payload"]["notes"] == NOTE


async def test_everyone_who_decides_a_gate_with_a_private_note_sees_pricing():
    """The web settles a decision by comparing the note it sent with the one
    served (gates/settleDecision.ts). A decider who was not served their own
    note could not be told whether it was kept."""
    for gate_type in ("commercial_approval", "final_readiness"):
        deciders = {role.value for role in ACTION_ROLES[GATE_TYPE_ACTIONS[gate_type]]}
        assert deciders <= PRICING, gate_type
