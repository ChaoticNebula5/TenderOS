"""PR 48 (decision 3, user Q3 and Q4): a display name is required at sign-up
and set with PATCH /auth/me, both under core/display_name.py's rule. A name
change is audited once per organization the person belongs to. The rule's
own cases are in tests/unit/test_display_name.py; these check that both
routes apply it and what they answer. Every name and email is made up.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.session import get_session


def _register(client: TestClient, registration_body, display_name: object) -> object:
    # The route tests' shared body and password (conftest.registration_body).
    body = registration_body(org_name="Name Rules Org", display_name=display_name)
    return client.post("/auth/register", json=body)


@pytest.mark.parametrize(
    "display_name",
    [None, "", "   ", "x" * 81, "Asha\tRao", "Asha\nRao", "Asha\u2028Rao"],
    ids=["missing", "empty", "spaces", "81 characters", "tab", "newline", "line separator"],
)
def test_register_refuses_a_name_that_breaks_the_rule(
    client: TestClient, registration_body, display_name
):
    response = _register(client, registration_body, display_name)

    assert response.status_code == 422, response.text


def test_register_trims_the_name_and_returns_it(client: TestClient, registration_body):
    response = _register(client, registration_body, "  Asha Rao  ")

    assert response.status_code == 201, response.text
    assert response.json()["user"]["display_name"] == "Asha Rao"


def test_register_accepts_a_name_with_joiners(client: TestClient, registration_body):
    name = "क्\u200dष अ\u200cय"
    response = _register(client, registration_body, name)

    assert response.status_code == 201, response.text
    assert response.json()["user"]["display_name"] == name


def test_me_lists_memberships_with_organization_names(client: TestClient, register_actor):
    headers, _, org_id = register_actor(org_name="Named Org")

    body = client.get("/auth/me", headers=headers).json()

    assert body["user"]["display_name"] == "Route Test User"
    # PR 67: the fourth field, actions, is test_role_permissions.py's.
    [membership] = body["memberships"]
    del membership["actions"]
    assert membership == {
        "organization_id": org_id,
        "organization_name": "Named Org",
        "role": "admin",
    }


@pytest.mark.parametrize("display_name", ["", "   ", "y" * 81, "Asha\nRao"])
def test_patch_me_refuses_a_name_that_breaks_the_rule(
    client: TestClient, register_actor, display_name
):
    headers, _, _ = register_actor()

    response = client.patch("/auth/me", json={"display_name": display_name}, headers=headers)

    assert response.status_code == 422, response.text
    assert client.get("/auth/me", headers=headers).json()["user"]["display_name"] == (
        "Route Test User"
    )


def test_patch_me_needs_a_signed_in_user(client: TestClient):
    response = client.patch("/auth/me", json={"display_name": "Anyone"})

    assert response.status_code in (401, 403)


@pytest.mark.asyncio
async def test_patch_me_sets_the_trimmed_name_audited_once_per_organization(
    client: TestClient, register_actor, add_member_with_role
):
    email = f"{uuid.uuid4()}@example.com"
    headers, user_id, own_org = register_actor(email=email)
    other_headers, _, other_org = register_actor()
    add_member_with_role(other_headers, other_org, email, "approver")

    response = client.patch("/auth/me", json={"display_name": "  Asha Rao "}, headers=headers)
    again = client.patch("/auth/me", json={"display_name": "Asha Rao"}, headers=headers)

    assert response.status_code == 200, response.text
    assert response.json()["user"]["display_name"] == "Asha Rao"
    assert again.status_code == 200
    async with get_session() as session:
        events = list(
            (
                await session.execute(
                    select(AuditEvent).where(
                        AuditEvent.action == "update_display_name",
                        AuditEvent.target_id == uuid.UUID(user_id),
                    )
                )
            )
            .scalars()
            .all()
        )
    assert sorted(str(e.organization_id) for e in events) == sorted([own_org, other_org])
    assert all(e.before == {"display_name": "Route Test User"} for e in events)
    assert all(e.after == {"display_name": "Asha Rao"} for e in events)
    assert len(events) == 2, "the unchanged second call wrote nothing"


def test_me_lists_memberships_in_the_order_joined(
    client: TestClient, register_actor, add_member_with_role
):
    # PR 48: the web app falls back to the first membership, so "first" is
    # the organization the person joined first (their own, from sign-up).
    email = f"{uuid.uuid4()}@example.com"
    headers, _, own_org = register_actor(email=email, org_name="Own Org")
    for name in ("Later Org A", "Later Org B"):
        other_headers, _, other_org = register_actor(org_name=name)
        add_member_with_role(other_headers, other_org, email, "approver")

    memberships = client.get("/auth/me", headers=headers).json()["memberships"]

    assert [m["organization_name"] for m in memberships] == [
        "Own Org",
        "Later Org A",
        "Later Org B",
    ]
    assert memberships[0]["organization_id"] == own_org
