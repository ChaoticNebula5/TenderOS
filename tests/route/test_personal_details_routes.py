"""PR 47 (user, 2026-12-02; decision 0142): every member reads the talent
library, but an employee's email, professional location and resume file are
read only by the roles that manage the library. For everyone else those
come back null with personal_details_hidden true, and a knowledge item whose
source is a resume (the employee's own item, a project read from it) loses
its two source ids the same way. An item from any other document keeps them.

The roles are written out here, not read from rbac.py, so a wrong change
there fails these tests instead of moving them.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from read_world import ROLES, ReadWorld, build_read_world
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.policies.rbac import ACTION_ROLES

READS_PERSONAL_DETAILS = frozenset(
    {"bid_manager", "solution_architect", "talent_reviewer", "admin"}
)


@pytest.mark.parametrize("action", ["manage_people_records", "manage_company_papers"])
def test_every_talent_library_manager_reads_personal_details(action: str):
    # The talent library's write routes (patch profile, verify, replace
    # resume, change an item) and the import queue answer with personal
    # details unhidden. That is safe only while every role allowed to call
    # them also reads personal details. If the sets ever part, those
    # responses have to be redacted too before this is changed.
    #
    # Not manage_money_papers, whose commercial reviewer reads none: the one
    # answer it opens is the choice of a company document for a bid, and that
    # says nothing of a person's record.
    assert ACTION_ROLES[action] <= ACTION_ROLES["view_personal_details"]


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


@pytest.mark.asyncio
async def test_a_knowledge_item_from_the_employee_master_hides_its_source_too(
    client: TestClient, register_actor, add_member_with_role
):
    """PR 53 (decision 0149): the employee master is a sheet of contact
    details, and only the personal-details roles may open it
    (redaction.DOCUMENT_RULES). An employee imported from it points at it as
    its source, so those ids are hidden like a resume's: the rule is the
    table's, not the literal "resume" it was before."""
    world = await build_read_world(client, register_actor, add_member_with_role)
    org = uuid.UUID(world.org_id)
    async with UnitOfWork() as uow:
        master = await uow.documents.create(
            organization_id=org,
            tender_id=None,
            side="company",
            doc_type="employee_master",
            filename="employee-master.xlsx",
            mime_type="application/octet-stream",
            file_size_bytes=1,
            storage_key=f"test/{uuid.uuid4().hex}/employee-master.xlsx",
            sha256=uuid.uuid4().hex,
        )
        item, _employee = await uow.knowledge.create_employee(
            organization_id=org,
            name="Imran Sheikh",
            content_fingerprint=uuid.uuid4().hex,
            title="Imran Sheikh",
            source_document_id=master.id,
        )
        await uow.commit()

    for role in ROLES:
        listed = client.get(f"/organizations/{world.org_id}/knowledge", headers=world.headers[role])
        assert listed.status_code == 200, (role, listed.text)
        [from_list] = [i for i in listed.json() if i["id"] == str(item.id)]
        one = client.get(f"/knowledge/{item.id}", headers=world.headers[role])
        assert one.status_code == 200, (role, one.text)
        for served in (one.json(), from_list):
            if role in READS_PERSONAL_DETAILS:
                assert served["source_document_id"] == str(master.id), role
                assert served["personal_details_hidden"] is False, role
            else:
                assert served["source_document_id"] is None, role
                assert served["source_chunk_id"] is None, role
                assert served["personal_details_hidden"] is True, role
