"""PR 57b: what a replace, a remove, a kind change and a reprocess may do
while the bid's run is open (D16 and D20).

Each moment of an open run, through the routes, so each refusal's answer
is checked too:

- the document is on the frozen list of the run's running extraction:
  replace, remove, a kind change and a reprocess answer 409
  DOCUMENT_BEING_READ and write nothing; once the run ends, each is allowed;
- the extraction froze its list before the document was added: allowed;
- the run is past extraction (the extraction task completed, the run still
  open, at a review): allowed;
- a pricing check is running, as the operation a person starts or as the
  run's commercial step, and the document is a workbook: replace and remove
  answer 409 PRICING_CHECK_RUNNING; a file that is not a workbook is not
  held;
- D20: a processing job that meets a running extraction (a reprocess asked
  before the extraction froze its list) writes nothing. The ingestion run
  is failed with BEING_READ, the document stays "parsed" with its chunks
  as they were, and the documents read shows no failure.

The last moment (a requirement merge, split or persist in flight waits on the
requirement-set lock) is the lock's, and the lock against the extraction's
own freeze is tests/integration/test_document_change_races.py's.

The open run is written as rows (a run, its task, the task's frozen list),
as test_document_kind_change.py writes it: the rules read those rows and
nothing else. Every value is fake.
"""

import io
import uuid

import pytest
from document_versions import chunks, drafts, install_parser, parse
from fastapi.testclient import TestClient
from file_world import FileWorld, build_file_world, stored_document
from openpyxl import Workbook
from sqlalchemy import select
from tenderos_backend.db.models.document import Document, DocumentIngestionRun
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.ingestion_failures import BEING_READ
from tenderos_backend.domain.services import operation_service

pytestmark = pytest.mark.asyncio

PDF = "application/pdf"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _pdf(tag: str) -> bytes:
    return f"%PDF-1.7\n{tag}\n%%EOF\n".encode()


def _xlsx(tag: str) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Schedule"
    sheet.append(["Item", "Unit Cost", "Quantity", "Line Total", "Currency"])
    sheet.append([f"Supervision {tag}", 10, 2, "=B2*C2", "INR"])
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


async def _document(world: FileWorld, kind: str = "rfp") -> str:
    return await stored_document(world, kind=kind, content=_pdf(uuid.uuid4().hex))


async def _workbook(world: FileWorld) -> str:
    return await stored_document(
        world,
        kind="pricing_workbook",
        content=_xlsx(uuid.uuid4().hex),
        filename="prices.xlsx",
        mime_type=XLSX,
    )


async def _running_task(
    world: FileWorld, task_type: str, input_refs: dict
) -> tuple[uuid.UUID, uuid.UUID]:
    """An open run with one running task: (run id, task id)."""
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=uuid.UUID(world.tender_id), prompt_bundle_version="test", model_config={}
        )
        task = await uow.workflow.create_task(
            workflow_run_id=run.id,
            task_key=f"{task_type}:plan-0",
            task_type=task_type,
            assigned_agent=task_type,
            priority=1,
            input_refs=input_refs,
        )
        assert await uow.workflow.mark_task_running(task.id) is True
        await uow.commit()
        return run.id, task.id


async def _end(run_id: uuid.UUID) -> None:
    async with UnitOfWork() as uow:
        await uow.workflow.update_run_status(run_id, "cancelled")
        await uow.commit()


def _replace(client, world: FileWorld, document_id: str, content: bytes | None = None):
    workbook = content is not None
    return client.post(
        f"/documents/{document_id}/replacement",
        files={
            "file": (
                "prices.xlsx" if workbook else "rfp.pdf",
                io.BytesIO(content if workbook else _pdf(uuid.uuid4().hex)),
                XLSX if workbook else PDF,
            )
        },
        headers=world.headers["admin"],
    )


def _remove(client, world: FileWorld, document_id: str):
    return client.delete(f"/documents/{document_id}", headers=world.headers["admin"])


def _kind(client, world: FileWorld, document_id: str, kind: str):
    return client.patch(
        f"/documents/{document_id}", json={"doc_type": kind}, headers=world.headers["admin"]
    )


def _reprocess(client, world: FileWorld, document_id: str):
    return client.post(f"/documents/{document_id}/reprocess", headers=world.headers["admin"])


def _code(response) -> str:
    return response.json()["error"]["code"]


async def _row(document_id: str) -> Document | None:
    async with get_session() as session:
        return await session.get(Document, uuid.UUID(document_id))


async def test_a_document_on_the_frozen_list_is_held_until_the_run_ends(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    held = await _document(world)
    run_id, _ = await _running_task(world, "requirement_extraction", {"document_ids": [held]})

    for name, response in (
        ("replace", _replace(client, world, held)),
        ("remove", _remove(client, world, held)),
        ("kind", _kind(client, world, held, "annexure")),
        ("reprocess", _reprocess(client, world, held)),
    ):
        assert response.status_code == 409, (name, response.text)
        assert _code(response) == "DOCUMENT_BEING_READ", name
    row = await _row(held)
    assert row is not None and row.superseded_at is None and row.doc_type == "rfp"
    async with UnitOfWork() as uow:
        assert await uow.documents.get_successor(row.id) is None

    await _end(run_id)
    assert _reprocess(client, world, held).status_code == 202
    assert _kind(client, world, held, "annexure").status_code == 200
    assert _replace(client, world, held).status_code == 202


async def test_a_document_the_frozen_list_does_not_name_is_not_held(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    frozen = await _document(world)
    await _running_task(world, "requirement_extraction", {"document_ids": [frozen]})
    # Added after the extraction froze its list: the task never reads it.
    added = await _document(world)
    other = await _document(world)

    assert _reprocess(client, world, added).status_code == 202
    assert _replace(client, world, added).status_code == 202
    assert _remove(client, world, other).status_code == 204
    # The listed one is still held.
    assert _code(_remove(client, world, frozen)) == "DOCUMENT_BEING_READ"


async def test_a_run_past_its_extraction_holds_nothing(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    read = await _document(world)
    other = await _document(world)
    run_id, task_id = await _running_task(
        world, "requirement_extraction", {"document_ids": [read, other]}
    )
    async with UnitOfWork() as uow:
        assert await uow.workflow.mark_task_completed(task_id, {}) is True
        await uow.commit()
        assert (await uow.workflow.get_active_run_for_tender(uuid.UUID(world.tender_id))).id == (
            run_id
        ), "the run is still open"

    assert _reprocess(client, world, read).status_code == 202
    assert _replace(client, world, read).status_code == 202
    assert _remove(client, world, other).status_code == 204


async def test_a_running_pricing_check_holds_a_workbooks_replace_and_remove(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    workbook = await _workbook(world)
    annex = await _document(world, "annexure")

    # The operation a person starts.
    requested = await operation_service.request_operation(
        uuid.UUID(world.org_id),
        uuid.UUID(world.tender_id),
        "commercial_validation",
        uuid.UUID(world.user_ids["admin"]),
    )
    for name, response in (
        ("replace", _replace(client, world, workbook, _xlsx(uuid.uuid4().hex))),
        ("remove", _remove(client, world, workbook)),
    ):
        assert response.status_code == 409, (name, response.text)
        assert _code(response) == "PRICING_CHECK_RUNNING", name
    # A file that is not a workbook is not held by a pricing check.
    assert _remove(client, world, annex).status_code == 204
    async with UnitOfWork() as uow:
        assert await uow.operations.fail_undispatched(requested.operation.id) is True
        await uow.commit()

    # The run's own commercial step.
    run_id, _ = await _running_task(world, "commercial_validation", {})
    for name, response in (
        ("replace", _replace(client, world, workbook, _xlsx(uuid.uuid4().hex))),
        ("remove", _remove(client, world, workbook)),
    ):
        assert response.status_code == 409, (name, response.text)
        assert _code(response) == "PRICING_CHECK_RUNNING", name
    assert (await _row(workbook)).superseded_at is None

    await _end(run_id)
    assert _remove(client, world, workbook).status_code == 204


async def test_a_processing_job_that_meets_a_running_extraction_writes_nothing(
    client: TestClient, register_actor, add_member_with_role, monkeypatch
):
    world = build_file_world(client, register_actor, add_member_with_role)
    current = install_parser(monkeypatch)
    document_id = await _document(world)
    await parse(uuid.UUID(document_id))
    before = await chunks(uuid.UUID(document_id))
    assert set(before) == set("ABCDEF")

    run_id, _ = await _running_task(
        world, "requirement_extraction", {"document_ids": [document_id]}
    )
    # A processing asked before the extraction froze its list, delivered
    # now: its parse would retire F.
    current["drafts"] = drafts("ABCDE")
    await parse(uuid.UUID(document_id))

    async with get_session() as session:
        run = (
            await session.execute(
                select(DocumentIngestionRun).where(
                    DocumentIngestionRun.document_id == uuid.UUID(document_id)
                )
            )
        ).scalar_one()
    assert (run.status, run.error_code) == ("failed", BEING_READ)
    assert (await _row(document_id)).parse_status == "parsed"
    after = await chunks(uuid.UUID(document_id))
    assert {n: (c.id, c.chunk_index, c.retired_at) for n, c in after.items()} == {
        n: (c.id, c.chunk_index, c.retired_at) for n, c in before.items()
    }
    listed = client.get(
        f"/tenders/{world.tender_id}/documents", headers=world.headers["admin"]
    ).json()
    (served,) = [d for d in listed if d["id"] == document_id]
    assert served["parse_status"] == "parsed"
    assert served["failure_code"] is None and served["failure_message"] is None

    # Once the run ends, the same processing applies.
    await _end(run_id)
    await parse(uuid.UUID(document_id))
    assert (await chunks(uuid.UUID(document_id)))["F"].retired_at is not None
