"""PR 67: what a role may do, as the API serves it.

- GET /auth/me: each membership carries the actions its role may take.
- GET /auth/role-permissions: every role with its actions, for any signed-in
  person, a member of an organization or not.

Both are held to rbac.ACTION_ROLES itself. Equality alone would pass a copy
of the table that happens to be right today, so one test changes the table
and expects both answers to follow.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from tenderos_backend.core.enums import Role
from tenderos_backend.domain.policies.rbac import ACTION_ROLES

ROLES = tuple(role.value for role in Role)


def _in_table(role: str) -> list[str]:
    return sorted(action for action, roles in ACTION_ROLES.items() if role in roles)


def _me(client: TestClient, headers: dict[str, str]) -> dict:
    response = client.get("/auth/me", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _my_memberships(client: TestClient, headers: dict[str, str]) -> dict[str, tuple[str, list]]:
    """organization id -> (role, actions)"""
    return {
        m["organization_id"]: (m["role"], m["actions"]) for m in _me(client, headers)["memberships"]
    }


def _table(client: TestClient, headers: dict[str, str]) -> list[dict]:
    response = client.get("/auth/role-permissions", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


# --------------------------------------------------------------- /auth/me


@pytest.mark.parametrize("role", ROLES)
def test_me_gives_each_role_its_actions_from_the_table(
    client: TestClient, register_actor, add_member_with_role, role
):
    admin_headers, _, org_id = register_actor()
    email = f"{uuid.uuid4()}@example.com"
    headers, _, _ = register_actor(email=email)
    add_member_with_role(admin_headers, org_id, email, role)

    assert _my_memberships(client, headers)[org_id] == (role, _in_table(role))


def test_two_memberships_with_different_roles_each_get_their_own_list(
    client: TestClient, register_actor, add_member_with_role
):
    email = f"{uuid.uuid4()}@example.com"
    headers, _, own_org = register_actor(email=email)
    other_headers, _, other_org = register_actor()
    add_member_with_role(other_headers, other_org, email, "proposal_writer")

    assert _in_table("admin") != _in_table("proposal_writer")
    assert _my_memberships(client, headers) == {
        own_org: ("admin", _in_table("admin")),
        other_org: ("proposal_writer", _in_table("proposal_writer")),
    }


def test_a_role_change_shows_on_the_next_me(
    client: TestClient, register_actor, add_member_with_role
):
    admin_headers, _, org_id = register_actor()
    email = f"{uuid.uuid4()}@example.com"
    headers, user_id, _ = register_actor(email=email)
    add_member_with_role(admin_headers, org_id, email, "talent_reviewer")
    assert _my_memberships(client, headers)[org_id][1] == _in_table("talent_reviewer")

    changed = client.patch(
        f"/organizations/{org_id}/members/{user_id}",
        json={"role": "approver"},
        headers=admin_headers,
    )

    assert changed.status_code == 200, changed.text
    assert _in_table("approver") != _in_table("talent_reviewer")
    assert _my_memberships(client, headers)[org_id] == ("approver", _in_table("approver"))


def test_changing_your_name_answers_with_the_same_memberships(client: TestClient, register_actor):
    """PATCH /auth/me answers with the same body as GET /auth/me."""
    headers, _, _ = register_actor()

    patched = client.patch("/auth/me", json={"display_name": "Asha Rao"}, headers=headers)

    assert patched.status_code == 200, patched.text
    assert patched.json() == _me(client, headers)


# --------------------------------------------------------------- the table


def test_the_table_read_is_the_role_table(client: TestClient, register_actor):
    headers, _, _ = register_actor()

    rows = _table(client, headers)

    assert [row["role"] for row in rows] == list(ROLES), "every role, once"
    served = {
        action: frozenset(Role(row["role"]) for row in rows if action in row["actions"])
        for row in rows
        for action in row["actions"]
    }
    assert served == ACTION_ROLES
    for row in rows:
        assert row["actions"] == sorted(set(row["actions"])), row["role"]


def test_a_person_in_no_organization_reads_the_table(
    client: TestClient, register_actor, add_member_with_role
):
    headers, user_id, org_id = register_actor()
    email = f"{uuid.uuid4()}@example.com"
    successor_headers, _, _ = register_actor(email=email)
    add_member_with_role(headers, org_id, email, "admin")
    removed = client.delete(f"/organizations/{org_id}/members/{user_id}", headers=successor_headers)
    assert removed.status_code == 204, removed.text
    assert _me(client, headers)["memberships"] == []

    assert _table(client, headers) == _table(client, successor_headers)


# -------------------------------------------------------------------- both


def test_both_answers_follow_the_table_when_it_changes(
    client: TestClient, register_actor, monkeypatch
):
    headers, _, org_id = register_actor()
    assert "create_bid" in _my_memberships(client, headers)[org_id][1]

    monkeypatch.setitem(ACTION_ROLES, "create_bid", frozenset({Role.TALENT_REVIEWER}))

    assert "create_bid" not in _my_memberships(client, headers)[org_id][1]
    holders = {row["role"] for row in _table(client, headers) if "create_bid" in row["actions"]}
    assert holders == {"talent_reviewer"}


@pytest.mark.parametrize("path", ["/auth/me", "/auth/role-permissions"])
@pytest.mark.parametrize(
    "headers", [{}, {"Authorization": "Bearer garbage"}], ids=["signed out", "bad token"]
)
def test_both_need_a_signed_in_person(client: TestClient, path, headers):
    response = client.get(path, headers=headers)

    assert response.status_code == 401, response.text
