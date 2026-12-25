"""PR 61 (B11), build step 1: asking for the bid's submission pack, and the
document writes a build holds.

- POST /tenders/{id}/submission-pack is the bid manager's and the admin's
  only, written out here by hand (never read from rbac.py): 202 with the
  operation, the same operation for a second request while it is active,
  403 ROLE_NOT_PERMITTED for every other role, with nothing written; 404 for
  no such bid.
- The request writes one history row, with its operation; a second request
  answered with the active build writes none.
- While a build is queued or running, a kind change, a replace and a remove
  answer 409 SUBMISSION_PACK_BUILDING and write nothing, for a file of any
  kind (a pricing workbook's own refusal is about workbooks only). A
  reprocess is not held. Once the build ends, each is allowed.

The interleavings of a request with those writes, run on two connections,
are tests/integration/test_submission_pack_races.py's. Every value is fake.
"""

import io
import uuid

import pytest
from fastapi.testclient import TestClient
from file_world import ROLES, FileWorld, build_file_world, stored_document
from sqlalchemy import func, select
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork

pytestmark = pytest.mark.asyncio

PDF = "application/pdf"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
# Written by hand: the roles that may build the pack (pricing and personal
# details both).
BUILDERS = frozenset({"bid_manager", "admin"})
REQUEST_ACTION = "submission_pack_request"


def _pdf(tag: str) -> bytes:
    return f"%PDF-1.7\n{tag}\n%%EOF\n".encode()


def _request(client: TestClient, world: FileWorld, role: str, tender_id: str | None = None):
    return client.post(
        f"/tenders/{tender_id or world.tender_id}/submission-pack", headers=world.headers[role]
    )


async def _pack_operations(tender_id: str) -> list[AsyncOperation]:
    async with get_session() as session:
        result = await session.execute(
            select(AsyncOperation)
            .where(
                AsyncOperation.tender_id == uuid.UUID(tender_id),
                AsyncOperation.kind == "submission_pack",
            )
            .order_by(AsyncOperation.created_at)
        )
        return list(result.scalars().all())


async def _request_rows(tender_id: str) -> list[AuditEvent]:
    async with get_session() as session:
        result = await session.execute(
            select(AuditEvent)
            .where(
                AuditEvent.tender_id == uuid.UUID(tender_id),
                AuditEvent.action == REQUEST_ACTION,
            )
            .order_by(AuditEvent.created_at)
        )
        return list(result.scalars().all())


async def _end(operation_id: str) -> None:
    """The build ends (here as one never dispatched does)."""
    async with UnitOfWork() as uow:
        assert await uow.operations.fail_undispatched(uuid.UUID(operation_id)) is True
        await uow.commit()


async def test_only_the_bid_manager_and_the_admin_may_ask_for_the_pack(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)

    # Every other role first: each is refused before anything is written.
    for role in sorted(set(ROLES) - BUILDERS):
        response = _request(client, world, role)
        assert response.status_code == 403, (role, response.text)
        assert response.json()["error"]["code"] == "ROLE_NOT_PERMITTED", role
    assert await _pack_operations(world.tender_id) == []
    assert await _request_rows(world.tender_id) == []

    first = _request(client, world, "bid_manager")
    assert first.status_code == 202, first.text
    body = first.json()
    assert (body["kind"], body["status"], body["target_id"]) == ("submission_pack", "queued", None)
    assert body["tender_id"] == world.tender_id

    # The admin, while it is queued: the same build, nothing new written.
    second = _request(client, world, "admin")
    assert second.status_code == 202, second.text
    assert second.json()["operation_id"] == body["operation_id"]

    operations = await _pack_operations(world.tender_id)
    assert [str(o.id) for o in operations] == [body["operation_id"]]
    assert operations[0].requested_by == uuid.UUID(world.user_ids["bid_manager"])

    # Following it is the same two roles' (the operation route's read).
    for role in ROLES:
        followed = client.get(f"/operations/{body['operation_id']}", headers=world.headers[role])
        assert followed.status_code == (200 if role in BUILDERS else 403), (role, followed.text)


async def test_the_request_writes_one_history_row_with_its_operation(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)

    first = _request(client, world, "admin").json()
    _request(client, world, "admin")  # a double click: answered, not recorded

    rows = await _request_rows(world.tender_id)
    assert len(rows) == 1
    (row,) = rows
    assert (row.actor_type, row.actor_id) == ("user", world.user_ids["admin"])
    assert (row.target_type, row.target_id) == ("tender", uuid.UUID(world.tender_id))
    assert row.event_metadata == {"operation_id": first["operation_id"]}

    # Every member sees that a pack was asked for (the history is theirs).
    history = client.get(
        f"/tenders/{world.tender_id}/history", headers=world.headers["proposal_writer"]
    )
    assert history.status_code == 200, history.text
    counts = [entry["counts"] for entry in history.json()["entries"]]
    assert sum(c.get("submission_pack_requested", 0) for c in counts) == 1

    # A new request once the build has ended is a new build and a new row.
    await _end(first["operation_id"])
    again = _request(client, world, "admin").json()
    assert again["operation_id"] != first["operation_id"]
    assert len(await _request_rows(world.tender_id)) == 2


async def test_no_such_bid_is_404(client: TestClient, register_actor, add_member_with_role):
    world = build_file_world(client, register_actor, add_member_with_role)
    response = _request(client, world, "admin", tender_id=str(uuid.uuid4()))
    assert response.status_code == 404, response.text


async def _document_rows(tender_id: str) -> dict[str, tuple[str, object]]:
    """Each of the bid's documents: (kind, superseded_at)."""
    async with get_session() as session:
        result = await session.execute(
            select(Document).where(Document.tender_id == uuid.UUID(tender_id))
        )
        return {str(d.id): (d.doc_type, d.superseded_at) for d in result.scalars().all()}


async def _count_documents(tender_id: str) -> int:
    async with get_session() as session:
        return int(
            await session.scalar(
                select(func.count())
                .select_from(Document)
                .where(Document.tender_id == uuid.UUID(tender_id))
            )
            or 0
        )


async def test_a_build_holds_kind_changes_replaces_and_removes_of_any_file(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    annex = await stored_document(world, kind="annexure", content=_pdf(uuid.uuid4().hex))
    rfp = await stored_document(world, kind="rfp", content=_pdf(uuid.uuid4().hex))
    spare = await stored_document(world, kind="annexure", content=_pdf(uuid.uuid4().hex))
    admin = world.headers["admin"]

    build = _request(client, world, "bid_manager").json()
    before = await _document_rows(world.tender_id)
    count_before = await _count_documents(world.tender_id)

    kind = client.patch(f"/documents/{annex}", json={"doc_type": "clarification"}, headers=admin)
    replace = client.post(
        f"/documents/{rfp}/replacement",
        files={"file": ("rfp-v2.pdf", io.BytesIO(_pdf(uuid.uuid4().hex)), PDF)},
        headers=admin,
    )
    remove = client.delete(f"/documents/{spare}", headers=admin)
    for name, response in (("kind", kind), ("replace", replace), ("remove", remove)):
        assert response.status_code == 409, (name, response.text)
        assert response.json()["error"] == {
            "code": "SUBMISSION_PACK_BUILDING",
            "message": "TenderOS is building this bid's submission pack now. "
            "Try again when that has finished.",
        }, name
    # Nothing written: no kind moved, no version added, nothing removed.
    assert await _document_rows(world.tender_id) == before
    assert await _count_documents(world.tender_id) == count_before

    # A reprocess moves no file and no kind: not held.
    reprocess = client.post(f"/documents/{annex}/reprocess", headers=admin)
    assert reprocess.status_code == 202, reprocess.text

    # The build ends: each write goes through.
    await _end(build["operation_id"])
    assert (
        client.patch(
            f"/documents/{annex}", json={"doc_type": "clarification"}, headers=admin
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/documents/{rfp}/replacement",
            files={"file": ("rfp-v2.pdf", io.BytesIO(_pdf(uuid.uuid4().hex)), PDF)},
            headers=admin,
        ).status_code
        == 202
    )
    assert client.delete(f"/documents/{spare}", headers=admin).status_code == 204
