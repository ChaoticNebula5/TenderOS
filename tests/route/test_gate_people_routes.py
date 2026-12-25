"""PR 49 (item 66's B2b, decision 0145), at the HTTP level: a gate's response
names who decided it and the role they decided as, lists who may decide it,
and says whether the caller may.

- The role is the one held at decision time: a later demotion or removal
  does not change it, and the name still resolves (from users).
- A gate decided before migration 053 reads role null ("role not
  recorded"), with its name.
- can_decide for the caller, every role, open and decided; deciders after a
  role change and a removal, on decided gates too (Q2).
- Q1: a decision whose decider was demoted after the route's permission
  check is refused (403) with nothing written, and leaves no idempotency
  record: a retry with the same key, once the role is back, decides.

The full role-by-gate-type matrix is tests/integration/test_gate_people.py.
Gates are hand-built rows (no graph run), as test_gate_live_counts.py does.
Every value is fake.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, text
from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.idempotency import IdempotencyRecord
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import tender_service
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key

# Written by hand (rbac.py as it stands on 2026-12-03): who may decide a
# requirement review, the gate type these tests open. The enum only names
# the roles.
MAY_DECIDE_REQUIREMENTS = {
    Role.BID_MANAGER,
    Role.SOLUTION_ARCHITECT,
    Role.PROPOSAL_WRITER,
    Role.ADMIN,
}
_SUMMARY = dict.fromkeys(
    (
        "requirement_count",
        "mandatory_count",
        "unverified_mandatory_count",
        "submission_item_count",
        "clarification_count",
    ),
    0,
)


def _tender(client: TestClient, headers: dict, org_id: str) -> uuid.UUID:
    response = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "People bid"}, headers=headers
    )
    assert response.status_code == 201, response.text
    return uuid.UUID(response.json()["id"])


async def _open_gate(tender_id: uuid.UUID) -> tuple[uuid.UUID, uuid.UUID]:
    """A run and a pending requirement_review gate. Returns (run, gate)."""
    gate_id = uuid.uuid4()
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(tender_id, "v1", {})
        await uow.gates.create(
            gate_id,
            tender_id,
            run.id,
            derive_gate_key("requirement_review", 0),
            "requirement_review",
            build_gate_payload(gate_id, "requirement_review", run.id, targets=[], summary=_SUMMARY),
        )
        await uow.commit()
    return run.id, gate_id


def _member(register_actor, add_member_with_role, admin, org_id, name: str, role: str):
    """A new person (their own sign-up organization aside) added to org_id
    with `role`. Returns (headers, user id)."""
    email = f"{uuid.uuid4().hex}@example.com"
    headers, user_id, _ = register_actor(email=email, display_name=name)
    add_member_with_role(admin, org_id, email, role)
    return headers, user_id


def _decide(client: TestClient, headers: dict, gate_id, decision="approve", key=None):
    return client.post(
        f"/gates/{gate_id}/decision",
        json={"decision": decision},
        headers={**headers, "Idempotency-Key": key or str(uuid.uuid4())},
    )


def _gate(client: TestClient, headers: dict, gate_id) -> dict:
    response = client.get(f"/gates/{gate_id}", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _deciders(body: dict) -> list[tuple[str, str]]:
    return [(d["display_name"], d["role"]) for d in body["deciders"]]


@pytest.mark.asyncio
async def test_the_decider_keeps_the_role_they_decided_as(
    client: TestClient, register_actor, add_member_with_role
):
    admin, _, org_id = register_actor(display_name="Zed Admin")
    tender_id = _tender(client, admin, org_id)
    _, gate_id = await _open_gate(tender_id)
    manager, manager_id = _member(
        register_actor, add_member_with_role, admin, org_id, "Bea Manager", "bid_manager"
    )

    decided = _decide(client, manager, gate_id)

    assert decided.status_code == 200, decided.text
    body = decided.json()
    assert body["decided_by"] == manager_id
    assert body["decided_by_name"] == "Bea Manager"
    assert body["decided_by_role"] == "bid_manager"
    assert body["can_decide"] is False

    # The admin demotes the decider: the record keeps the role they held.
    demoted = client.patch(
        f"/organizations/{org_id}/members/{manager_id}",
        json={"role": "talent_reviewer"},
        headers=admin,
    )
    assert demoted.status_code == 200, demoted.text
    after_demotion = _gate(client, admin, gate_id)
    assert after_demotion["decided_by_role"] == "bid_manager"
    assert after_demotion["decided_by_name"] == "Bea Manager"

    # Then removes them: the name still resolves, from users.
    removed = client.delete(f"/organizations/{org_id}/members/{manager_id}", headers=admin)
    assert removed.status_code == 204, removed.text
    after_removal = _gate(client, admin, gate_id)
    assert after_removal["decided_by_role"] == "bid_manager"
    assert after_removal["decided_by_name"] == "Bea Manager"


@pytest.mark.asyncio
async def test_a_gate_decided_before_053_reads_role_not_recorded(
    client: TestClient, register_actor
):
    admin, _, org_id = register_actor(display_name="Zed Admin")
    tender_id = _tender(client, admin, org_id)
    _, gate_id = await _open_gate(tender_id)
    assert _decide(client, admin, gate_id).status_code == 200
    async with UnitOfWork() as uow:
        await uow.session.execute(
            text("UPDATE approval_gates SET decided_by_role = NULL WHERE id = :id"),
            {"id": gate_id},
        )
        await uow.commit()

    body = _gate(client, admin, gate_id)

    assert body["decided_by_name"] == "Zed Admin"
    assert body["decided_by_role"] is None


@pytest.mark.asyncio
async def test_can_decide_is_for_the_caller_and_only_while_the_gate_is_open(
    client: TestClient, register_actor, add_member_with_role
):
    admin, _, org_id = register_actor(display_name="Zed Admin")
    tender_id = _tender(client, admin, org_id)
    run_id, gate_id = await _open_gate(tender_id)
    callers = {Role.ADMIN: admin}
    for role in Role:
        if role != Role.ADMIN:
            callers[role], _ = _member(
                register_actor, add_member_with_role, admin, org_id, f"A {role}", role.value
            )

    for role, headers in callers.items():
        expected = role in MAY_DECIDE_REQUIREMENTS
        assert _gate(client, headers, gate_id)["can_decide"] is expected, role
        [listed] = client.get(f"/workflow-runs/{run_id}/gates", headers=headers).json()
        assert listed["can_decide"] is expected, role

    assert _decide(client, admin, gate_id).status_code == 200
    for role, headers in callers.items():
        assert _gate(client, headers, gate_id)["can_decide"] is False, role


@pytest.mark.asyncio
async def test_deciders_follow_role_changes_and_removals_on_open_and_decided_gates(
    client: TestClient, register_actor, add_member_with_role
):
    admin, _, org_id = register_actor(display_name="Zed Admin")
    tender_id = _tender(client, admin, org_id)
    _, gate_id = await _open_gate(tender_id)
    _, writer_id = _member(
        register_actor, add_member_with_role, admin, org_id, "Pat Writer", "proposal_writer"
    )
    _, approver_id = _member(
        register_actor, add_member_with_role, admin, org_id, "Abe Approver", "approver"
    )
    _, manager_id = _member(
        register_actor, add_member_with_role, admin, org_id, "Bea Manager", "bid_manager"
    )

    assert _deciders(_gate(client, admin, gate_id)) == [
        ("Bea Manager", "bid_manager"),
        ("Pat Writer", "proposal_writer"),
        ("Zed Admin", "admin"),
    ]

    # The approver becomes a solution architect: now a decider.
    client.patch(
        f"/organizations/{org_id}/members/{approver_id}",
        json={"role": "solution_architect"},
        headers=admin,
    )
    # The writer is removed: no longer listed.
    client.delete(f"/organizations/{org_id}/members/{writer_id}", headers=admin)
    expected = [
        ("Abe Approver", "solution_architect"),
        ("Bea Manager", "bid_manager"),
        ("Zed Admin", "admin"),
    ]
    assert _deciders(_gate(client, admin, gate_id)) == expected

    # Q2: a decided gate lists them the same way.
    assert _decide(client, admin, gate_id).status_code == 200
    assert _deciders(_gate(client, admin, gate_id)) == expected
    assert manager_id in [d["user_id"] for d in _gate(client, admin, gate_id)["deciders"]]


@pytest.mark.asyncio
async def test_a_conflicting_decision_says_the_role_the_gate_was_decided_as(
    client: TestClient, register_actor, add_member_with_role
):
    admin, _, org_id = register_actor(display_name="Zed Admin")
    tender_id = _tender(client, admin, org_id)
    _, gate_id = await _open_gate(tender_id)
    manager, _ = _member(
        register_actor, add_member_with_role, admin, org_id, "Bea Manager", "bid_manager"
    )
    assert _decide(client, manager, gate_id).status_code == 200

    conflict = _decide(client, admin, gate_id, decision="reject")

    assert conflict.status_code == 409, conflict.text
    details = conflict.json()["error"]["details"]
    assert details["decided_by_name"] == "Bea Manager"
    assert details["decided_by_role"] == "bid_manager"


@pytest.mark.asyncio
async def test_the_decider_repeating_the_decision_under_a_new_key_gets_the_full_answer(
    client: TestClient, register_actor, add_member_with_role
):
    """The same person sends the same decision again with a new key, so the
    idempotency dependency has nothing to replay: record_decision takes its
    replay path, which builds and stores the answer too (its before_commit).
    The answer is the whole gate, names, role and deciders included."""
    admin, _, org_id = register_actor(display_name="Zed Admin")
    tender_id = _tender(client, admin, org_id)
    _, gate_id = await _open_gate(tender_id)
    manager, manager_id = _member(
        register_actor, add_member_with_role, admin, org_id, "Bea Manager", "bid_manager"
    )
    first = _decide(client, manager, gate_id)
    assert first.status_code == 200, first.text

    again = _decide(client, manager, gate_id)

    assert again.status_code == 200, again.text
    body = again.json()
    assert body["status"] == "approved"
    assert body["decided_by"] == manager_id
    assert body["decided_by_name"] == "Bea Manager"
    assert body["decided_by_role"] == "bid_manager"
    assert _deciders(body) == [("Bea Manager", "bid_manager"), ("Zed Admin", "admin")]
    assert body["can_decide"] is False
    assert body == first.json(), "the same gate, answered the same way"


async def _records_for_key(key: str) -> int:
    async with UnitOfWork() as uow:
        return (
            await uow.session.execute(
                select(func.count())
                .select_from(IdempotencyRecord)
                .where(IdempotencyRecord.idempotency_key == key)
            )
        ).scalar_one()


@pytest.mark.asyncio
async def test_a_refused_decision_leaves_no_key_behind_and_a_retry_decides(
    client: TestClient, register_actor, add_member_with_role, monkeypatch
):
    """Q1: the writer passes the route's permission check, then is demoted
    before the decision's own transaction reads the role (a stand-in for a
    demotion landing between the two: the route's tender read is the step
    between them). Refused with 403 and nothing written; the claim on the
    key is released, so the same key, once the role is back, decides."""
    admin, _, org_id = register_actor(display_name="Zed Admin")
    tender_id = _tender(client, admin, org_id)
    _, gate_id = await _open_gate(tender_id)
    writer, writer_id = _member(
        register_actor, add_member_with_role, admin, org_id, "Pat Writer", "proposal_writer"
    )
    key = str(uuid.uuid4())
    real_get_tender = tender_service.get_tender

    async def demoted_meanwhile(tender_id):
        async with UnitOfWork() as uow:
            await uow.session.execute(
                text(
                    "UPDATE organization_memberships SET role = 'talent_reviewer' "
                    "WHERE organization_id = :org AND user_id = :user"
                ),
                {"org": org_id, "user": writer_id},
            )
            await uow.commit()
        return await real_get_tender(tender_id)

    monkeypatch.setattr(tender_service, "get_tender", demoted_meanwhile)
    refused = _decide(client, writer, gate_id, key=key)
    monkeypatch.setattr(tender_service, "get_tender", real_get_tender)

    assert refused.status_code == 403, refused.text
    assert refused.json()["error"]["code"] == "ROLE_NOT_PERMITTED"
    assert _gate(client, admin, gate_id)["status"] == "pending"
    assert await _records_for_key(key) == 0, "a refusal must not keep the key"

    restored = client.patch(
        f"/organizations/{org_id}/members/{writer_id}",
        json={"role": "proposal_writer"},
        headers=admin,
    )
    assert restored.status_code == 200, restored.text
    retried = _decide(client, writer, gate_id, key=key)

    assert retried.status_code == 200, retried.text
    assert retried.json()["decided_by_role"] == "proposal_writer"
    # And the same key again replays that answer, unchanged.
    replayed = _decide(client, writer, gate_id, key=key)
    assert replayed.status_code == 200
    assert replayed.json() == retried.json()


@pytest.mark.asyncio
async def test_a_person_removed_during_their_decision_is_told_they_are_not_a_member(
    client: TestClient, register_actor, add_member_with_role, monkeypatch
):
    """The case above, with the person removed instead of demoted: the
    refusal is about their membership, not their role."""
    admin, _, org_id = register_actor(display_name="Zed Admin")
    tender_id = _tender(client, admin, org_id)
    _, gate_id = await _open_gate(tender_id)
    writer, writer_id = _member(
        register_actor, add_member_with_role, admin, org_id, "Pat Writer", "proposal_writer"
    )
    real_get_tender = tender_service.get_tender

    async def removed_meanwhile(tender_id):
        async with UnitOfWork() as uow:
            await uow.session.execute(
                text(
                    "DELETE FROM organization_memberships "
                    "WHERE organization_id = :org AND user_id = :user"
                ),
                {"org": org_id, "user": writer_id},
            )
            await uow.commit()
        return await real_get_tender(tender_id)

    with monkeypatch.context() as during:
        during.setattr(tender_service, "get_tender", removed_meanwhile)
        refused = _decide(client, writer, gate_id)

    assert refused.status_code == 403, refused.text
    assert refused.json()["error"]["code"] == "ORG_ACCESS_DENIED"
    assert _gate(client, admin, gate_id)["status"] == "pending"
