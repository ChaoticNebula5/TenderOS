"""PR 49 (item 66's B2b, decision 0145): every response that carries a
person's user id carries their display name beside it, from users, so a
removed member's name still resolves.

One test per name field, through its real route: a bid's creator, an
employee's verifier, a knowledge selection's two people, a run event's
actor (a user's name; none for a system actor) and an added member. The
gate's names are tests/route/test_gate_people_routes.py; the schema-wide
guard is tests/route/test_response_user_names.py. Every value is fake.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from tenderos_backend.db.unit_of_work import UnitOfWork


def _member(register_actor, add_member_with_role, admin, org_id, name: str, role: str):
    email = f"{uuid.uuid4().hex}@example.com"
    headers, user_id, _ = register_actor(email=email, display_name=name)
    add_member_with_role(admin, org_id, email, role)
    return headers, user_id


def _remove(client: TestClient, admin, org_id, user_id) -> None:
    response = client.delete(f"/organizations/{org_id}/members/{user_id}", headers=admin)
    assert response.status_code == 204, response.text


def test_a_bid_names_its_creator_on_every_route_and_after_they_leave(
    client: TestClient, register_actor, add_member_with_role
):
    admin, _, org_id = register_actor(display_name="Zed Admin")
    manager, manager_id = _member(
        register_actor, add_member_with_role, admin, org_id, "Bea Manager", "bid_manager"
    )
    key = str(uuid.uuid4())

    created = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Named bid"},
        headers={**manager, "Idempotency-Key": key},
    )
    assert created.status_code == 201, created.text
    tender_id = created.json()["id"]
    assert created.json()["created_by_name"] == "Bea Manager"
    replayed = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Named bid"},
        headers={**manager, "Idempotency-Key": key},
    )
    assert replayed.json() == created.json(), "the stored answer carries the name too"

    _remove(client, admin, org_id, manager_id)

    [listed] = client.get(f"/organizations/{org_id}/tenders", headers=admin).json()
    assert listed["created_by_name"] == "Bea Manager"
    assert client.get(f"/tenders/{tender_id}", headers=admin).json()["created_by_name"] == (
        "Bea Manager"
    )
    patched = client.patch(f"/tenders/{tender_id}", json={"name": "Renamed"}, headers=admin)
    assert patched.status_code == 200, patched.text
    assert patched.json()["created_by_name"] == "Bea Manager"


@pytest.mark.asyncio
async def test_an_employee_names_who_verified_them(client: TestClient, register_actor):
    admin, _, org_id = register_actor(display_name="Zed Admin")
    async with UnitOfWork() as uow:
        item, _ = await uow.knowledge.create_employee(
            organization_id=uuid.UUID(org_id),
            name="Dana Whitfield",
            content_fingerprint=uuid.uuid4().hex,
            title="Dana Whitfield",
        )
        await uow.commit()
    item_id = str(item.id)

    verified = client.post(
        f"/employees/{item_id}/verify", json={"eligible_for_bid": True}, headers=admin
    )

    assert verified.status_code == 200, verified.text
    assert verified.json()["profile_verified_by_name"] == "Zed Admin"
    assert (
        client.get(f"/employees/{item_id}", headers=admin).json()["profile_verified_by_name"]
        == "Zed Admin"
    )
    [listed] = client.get(f"/organizations/{org_id}/employees", headers=admin).json()
    assert listed["profile_verified_by_name"] == "Zed Admin"


@pytest.mark.asyncio
async def test_a_knowledge_selection_names_who_selected_and_who_removed_it(
    client: TestClient, register_actor, add_member_with_role
):
    admin, _, org_id = register_actor(display_name="Zed Admin")
    architect, architect_id = _member(
        register_actor, add_member_with_role, admin, org_id, "Sol Architect", "solution_architect"
    )
    tender_id = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Selections bid"}, headers=admin
    ).json()["id"]
    async with UnitOfWork() as uow:
        item, _ = await uow.knowledge.create_employee(
            organization_id=uuid.UUID(org_id),
            name="Dana Whitfield",
            content_fingerprint=uuid.uuid4().hex,
            title="Dana Whitfield",
        )
        await uow.commit()
    path = f"/tenders/{tender_id}/knowledge-selections/{item.id}"

    selected = client.put(
        path,
        json={"selected": True},
        headers={**architect, "Idempotency-Key": str(uuid.uuid4())},
    )
    assert selected.status_code == 200, selected.text
    assert selected.json()["selected_by_name"] == "Sol Architect"
    assert selected.json()["deselected_by_name"] is None

    removed = client.put(
        path,
        json={"selected": False},
        headers={**admin, "Idempotency-Key": str(uuid.uuid4())},
    )
    assert removed.status_code == 200, removed.text
    assert removed.json()["deselected_by_name"] == "Zed Admin"

    _remove(client, admin, org_id, architect_id)
    [listed] = client.get(f"/tenders/{tender_id}/knowledge-selections", headers=admin).json()
    assert listed["selected_by_name"] == "Sol Architect"
    assert listed["deselected_by_name"] == "Zed Admin"


@pytest.mark.asyncio
async def test_a_run_event_names_a_user_actor_and_no_one_for_the_system(
    client: TestClient, register_actor
):
    admin, admin_id, org_id = register_actor(display_name="Zed Admin")
    tender_id = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Events bid"}, headers=admin
    ).json()["id"]
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(uuid.UUID(tender_id), "v1", {})
        # The system event carries a real user's id too (a system action
        # taken for a person): only actor_type decides whether it is named.
        for actor_type, actor_id in (("user", admin_id), ("system", admin_id)):
            await uow.audit.create(
                organization_id=uuid.UUID(org_id),
                actor_type=actor_type,
                actor_id=actor_id,
                action="test_event",
                tender_id=uuid.UUID(tender_id),
                workflow_run_id=run.id,
            )
        await uow.commit()

    response = client.get(f"/workflow-runs/{run.id}/events", headers=admin)

    assert response.status_code == 200, response.text
    names = {e["actor_type"]: e["actor_name"] for e in response.json()}
    assert names == {"user": "Zed Admin", "system": None}


def test_adding_a_member_names_them(client: TestClient, register_actor):
    admin, _, org_id = register_actor(display_name="Zed Admin")
    email = f"{uuid.uuid4().hex}@example.com"
    _, user_id, _ = register_actor(email=email, display_name="New Colleague")

    added = client.post(
        f"/organizations/{org_id}/memberships",
        json={"email": email, "role": "approver"},
        headers=admin,
    )

    assert added.status_code == 201, added.text
    assert added.json()["user_id"] == user_id
    assert added.json()["display_name"] == "New Colleague"
