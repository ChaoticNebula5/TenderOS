"""PR 55 (decision 0151): restore, the split precondition and
compliance_checked as the routes serve them.

- PATCH /requirements/{id} with action "restore": the four roles that may
  review requirements (and so set one aside) may restore one; the other
  three get 403 and the requirement stays set aside.
- POST /requirements/{id}/split: the wording the person saw is required;
  wording the requirement no longer has is 409 REQUIREMENT_TEXT_CHANGED.
- compliance_checked on the list, the single read and a write's answer: true
  only where the requirement has a compliance entry.

What restore writes, its lock and what readiness then says are
tests/integration/test_requirement_restore.py. Real routes; every value is
fake.
"""

import uuid

import pytest
from citation_seed import chunk_on_new_document, new_bid
from fastapi.testclient import TestClient
from sqlalchemy import select
from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.requirement import Requirement
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork

pytestmark = pytest.mark.asyncio

TEXT = "The bidder shall deploy a resident engineer and a safety officer."
MAY_RESTORE = {"bid_manager", "solution_architect", "proposal_writer", "admin"}
ROLES = tuple(role.value for role in Role)


async def _bid(org_id: str, codes: tuple[str, ...]) -> dict[str, str]:
    """A bid with one requirement per code, all citing one chunk. Returns
    the tender's id under "tender" and each requirement's id under its code."""
    async with UnitOfWork() as uow:
        tender = await new_bid(uow, org_id)
        _, chunk = await chunk_on_new_document(
            uow, kind="rfp", filename="rfp.pdf", text=TEXT, tender_id=tender.id, page_num=3
        )
        ids = {"tender": str(tender.id)}
        for code in codes:
            requirement = await uow.requirements.create(
                tender_id=tender.id,
                display_code=code,
                requirement_text=TEXT,
                normalized_text=TEXT.lower(),
                category="staffing",
                mandatory=True,
                source_chunk_id=chunk.id,
                content_fingerprint=uuid.uuid4().hex,
            )
            ids[code] = str(requirement.id)
        await uow.commit()
        return ids


async def _set_aside(requirement_id: str) -> bool:
    async with get_session() as session:
        found = await session.get(Requirement, uuid.UUID(requirement_id))
        assert found is not None
        return found.rejected_at is not None


async def _actions(requirement_id: str) -> list[str]:
    async with get_session() as session:
        result = await session.execute(
            select(AuditEvent.action)
            .where(AuditEvent.target_id == uuid.UUID(requirement_id))
            .order_by(AuditEvent.created_at, AuditEvent.id)
        )
        return list(result.scalars().all())


async def test_the_roles_named_here_are_every_role():
    """So a new role cannot arrive without this file saying whether it may
    restore."""
    assert len(ROLES) == 7
    assert set(ROLES) >= MAY_RESTORE


async def test_the_four_roles_that_review_requirements_may_restore_and_no_other(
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
    # One set-aside requirement per role, so no role's restore helps the next.
    bid = await _bid(org_id, tuple(f"STAFF-{n:03d}" for n in range(1, len(ROLES) + 1)))
    by_role = dict(zip(ROLES, [bid[code] for code in bid if code != "tender"], strict=True))
    for requirement_id in by_role.values():
        aside = client.patch(
            f"/requirements/{requirement_id}", json={"action": "reject"}, headers=admin
        )
        assert aside.status_code == 200, aside.text
        assert aside.json()["rejected_at"] is not None

    for role, requirement_id in by_role.items():
        response = client.patch(
            f"/requirements/{requirement_id}", json={"action": "restore"}, headers=headers[role]
        )

        if role in MAY_RESTORE:
            assert response.status_code == 200, f"{role}: {response.text}"
            body = response.json()
            assert (body["id"], body["rejected_at"]) == (requirement_id, None), role
            # As before the set aside: nobody had looked at it.
            assert body["human_reviewed"] is False, role
            assert await _set_aside(requirement_id) is False, role
            assert await _actions(requirement_id) == [
                "requirement_reject",
                "requirement_restore",
            ], role
        else:
            assert response.status_code == 403, f"{role}: {response.text}"
            assert await _set_aside(requirement_id) is True, role
            assert await _actions(requirement_id) == ["requirement_reject"], role


async def test_an_action_the_route_does_not_know_is_refused(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id, ("STAFF-001",))

    response = client.patch(
        f"/requirements/{bid['STAFF-001']}", json={"action": "bring_back"}, headers=headers
    )

    assert response.status_code == 422, response.text
    assert await _actions(bid["STAFF-001"]) == []


PARTS = [
    {"requirement_text": "The bidder shall deploy a resident engineer."},
    {"requirement_text": "The bidder shall deploy a safety officer."},
]


async def test_a_split_of_wording_that_changed_is_a_conflict_that_says_so(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id, ("STAFF-001",))
    url = f"/requirements/{bid['STAFF-001']}/split"

    missing = client.post(url, json={"new_items": PARTS}, headers=headers)
    assert missing.status_code == 422, missing.text

    stale = client.post(
        url, json={"expected_text": "Older wording.", "new_items": PARTS}, headers=headers
    )
    assert stale.status_code == 409, stale.text
    assert stale.json()["error"]["code"] == "REQUIREMENT_TEXT_CHANGED"
    assert stale.json()["error"]["message"] == (
        "This requirement's wording changed since you opened it. Read it again, then split it."
    )
    assert await _actions(bid["STAFF-001"]) == []

    done = client.post(url, json={"expected_text": TEXT, "new_items": PARTS}, headers=headers)
    assert done.status_code == 200, done.text
    assert [part["requirement_text"] for part in done.json()] == [
        part["requirement_text"] for part in PARTS
    ]

    # The same click again: the original now holds the first part's words.
    again = client.post(url, json={"expected_text": TEXT, "new_items": PARTS}, headers=headers)
    assert again.status_code == 409, again.text
    assert again.json()["error"]["code"] == "REQUIREMENT_TEXT_CHANGED"
    listed = client.get(f"/tenders/{bid['tender']}/requirements", headers=headers)
    assert len(listed.json()) == 2


async def test_compliance_checked_says_whether_a_compliance_entry_exists(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id, ("STAFF-001", "STAFF-002"))
    checked, unchecked = bid["STAFF-001"], bid["STAFF-002"]
    async with UnitOfWork() as uow:
        await uow.compliance.create_compliance_entry(
            requirement_id=uuid.UUID(checked), status="not_reviewed"
        )
        await uow.commit()

    listed = client.get(f"/tenders/{bid['tender']}/requirements", headers=headers)
    assert listed.status_code == 200, listed.text
    assert {r["id"]: r["compliance_checked"] for r in listed.json()} == {
        checked: True,
        unchecked: False,
    }
    for requirement_id, expected in ((checked, True), (unchecked, False)):
        single = client.get(f"/requirements/{requirement_id}", headers=headers)
        assert single.status_code == 200, single.text
        assert single.json()["compliance_checked"] is expected
        # A write answers with the same field.
        confirmed = client.patch(
            f"/requirements/{requirement_id}", json={"action": "confirm"}, headers=headers
        )
        assert confirmed.status_code == 200, confirmed.text
        assert confirmed.json()["compliance_checked"] is expected
