"""PR 54 (decision 0150): the organization's record of who opened, and who
was refused, a need-to-know file.

- One opening is one row, one refusal is one row: who, which document, on
  which bid, its kind and who can open it. Nothing of the file: no name, no
  content.
- A file every member opens leaves no row.
- A request that sends nothing records no opening: no file behind the row,
  no document, no token.
- The row is written before any byte is sent: when it cannot be written,
  the caller gets an error and none of the file, and the object is closed.
- A refusal's row survives the 403 that follows it.
- One request is one opening, whatever Range header it carries.
- A bid's history never shows these rows.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from file_world import FileWorld, build_file_world, file_audit_rows, stored_document
from tenderos_api.main import app
from tenderos_backend.db.repositories.audit import AuditRepository
from tenderos_backend.db.storage import StoredObject
from tenderos_backend.domain import history

pytestmark = pytest.mark.asyncio

CONTENT = b"%PDF-1.7\nZXWORKBOOKBYTES\n%%EOF\n"
NAME = "zx-secret-rates-2026.xlsx"


@pytest.fixture
def world(client: TestClient, register_actor, add_member_with_role) -> FileWorld:
    return build_file_world(client, register_actor, add_member_with_role)


def _row(row) -> dict:
    return {
        "organization_id": str(row.organization_id),
        "tender_id": str(row.tender_id) if row.tender_id else None,
        "actor_type": row.actor_type,
        "actor_id": row.actor_id,
        "action": row.action,
        "target_type": row.target_type,
        "target_id": str(row.target_id),
        "metadata": row.event_metadata,
        "before": row.before,
        "after": row.after,
    }


async def test_an_opening_and_a_refusal_are_each_one_row_about_the_person_not_the_file(
    client: TestClient, world: FileWorld
):
    workbook = await stored_document(world, kind="pricing_workbook", content=CONTENT, filename=NAME)
    resume = await stored_document(world, kind="resume", content=CONTENT, filename=NAME)

    def get(document_id: str, role: str) -> int:
        return client.get(f"/documents/{document_id}/file", headers=world.headers[role]).status_code

    assert get(workbook, "commercial_reviewer") == 200
    assert get(workbook, "proposal_writer") == 403
    assert get(resume, "talent_reviewer") == 200
    assert get(resume, "commercial_reviewer") == 403

    def expected(document_id, tender_id, role, action, kind, word):
        return {
            "organization_id": world.org_id,
            "tender_id": tender_id,
            "actor_type": "user",
            "actor_id": world.user_ids[role],
            "action": action,
            "target_type": "document",
            "target_id": document_id,
            "metadata": {"kind": kind, "restricted_to": word},
            "before": None,
            "after": None,
        }

    rows = await file_audit_rows()
    assert [_row(row) for row in rows] == [
        expected(
            workbook,
            world.tender_id,
            "commercial_reviewer",
            "document_file_open",
            "pricing_workbook",
            "pricing",
        ),
        expected(
            workbook,
            world.tender_id,
            "proposal_writer",
            "document_file_refuse",
            "pricing_workbook",
            "pricing",
        ),
        # A library document has no bid.
        expected(
            resume, None, "talent_reviewer", "document_file_open", "resume", "personal_details"
        ),
        expected(
            resume,
            None,
            "commercial_reviewer",
            "document_file_refuse",
            "resume",
            "personal_details",
        ),
    ]
    # Nothing of the file in any row.
    for row in rows:
        text = str(_row(row))
        assert NAME not in text and "ZXWORKBOOKBYTES" not in text


async def test_a_file_every_member_opens_leaves_no_row(client: TestClient, world: FileWorld):
    for kind in ("rfp", "annexure", "capability_statement"):
        document_id = await stored_document(world, kind=kind, content=CONTENT)
        for role in ("admin", "proposal_writer"):
            response = client.get(f"/documents/{document_id}/file", headers=world.headers[role])
            assert response.status_code == 200
    assert await file_audit_rows() == []


async def test_a_request_that_sends_nothing_records_no_opening(
    client: TestClient, world: FileWorld
):
    # The row exists and its object does not.
    missing = await stored_document(
        world, kind="pricing_workbook", content=CONTENT, in_storage=False
    )
    assert (
        client.get(f"/documents/{missing}/file", headers=world.headers["admin"]).status_code == 404
    )
    # No such document, and no token.
    assert (
        client.get(f"/documents/{uuid.uuid4()}/file", headers=world.headers["admin"]).status_code
        == 404
    )
    workbook = await stored_document(world, kind="pricing_workbook", content=CONTENT)
    assert client.get(f"/documents/{workbook}/file").status_code == 401

    assert await file_audit_rows() == []


async def test_no_byte_is_sent_when_the_opening_cannot_be_recorded(world: FileWorld, monkeypatch):
    workbook = await stored_document(world, kind="pricing_workbook", content=CONTENT)
    real_create = AuditRepository.create
    closed: list[int] = []
    real_close = StoredObject.close

    async def create_fails_for_an_opening(self, *args, **kwargs):
        if kwargs.get("action") == "document_file_open":
            raise RuntimeError("the audit row could not be written")
        return await real_create(self, *args, **kwargs)

    async def close(self):
        closed.append(1)
        await real_close(self)

    monkeypatch.setattr(AuditRepository, "create", create_fails_for_an_opening)
    monkeypatch.setattr(StoredObject, "close", close)

    quiet = TestClient(app, headers={"X-TenderOS-Client": "web"}, raise_server_exceptions=False)
    response = quiet.get(f"/documents/{workbook}/file", headers=world.headers["admin"])

    assert response.status_code == 500
    assert b"ZXWORKBOOKBYTES" not in response.content
    assert "content-disposition" not in response.headers
    assert closed == [1], "the stored object is closed when nothing is sent"
    assert await file_audit_rows() == []


async def test_one_request_is_one_opening_whatever_its_range(client: TestClient, world: FileWorld):
    workbook = await stored_document(world, kind="pricing_workbook", content=CONTENT)
    for extra in ({}, {"Range": "bytes=0-3"}, {"Range": "bytes=4-"}):
        response = client.get(
            f"/documents/{workbook}/file", headers={**world.headers["admin"], **extra}
        )
        assert response.status_code == 200 and response.content == CONTENT
    rows = await file_audit_rows(workbook)
    assert [row.action for row in rows] == ["document_file_open"] * 3


async def test_a_bids_history_never_shows_an_opening_or_a_refusal(
    client: TestClient, world: FileWorld
):
    assert {"document_file_open", "document_file_refuse"} <= set(history.NOT_SHOWN)

    workbook = await stored_document(world, kind="pricing_workbook", content=CONTENT)
    client.get(f"/documents/{workbook}/file", headers=world.headers["admin"])
    client.get(f"/documents/{workbook}/file", headers=world.headers["proposal_writer"])
    assert len(await file_audit_rows(workbook)) == 2

    for role in ("admin", "proposal_writer"):
        response = client.get(f"/tenders/{world.tender_id}/history", headers=world.headers[role])
        assert response.status_code == 200, response.text
        assert "document_file" not in response.text
        for entry in response.json()["entries"]:
            assert not {"document_file_open", "document_file_refuse"} & set(entry["counts"])
