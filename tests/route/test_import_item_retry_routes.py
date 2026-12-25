"""Plan item 122 over HTTP: the resume upload answers with its pending
items, a refused file leaves nothing, and POST /knowledge/import-items/
{id}/retry re-queues only a failed resume.

No live worker in this process (as tests/route/test_knowledge_routes.py):
an item's failure is written through the service the job uses
(knowledge_service.fail_import_item), and the retry's event is read from
the outbox, not run.
"""

import io
import uuid

import docx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.knowledge import KnowledgeImportItem
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import import_failures
from tenderos_backend.domain.events.outbox_events import EVENT_KNOWLEDGE_DOCUMENT_UPLOADED
from tenderos_backend.domain.services import knowledge_service

pytestmark = pytest.mark.asyncio

_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def _docx(text: str) -> bytes:
    document = docx.Document()
    document.add_paragraph(text)
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


def _files(*contents: bytes) -> list:
    return [("files", (f"cv{i}.docx", content, _DOCX)) for i, content in enumerate(contents)]


async def _upload_events() -> int:
    async with UnitOfWork() as uow:
        return (
            await uow.session.execute(
                select(func.count())
                .select_from(OutboxEvent)
                .where(OutboxEvent.event_type == EVENT_KNOWLEDGE_DOCUMENT_UPLOADED)
            )
        ).scalar_one()


async def _items(batch_id: str) -> list[KnowledgeImportItem]:
    async with UnitOfWork() as uow:
        return await uow.knowledge.list_import_items_for_batch(uuid.UUID(batch_id))


def _upload(client: TestClient, headers, org_id: str, count: int = 1) -> dict:
    response = client.post(
        f"/organizations/{org_id}/knowledge/import-batches/resumes",
        files=_files(*[_docx(f"Resume {uuid.uuid4().hex}") for _ in range(count)]),
        headers=headers,
    )
    assert response.status_code == 202, response.text
    return response.json()


async def _failed_item(client: TestClient, headers, org_id: str) -> KnowledgeImportItem:
    """A resume whose import failed, as the job leaves it."""
    batch = _upload(client, headers, org_id)
    (item,) = await _items(batch["id"])
    assert await knowledge_service.fail_import_item(
        item.id, item.import_event_id, import_failures.PROVIDER_TIMEOUT
    )
    return item


# --- the upload ----------------------------------------------------------------


async def test_the_resume_upload_answers_with_one_pending_item_per_resume(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()

    body = _upload(client, headers, org_id, count=3)

    assert (body["status"], body["total_items"], body["completed_items"]) == ("processing", 3, 0)
    listed = client.get(f"/knowledge/import-batches/{body['id']}/items", headers=headers)
    assert listed.status_code == 200, listed.text
    assert [i["status"] for i in listed.json()] == ["pending"] * 3
    followed = client.get(f"/knowledge/import-batches/{body['id']}", headers=headers)
    assert followed.json()["total_items"] == 3


async def test_a_refused_file_leaves_no_batch_item_or_event(client: TestClient, register_actor):
    """Q7 a: the third file is empty, so the request stops before the one
    transaction that writes the batch, its items and their events. The two
    documents already stored stay unreferenced."""
    headers, _, org_id = register_actor()
    events_before = await _upload_events()

    response = client.post(
        f"/organizations/{org_id}/knowledge/import-batches/resumes",
        files=_files(_docx(f"A {uuid.uuid4().hex}"), _docx(f"B {uuid.uuid4().hex}"), b""),
        headers=headers,
    )

    assert response.status_code == 400, response.text
    batches = client.get(f"/organizations/{org_id}/knowledge/import-batches", headers=headers)
    assert batches.json() == []
    assert await _upload_events() == events_before


async def test_two_copies_of_one_file_under_two_names_are_one_item(
    client: TestClient, register_actor
):
    """The two files share one document (create_document deduplicates by
    content), whose row keeps the first name. The import job builds the
    item's source_ref from that row's name, so the upload must too: one
    item, the one the job will find. (Two items would leave the second
    pending for good, under a name no job builds.)"""
    headers, _, org_id = register_actor()
    content = _docx(f"Resume {uuid.uuid4().hex}")

    response = client.post(
        f"/organizations/{org_id}/knowledge/import-batches/resumes",
        files=[("files", ("a.docx", content, _DOCX)), ("files", ("b.docx", content, _DOCX))],
        headers=headers,
    )

    assert response.status_code == 202, response.text
    assert response.json()["total_items"] == 1
    (item,) = await _items(response.json()["id"])
    assert item.source_ref == f"{item.source_document_id}/a.docx"


# --- the retry -------------------------------------------------------------------


async def test_a_retry_puts_a_failed_resume_back_to_pending_under_a_new_event(
    client: TestClient, register_actor
):
    headers, user_id, org_id = register_actor()
    item = await _failed_item(client, headers, org_id)

    response = client.post(f"/knowledge/import-items/{item.id}/retry", headers=headers)

    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["status"], body["error_code"], body["error_message"]) == ("pending", None, None)
    async with UnitOfWork() as uow:
        retried = await uow.knowledge.get_import_item(item.id)
        assert retried is not None
        event = await uow.session.get(OutboxEvent, retried.import_event_id)
        audit = (
            (
                await uow.session.execute(
                    select(AuditEvent).where(
                        AuditEvent.action == "knowledge_import_item_retry",
                        AuditEvent.target_id == item.id,
                    )
                )
            )
            .scalars()
            .all()
        )
    assert retried.import_event_id != item.import_event_id
    assert event is not None and event.status == "pending"
    assert event.payload == {
        "document_id": str(item.source_document_id),
        "batch_id": str(item.batch_id),
    }
    assert len(audit) == 1 and audit[0].actor_id == user_id
    batch = client.get(f"/knowledge/import-batches/{item.batch_id}", headers=headers).json()
    assert (batch["status"], batch["failed_items"]) == ("processing", 0)


async def test_a_second_retry_is_refused_and_queues_nothing(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    item = await _failed_item(client, headers, org_id)
    first = client.post(f"/knowledge/import-items/{item.id}/retry", headers=headers)
    assert first.status_code == 200, first.text
    events = await _upload_events()

    second = client.post(f"/knowledge/import-items/{item.id}/retry", headers=headers)

    assert second.status_code == 409, second.text
    assert second.json()["error"]["code"] == "IMPORT_ITEM_NOT_FAILED"
    assert await _upload_events() == events


@pytest.mark.parametrize("case", ["approved", "spreadsheet", "document gone"])
async def test_a_retry_that_cannot_help_is_refused_and_queues_nothing(
    client: TestClient, register_actor, case
):
    headers, user_id, org_id = register_actor()
    if case == "spreadsheet":
        batch = await knowledge_service.create_import_batch(
            uuid.UUID(org_id), "employee_master_csv", None, uuid.UUID(user_id)
        )
        item = await knowledge_service.record_batch_parse_failure(batch.id, "bad header")
        expected = "IMPORT_ITEM_TYPE_UNSUPPORTED"
    else:
        item = await _failed_item(client, headers, org_id)
        values = {"status": "approved"} if case == "approved" else {"source_document_id": None}
        async with UnitOfWork() as uow:
            await uow.session.execute(
                update(KnowledgeImportItem)
                .where(KnowledgeImportItem.id == item.id)
                .values(**values)
            )
            await uow.commit()
        expected = "IMPORT_ITEM_NOT_FAILED" if case == "approved" else "IMPORT_ITEM_SOURCE_MISSING"
    events = await _upload_events()

    response = client.post(f"/knowledge/import-items/{item.id}/retry", headers=headers)

    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == expected
    assert await _upload_events() == events


async def test_a_retry_is_refused_outside_the_organization_and_the_role(
    client: TestClient, register_actor, add_member_with_role
):
    headers, _, org_id = register_actor()
    item = await _failed_item(client, headers, org_id)
    outsider_headers, _, _ = register_actor()
    member_email = f"{uuid.uuid4()}@example.com"
    member_headers, _, _ = register_actor(email=member_email)
    add_member_with_role(headers, org_id, member_email, "commercial_reviewer")

    outsider = client.post(f"/knowledge/import-items/{item.id}/retry", headers=outsider_headers)
    member = client.post(f"/knowledge/import-items/{item.id}/retry", headers=member_headers)

    assert outsider.status_code == 403, outsider.text
    assert outsider.json()["error"]["code"] == "ORG_ACCESS_DENIED"
    assert member.status_code == 403, member.text
    assert member.json()["error"]["code"] == "ROLE_NOT_PERMITTED"
    async with UnitOfWork() as uow:
        unchanged = await uow.knowledge.get_import_item(item.id)
    assert unchanged is not None and unchanged.status == "failed"
