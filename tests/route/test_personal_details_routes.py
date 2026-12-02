"""PR 47 (user, 2026-12-02; decision 0142): every member reads the talent
library, but an employee's email, professional location and resume file are
read only by the roles that manage the library. For everyone else those
come back null with personal_details_hidden true, and a knowledge item whose
source is a resume (the employee's own item, a project read from it) loses
its two source ids the same way. An item from any other document keeps them.

The roles are written out here, not read from rbac.py, so a wrong change
there fails these tests instead of moving them.
"""

import pytest
from fastapi.testclient import TestClient
from read_world import ROLES, ReadWorld, build_read_world
from tenderos_backend.domain.policies.rbac import ACTION_ROLES

READS_PERSONAL_DETAILS = frozenset(
    {"bid_manager", "solution_architect", "talent_reviewer", "admin"}
)


def test_every_talent_library_manager_reads_personal_details():
    # The talent library's write routes (patch profile, verify, replace
    # resume) and the import queue answer with personal details unhidden.
    # That is safe only while every role allowed to call them also reads
    # personal details. If the two sets ever part, those responses have to
    # be redacted too before this is changed.
    assert ACTION_ROLES["manage_organization_knowledge"] <= ACTION_ROLES["view_personal_details"]


def _assert_employee_as_seen_by(body: dict, role: str, world: ReadWorld) -> None:
    # The profile itself is every member's.
    assert body["name"] == "Dana Whitfield", role
    assert body["current_title"] == "Site lead", role
    if role in READS_PERSONAL_DETAILS:
        assert body["email"] == "dana@example.com", role
        assert body["professional_location"] == "Pune", role
        assert body["resume_document_id"] == world.resume_document_id, role
        assert body["personal_details_hidden"] is False, role
    else:
        assert body["email"] is None, role
        assert body["professional_location"] is None, role
        assert body["resume_document_id"] is None, role
        assert body["personal_details_hidden"] is True, role


@pytest.mark.asyncio
async def test_an_employee_is_read_with_personal_details_only_by_the_roles_that_hold_them(
    client: TestClient, register_actor, add_member_with_role
):
    world = await build_read_world(client, register_actor, add_member_with_role)

    for role in ROLES:
        one = client.get(f"/employees/{world.employee_id}", headers=world.headers[role])
        assert one.status_code == 200, (role, one.text)
        _assert_employee_as_seen_by(one.json(), role, world)

        listed = client.get(f"/organizations/{world.org_id}/employees", headers=world.headers[role])
        assert listed.status_code == 200, (role, listed.text)
        [employee] = [e for e in listed.json() if e["knowledge_item_id"] == world.employee_id]
        _assert_employee_as_seen_by(employee, role, world)


@pytest.mark.asyncio
async def test_a_knowledge_item_from_a_resume_hides_its_source_from_the_other_roles(
    client: TestClient, register_actor, add_member_with_role
):
    world = await build_read_world(client, register_actor, add_member_with_role)

    for role in ROLES:
        listed = client.get(f"/organizations/{world.org_id}/knowledge", headers=world.headers[role])
        assert listed.status_code == 200, (role, listed.text)
        by_id = {item["id"]: item for item in listed.json()}

        for item_id in (world.employee_id, world.resume_project_id):
            one = client.get(f"/knowledge/{item_id}", headers=world.headers[role])
            assert one.status_code == 200, (role, one.text)
            for item in (one.json(), by_id[item_id]):
                if role in READS_PERSONAL_DETAILS:
                    assert item["source_document_id"] == world.resume_document_id, (role, item_id)
                    assert item["personal_details_hidden"] is False, (role, item_id)
                else:
                    assert item["source_document_id"] is None, (role, item_id)
                    assert item["source_chunk_id"] is None, (role, item_id)
                    assert item["personal_details_hidden"] is True, (role, item_id)

        # A capability from a company document is not personal: every role
        # sees where it came from.
        capability = client.get(f"/knowledge/{world.capability_id}", headers=world.headers[role])
        assert capability.status_code == 200, (role, capability.text)
        for item in (capability.json(), by_id[world.capability_id]):
            assert item["source_document_id"] is not None, role
            assert item["personal_details_hidden"] is False, role
