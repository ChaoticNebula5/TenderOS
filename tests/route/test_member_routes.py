"""PR 48 (item 66's B2a, decision 0144): the organization's members, and the
admin's two actions on a member.

- GET /organizations/{org_id}/members: every role reads every member's user
  id, display name and role, ordered by name; only an admin reads emails.
- PATCH and DELETE /organizations/{org_id}/members/{user_id}: admin only,
  audited; refused with 409 LAST_ADMIN when the organization would be left
  with no admin, the admin doing it to themself included.
- A removed member's next request is 403 ORG_ACCESS_DENIED, and a stream
  ticket minted before the removal is refused when the stream opens.

Real routes, the fake provider and the test databases; every name and email
is made up.
"""

import asyncio
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from tenderos_api.sse_tickets import SCOPE_WORKFLOW_RUN, mint_sse_ticket
from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import membership_service

ALL_ROLES = tuple(role.value for role in Role)
NON_ADMIN_ROLES = tuple(role for role in ALL_ROLES if role != Role.ADMIN.value)


@pytest.fixture
def team(client: TestClient, register_actor, add_member_with_role):
    """An organization with its founding admin and one member of every
    other role. Returns (org_id, {role: (headers, user_id)})."""
    admin_headers, admin_id, org_id = register_actor()
    people = {Role.ADMIN.value: (admin_headers, admin_id)}
    for role in NON_ADMIN_ROLES:
        email = f"{uuid.uuid4()}@example.com"
        headers, user_id, _ = register_actor(email=email)
        add_member_with_role(admin_headers, org_id, email, role)
        people[role] = (headers, user_id)
    return org_id, people


def _members(client: TestClient, org_id: str, headers: dict) -> list[dict]:
    response = client.get(f"/organizations/{org_id}/members", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


async def _audit(org_id: str, action: str) -> list[AuditEvent]:
    async with get_session() as session:
        result = await session.execute(
            select(AuditEvent)
            .where(
                AuditEvent.organization_id == uuid.UUID(org_id),
                AuditEvent.action == action,
            )
            .order_by(AuditEvent.created_at)
        )
        return list(result.scalars().all())


# ------------------------------------------------------------- the list


@pytest.mark.parametrize("role", ALL_ROLES)
def test_every_role_reads_every_members_name_and_role(client: TestClient, team, role):
    org_id, people = team
    members = _members(client, org_id, people[role][0])

    assert {m["user_id"] for m in members} == {user_id for _, user_id in people.values()}
    assert {m["role"] for m in members} == set(ALL_ROLES)
    assert all(m["display_name"] == "Route Test User" for m in members)
    if role == Role.ADMIN.value:
        assert all(m["email"] and "@" in m["email"] for m in members)
    else:
        assert all(m["email"] is None for m in members), "only an admin reads emails"


def test_members_are_ordered_by_display_name(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    zed_headers, _, _ = register_actor()
    amy_headers, _, _ = register_actor()
    for person_headers, name in ((zed_headers, "Zed Zimmer"), (amy_headers, "Amy Abbot")):
        assert (
            client.patch(
                "/auth/me", json={"display_name": name}, headers=person_headers
            ).status_code
            == 200
        )
    zed_email = client.get("/auth/me", headers=zed_headers).json()["user"]["email"]
    amy_email = client.get("/auth/me", headers=amy_headers).json()["user"]["email"]
    for email in (zed_email, amy_email):
        added = client.post(
            f"/organizations/{org_id}/memberships",
            json={"email": email, "role": "approver"},
            headers=headers,
        )
        assert added.status_code == 201, added.text

    names = [m["display_name"] for m in _members(client, org_id, headers)]

    assert names == ["Amy Abbot", "Route Test User", "Zed Zimmer"]


def test_a_non_member_reads_no_members(client: TestClient, team, register_actor):
    org_id, _ = team
    outsider_headers, _, _ = register_actor()

    response = client.get(f"/organizations/{org_id}/members", headers=outsider_headers)

    assert response.status_code == 403
    assert response.json()["error"] == {
        "code": "ORG_ACCESS_DENIED",
        "message": "Not a member of this organization.",
    }


# --------------------------------------------- who may change or remove


@pytest.mark.parametrize("role", NON_ADMIN_ROLES)
def test_only_an_admin_changes_a_role_or_removes_a_member(client: TestClient, team, role):
    org_id, people = team
    target = people[Role.APPROVER.value][1]

    patched = client.patch(
        f"/organizations/{org_id}/members/{target}",
        json={"role": Role.PROPOSAL_WRITER.value},
        headers=people[role][0],
    )
    removed = client.delete(f"/organizations/{org_id}/members/{target}", headers=people[role][0])

    for refused in (patched, removed):
        assert refused.status_code == 403
        # They are a member: the answer is about their role, and says so.
        assert refused.json()["error"] == {
            "code": "ROLE_NOT_PERMITTED",
            "message": "Your role in this organization does not allow this.",
        }


@pytest.mark.asyncio
async def test_an_admin_changes_a_role_audited_and_the_same_role_again_writes_nothing(
    client: TestClient, team
):
    org_id, people = team
    admin_headers = people[Role.ADMIN.value][0]
    target = people[Role.APPROVER.value][1]

    changed = client.patch(
        f"/organizations/{org_id}/members/{target}",
        json={"role": Role.PROPOSAL_WRITER.value},
        headers=admin_headers,
    )
    again = client.patch(
        f"/organizations/{org_id}/members/{target}",
        json={"role": Role.PROPOSAL_WRITER.value},
        headers=admin_headers,
    )

    assert changed.status_code == 200, changed.text
    assert changed.json()["role"] == Role.PROPOSAL_WRITER.value
    assert changed.json()["display_name"] == "Route Test User"
    assert again.status_code == 200
    events = await _audit(org_id, "change_member_role")
    assert len(events) == 1, "the no-op wrote nothing"
    assert events[0].target_id == uuid.UUID(target)
    assert events[0].before == {"role": "approver"}
    assert events[0].after == {"role": "proposal_writer"}


@pytest.mark.asyncio
async def test_an_admin_removes_a_member_audited_and_the_user_stays(client: TestClient, team):
    org_id, people = team
    target = people[Role.APPROVER.value][1]

    removed = client.delete(
        f"/organizations/{org_id}/members/{target}", headers=people[Role.ADMIN.value][0]
    )

    assert removed.status_code == 204
    assert target not in {m["user_id"] for m in _members(client, org_id, people["admin"][0])}
    events = await _audit(org_id, "remove_membership")
    assert [(e.target_id, e.before) for e in events] == [(uuid.UUID(target), {"role": "approver"})]
    async with UnitOfWork() as uow:
        user = await uow.users.get(uuid.UUID(target))
    assert user is not None and user.display_name == "Route Test User", "the user and name stay"


def test_a_user_who_is_not_a_member_is_not_found(client: TestClient, team):
    org_id, people = team
    stranger = str(uuid.uuid4())
    admin_headers = people[Role.ADMIN.value][0]

    patched = client.patch(
        f"/organizations/{org_id}/members/{stranger}",
        json={"role": "approver"},
        headers=admin_headers,
    )
    removed = client.delete(f"/organizations/{org_id}/members/{stranger}", headers=admin_headers)

    assert patched.status_code == 404 and patched.json()["error"]["code"] == "MEMBER_NOT_FOUND"
    assert removed.status_code == 404 and removed.json()["error"]["code"] == "MEMBER_NOT_FOUND"


def test_an_unknown_role_is_refused(client: TestClient, team):
    org_id, people = team
    response = client.patch(
        f"/organizations/{org_id}/members/{people['approver'][1]}",
        json={"role": "owner"},
        headers=people[Role.ADMIN.value][0],
    )
    assert response.status_code == 422


# ------------------------------------------------------- the last admin


def test_the_only_admin_cannot_be_demoted_or_removed_even_by_themself(
    client: TestClient, register_actor
):
    headers, admin_id, org_id = register_actor()

    demoted = client.patch(
        f"/organizations/{org_id}/members/{admin_id}", json={"role": "approver"}, headers=headers
    )
    removed = client.delete(f"/organizations/{org_id}/members/{admin_id}", headers=headers)

    for response in (demoted, removed):
        assert response.status_code == 409, response.text
        assert response.json()["error"]["code"] == "LAST_ADMIN"
    assert [m["role"] for m in _members(client, org_id, headers)] == ["admin"]


def test_with_a_second_admin_an_admin_may_demote_and_another_may_remove_themself(
    client: TestClient, register_actor, add_member_with_role
):
    headers, admin_id, org_id = register_actor()
    second_email = f"{uuid.uuid4()}@example.com"
    second_headers, second_id, _ = register_actor(email=second_email)
    add_member_with_role(headers, org_id, second_email, "admin")

    demoted_self = client.patch(
        f"/organizations/{org_id}/members/{admin_id}", json={"role": "approver"}, headers=headers
    )
    assert demoted_self.status_code == 200, demoted_self.text

    # The second admin is now the only one: removing themself is refused.
    last = client.delete(f"/organizations/{org_id}/members/{second_id}", headers=second_headers)
    assert last.status_code == 409 and last.json()["error"]["code"] == "LAST_ADMIN"

    # Promote the first back; now the second may remove themself.
    promoted = client.patch(
        f"/organizations/{org_id}/members/{admin_id}",
        json={"role": "admin"},
        headers=second_headers,
    )
    assert promoted.status_code == 200
    left = client.delete(f"/organizations/{org_id}/members/{second_id}", headers=second_headers)
    assert left.status_code == 204


@pytest.mark.asyncio
async def test_two_admins_demoting_each_other_at_once_leave_one_admin(register_actor):
    _, first_id, org_id = register_actor()
    _, second_id, _ = register_actor()
    async with UnitOfWork() as uow:
        await uow.memberships.create(uuid.UUID(org_id), uuid.UUID(second_id), Role.ADMIN)
        await uow.commit()
    org, first, second = uuid.UUID(org_id), uuid.UUID(first_id), uuid.UUID(second_id)

    results = await asyncio.gather(
        membership_service.change_role(org, first, Role.APPROVER, second),
        membership_service.change_role(org, second, Role.APPROVER, first),
        return_exceptions=True,
    )

    refused = [r for r in results if isinstance(r, membership_service.LastAdminError)]
    assert len(refused) == 1, results
    async with UnitOfWork() as uow:
        assert await uow.memberships.count_admins(org) == 1


# ---------------------------------------------------- a removed member


@pytest.mark.asyncio
async def test_a_removed_members_next_request_and_held_ticket_are_refused(client: TestClient, team):
    org_id, people = team
    member_headers, member_id = people[Role.APPROVER.value]
    admin_headers = people[Role.ADMIN.value][0]
    tender = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Removal Bid"}, headers=admin_headers
    ).json()
    assert client.get(f"/tenders/{tender['id']}", headers=member_headers).status_code == 200
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(uuid.UUID(tender["id"]), "v1", {})
        await uow.commit()
    ticket = await mint_sse_ticket(uuid.UUID(member_id), run.id, SCOPE_WORKFLOW_RUN)

    removed = client.delete(f"/organizations/{org_id}/members/{member_id}", headers=admin_headers)
    assert removed.status_code == 204

    next_read = client.get(f"/tenders/{tender['id']}", headers=member_headers)
    assert next_read.status_code == 403
    assert next_read.json()["error"]["code"] == "ORG_ACCESS_DENIED"
    stream = client.get(f"/workflow-runs/{run.id}/events/stream", params={"ticket": ticket})
    assert stream.status_code == 403
    assert stream.json()["error"]["code"] == "ORG_ACCESS_DENIED"
