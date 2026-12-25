"""Plan item 128 over HTTP: POST /knowledge/import-items/{id}/project-links/
retry re-queues only failed project links, and each refusal writes nothing;
the import items list carries the links state and its reason; and the routes
answering with one employee list that employee's failed links, and no other
employee's.

No live worker in this process (as test_import_item_retry_routes.py): an
import is written through the service the job uses (knowledge_service.
import_resume, with a profile in place of the model's answer), and its links
are ended through the job's own end write (knowledge_service.
end_project_links). The retry's event is read from the outbox, not run.
"""

import io
import uuid

import docx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update
from tenderos_backend.agents.schemas.knowledge import ExtractedEmployeeProfile
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.knowledge import KnowledgeImportItem, KnowledgeItem
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import import_failures
from tenderos_backend.domain.events.outbox_events import EVENT_RESUME_MERGE_APPROVED
from tenderos_backend.domain.services import knowledge_service

pytestmark = pytest.mark.asyncio

_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_CODE = import_failures.PROVIDER_TIMEOUT


def _docx(text: str) -> bytes:
    document = docx.Document()
    document.add_paragraph(text)
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


def _upload(client: TestClient, headers, org_id: str) -> dict:
    response = client.post(
        f"/organizations/{org_id}/knowledge/import-batches/resumes",
        files=[("files", ("cv.docx", _docx(f"Resume {uuid.uuid4().hex}"), _DOCX))],
        headers=headers,
    )
    assert response.status_code == 202, response.text
    return response.json()


async def _imported(
    client: TestClient, headers, org_id: str, links: str | None = "failed"
) -> KnowledgeImportItem:
    """A resume imported as a new employee, as the job leaves it: approved,
    its links pending under the import's event, then ended `links` (failed
    with _CODE, or linked) through the job's end write; None leaves them
    pending."""
    batch = _upload(client, headers, org_id)
    async with UnitOfWork() as uow:
        (item,) = await uow.knowledge.list_import_items_for_batch(uuid.UUID(batch["id"]))
    imported = await knowledge_service.import_resume(
        uuid.UUID(org_id),
        item.batch_id,
        item.source_ref,
        item.source_document_id,
        ExtractedEmployeeProfile(name=f"Person {uuid.uuid4().hex[:6]}", confidence=0.9),
        [],
        import_event_id=item.import_event_id,
    )
    assert (imported.status, imported.project_links_status) == ("approved", "pending")
    if links is not None:
        assert await knowledge_service.end_project_links(
            item.id, item.import_event_id, links, _CODE if links == "failed" else None
        )
    async with UnitOfWork() as uow:
        reread = await uow.knowledge.get_import_item(item.id)
    assert reread is not None
    return reread


async def _set(item_id: uuid.UUID, **values) -> None:
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(KnowledgeImportItem).where(KnowledgeImportItem.id == item_id).values(**values)
        )
        await uow.commit()


async def _merge_events() -> int:
    async with UnitOfWork() as uow:
        return (
            await uow.session.execute(
                select(func.count())
                .select_from(OutboxEvent)
                .where(OutboxEvent.event_type == EVENT_RESUME_MERGE_APPROVED)
            )
        ).scalar_one()


async def _archive(knowledge_item_id: uuid.UUID) -> None:
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(KnowledgeItem)
            .where(KnowledgeItem.id == knowledge_item_id)
            .values(status="archived")
        )
        await uow.commit()


def _retry(client: TestClient, headers, item_id) -> object:
    return client.post(f"/knowledge/import-items/{item_id}/project-links/retry", headers=headers)


# --- the retry -------------------------------------------------------------------


async def test_a_retry_puts_failed_links_back_to_pending_under_a_new_event(
    client: TestClient, register_actor
):
    headers, user_id, org_id = register_actor()
    item = await _imported(client, headers, org_id)

    response = _retry(client, headers, item.id)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "approved"
    assert (
        body["project_links_status"],
        body["project_links_error_code"],
        body["project_links_message"],
    ) == ("pending", None, None)
    async with UnitOfWork() as uow:
        retried = await uow.knowledge.get_import_item(item.id)
        assert retried is not None
        event = await uow.session.get(OutboxEvent, retried.project_links_event_id)
        audit = (
            (
                await uow.session.execute(
                    select(AuditEvent).where(
                        AuditEvent.action == "knowledge_import_item_project_links_retry",
                        AuditEvent.target_id == item.id,
                    )
                )
            )
            .scalars()
            .all()
        )
    assert retried.project_links_event_id != item.project_links_event_id
    assert event is not None and event.status == "pending"
    assert (event.event_type, event.payload) == (
        EVENT_RESUME_MERGE_APPROVED,
        {"import_item_id": str(item.id)},
    )
    assert len(audit) == 1 and audit[0].actor_id == user_id
    batch = client.get(f"/knowledge/import-batches/{item.batch_id}", headers=headers).json()
    assert (batch["status"], batch["completed_items"], batch["failed_items"]) == (
        "completed",
        1,
        0,
    ), "a links retry is not an import: the batch's counts do not move"


@pytest.mark.parametrize(
    ("case", "expected"),
    [
        ("pending", "PROJECT_LINKS_NOT_FAILED"),
        ("linked", "PROJECT_LINKS_NOT_FAILED"),
        ("no links state", "PROJECT_LINKS_NOT_FAILED"),
        ("not approved", "PROJECT_LINKS_NOT_FAILED"),
        ("archived employee", "EMPLOYEE_ARCHIVED"),
        ("no employee", "IMPORT_ITEM_NO_TARGET"),
        ("document gone", "IMPORT_ITEM_SOURCE_MISSING"),
        ("profile unreadable", "IMPORT_ITEM_PAYLOAD_INVALID"),
        ("not a resume", "IMPORT_ITEM_TYPE_UNSUPPORTED"),
    ],
)
async def test_each_refusal_writes_nothing(client: TestClient, register_actor, case, expected):
    """Design test 9: refused before anything is written: no event, no
    audit row, the links as they were."""
    headers, user_id, org_id = register_actor()
    if case == "not a resume":
        batch = await knowledge_service.create_import_batch(
            uuid.UUID(org_id), "employee_master_csv", None, uuid.UUID(user_id)
        )
        item = await knowledge_service.record_batch_parse_failure(batch.id, "bad header")
        await _set(item.id, status="approved", project_links_status="failed")
    elif case == "pending":
        item = await _imported(client, headers, org_id, links=None)
    elif case == "linked":
        item = await _imported(client, headers, org_id, links="linked")
    else:
        item = await _imported(client, headers, org_id)
        if case == "no links state":
            await _set(item.id, project_links_status=None, project_links_error_code=None)
        elif case == "not approved":
            await _set(item.id, status="failed")
        elif case == "archived employee":
            assert item.target_knowledge_item_id is not None
            await _archive(item.target_knowledge_item_id)
        elif case == "no employee":
            await _set(item.id, target_knowledge_item_id=None)
        elif case == "document gone":
            await _set(item.id, source_document_id=None)
        elif case == "profile unreadable":
            await _set(item.id, extracted_payload={"not": "a profile"})
    async with UnitOfWork() as uow:
        before = await uow.knowledge.get_import_item(item.id)
    assert before is not None
    events = await _merge_events()

    response = _retry(client, headers, item.id)

    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == expected
    assert await _merge_events() == events
    async with UnitOfWork() as uow:
        after = await uow.knowledge.get_import_item(item.id)
        audits = (
            await uow.session.execute(
                select(func.count())
                .select_from(AuditEvent)
                .where(AuditEvent.action == "knowledge_import_item_project_links_retry")
            )
        ).scalar_one()
    assert after is not None
    assert (after.project_links_status, after.project_links_event_id) == (
        before.project_links_status,
        before.project_links_event_id,
    )
    assert audits == 0


async def test_a_second_click_is_refused_and_queues_nothing(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    item = await _imported(client, headers, org_id)
    assert _retry(client, headers, item.id).status_code == 200
    events = await _merge_events()

    second = _retry(client, headers, item.id)

    assert second.status_code == 409, second.text
    assert second.json()["error"]["code"] == "PROJECT_LINKS_NOT_FAILED"
    assert "being linked now" in second.json()["error"]["message"]
    assert await _merge_events() == events


async def test_a_retry_is_refused_outside_the_organization_and_the_role(
    client: TestClient, register_actor, add_member_with_role
):
    headers, _, org_id = register_actor()
    item = await _imported(client, headers, org_id)
    outsider_headers, _, _ = register_actor()
    member_email = f"{uuid.uuid4()}@example.com"
    member_headers, _, _ = register_actor(email=member_email)
    add_member_with_role(headers, org_id, member_email, "commercial_reviewer")

    outsider = _retry(client, outsider_headers, item.id)
    member = _retry(client, member_headers, item.id)

    assert outsider.status_code == 403, outsider.text
    assert outsider.json()["error"]["code"] == "ORG_ACCESS_DENIED"
    assert member.status_code == 403, member.text
    assert member.json()["error"]["code"] == "ROLE_NOT_PERMITTED"
    async with UnitOfWork() as uow:
        unchanged = await uow.knowledge.get_import_item(item.id)
    assert unchanged is not None and unchanged.project_links_status == "failed"


# --- what the screens read -------------------------------------------------------


async def test_the_items_list_carries_the_links_state_and_the_reason(
    client: TestClient, register_actor
):
    """Design test 17: a failed row's message is its code's fixed sentence,
    never anything else; a pending or linked row has none."""
    headers, _, org_id = register_actor()
    failed = await _imported(client, headers, org_id)
    pending = await _imported(client, headers, org_id, links=None)
    linked = await _imported(client, headers, org_id, links="linked")

    rows = {}
    for item in (failed, pending, linked):
        listed = client.get(f"/knowledge/import-batches/{item.batch_id}/items", headers=headers)
        assert listed.status_code == 200, listed.text
        (row,) = listed.json()
        rows[item.id] = row

    assert (
        rows[failed.id]["project_links_status"],
        rows[failed.id]["project_links_error_code"],
        rows[failed.id]["project_links_message"],
    ) == ("failed", _CODE, import_failures.PROJECT_LINK_REASONS[_CODE])
    assert (
        rows[pending.id]["project_links_status"],
        rows[pending.id]["project_links_message"],
    ) == (
        "pending",
        None,
    )
    assert (rows[linked.id]["project_links_status"], rows[linked.id]["project_links_message"]) == (
        "linked",
        None,
    )
    assert all(row["status"] == "approved" for row in rows.values())


async def test_the_employee_read_lists_only_this_employees_failed_links(
    client: TestClient, register_actor
):
    """Design test 18: employee A has a failed resume and a linked one
    (merged into A); employee B has a failed one. A's read lists A's failed
    resume alone. The edit route answers with the same list (the page
    replaces what it shows with that answer); the bid-eligible list carries
    none (null)."""
    headers, _, org_id = register_actor()
    a_failed = await _imported(client, headers, org_id)
    b_failed = await _imported(client, headers, org_id)
    a_linked = await _imported(client, headers, org_id, links="linked")
    assert a_failed.target_knowledge_item_id is not None
    employee_a = a_failed.target_knowledge_item_id
    await _set(a_linked.id, target_knowledge_item_id=employee_a)

    read = client.get(f"/employees/{employee_a}", headers=headers)
    other = client.get(f"/employees/{b_failed.target_knowledge_item_id}", headers=headers)
    edited = client.patch(
        f"/employees/{employee_a}/profile", json={"current_title": "Engineer"}, headers=headers
    )
    verified = client.post(
        f"/employees/{employee_a}/verify", json={"eligible_for_bid": True}, headers=headers
    )
    eligible = client.get(f"/organizations/{org_id}/employees", headers=headers)

    assert read.status_code == 200, read.text
    assert read.json()["project_link_failures"] == [
        {
            "import_item_id": str(a_failed.id),
            "source_ref": a_failed.source_ref,
            "error_code": _CODE,
            "reason": import_failures.PROJECT_LINK_REASONS[_CODE],
            "retryable": True,
        }
    ]
    assert [f["import_item_id"] for f in other.json()["project_link_failures"]] == [
        str(b_failed.id)
    ]
    assert edited.status_code == 200, edited.text
    assert edited.json()["project_link_failures"] == read.json()["project_link_failures"]
    assert verified.status_code == 200, verified.text
    assert verified.json()["project_link_failures"] == read.json()["project_link_failures"]
    assert eligible.status_code == 200, eligible.text
    assert [e["knowledge_item_id"] for e in eligible.json()] == [str(employee_a)]
    assert eligible.json()[0]["project_link_failures"] is None


async def test_an_archived_employees_failed_links_are_listed_but_not_retryable(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    item = await _imported(client, headers, org_id)
    assert item.target_knowledge_item_id is not None
    await _archive(item.target_knowledge_item_id)

    read = client.get(f"/employees/{item.target_knowledge_item_id}", headers=headers)

    assert read.status_code == 200, read.text
    (failure,) = read.json()["project_link_failures"]
    assert (failure["import_item_id"], failure["retryable"]) == (str(item.id), False)
