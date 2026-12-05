"""PR 54 (decision 0150): each read this PR added to costs the same number of
SQL statements for 3 rows as for 30.

- The bid's documents list: the documents, their extraction coverage (one
  grouped statement), the running extraction's list, the failed runs'
  codes, and the uploaders' names. Every document here has its own
  uploader and half of them a failed run, so a statement per document, per
  uploader or per failed run would grow with the count.
- One document: the same statements for one row.
- A pricing sheet's rows: the sheet, then the page's rows and their cells
  in one statement.
- Opening a file: the checks and one audit row, whatever the file's size.

Counted on the app's engine with before_cursor_execute, as
test_citation_query_counts.py counts.
"""

import io
import uuid

import pytest
from fastapi.testclient import TestClient
from file_world import XLSX, build_file_world, stored_document
from openpyxl import Workbook
from sqlalchemy import event
from tenderos_backend.db import session as db_session
from tenderos_backend.db.models.user import User
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import commercial_service, document_service

pytestmark = pytest.mark.asyncio


def _counted_get(client: TestClient, path: str, headers: dict, **params):
    """(the response, statements sent) for one GET."""
    statements: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    # The route tests' conftest swaps the app's engine for a NullPool one at
    # run time, so it is read here, not imported.
    app_engine = db_session.engine.sync_engine
    event.listen(app_engine, "before_cursor_execute", _record)
    try:
        response = client.get(path, headers=headers, params=params)
    finally:
        event.remove(app_engine, "before_cursor_execute", _record)
    assert response.status_code == 200, response.text
    return response, len(statements)


async def _documents(tender_id: str, count: int) -> list[str]:
    """`count` parsed documents on the bid, each with its own uploader and
    two chunks; every second one failed, with a failed run."""
    ids: list[str] = []
    async with UnitOfWork() as uow:
        for i in range(count):
            user = User(
                email=f"{uuid.uuid4().hex}@example.test",
                password_hash="x",
                display_name=f"Uploader {i}",
            )
            uow.session.add(user)
            await uow.session.flush()
            document = await uow.documents.create(
                tender_id=uuid.UUID(tender_id),
                side="client",
                doc_type="rfp",
                filename=f"rfp-{i}.pdf",
                storage_key=f"test/{uuid.uuid4().hex}",
                sha256=uuid.uuid4().hex,
                mime_type="application/pdf",
                file_size_bytes=10,
                uploaded_by=user.id,
            )
            for index in range(2):
                await uow.documents.create_chunk(
                    document_id=document.id,
                    chunk_index=index,
                    chunk_text=f"Clause {i}.{index}.",
                    normalized_text=f"clause {i}.{index}.",
                    content_hash=uuid.uuid4().hex,
                )
            if i % 2:
                run = await uow.documents.create_ingestion_run(document.id, "v-test")
                await uow.documents.mark_ingestion_run_status(
                    run.id, "failed", error_code="FILE_UNREADABLE"
                )
                await uow.documents.update_parse_status(document.id, "failed")
            else:
                await uow.documents.update_parse_status(document.id, "parsed")
            ids.append(str(document.id))
        await uow.commit()
    return ids


async def test_the_documents_list_costs_the_same_for_3_as_for_30(
    client: TestClient, register_actor, add_member_with_role
):
    counts = {}
    single = {}
    for rows in (3, 30):
        world = build_file_world(client, register_actor, add_member_with_role)
        ids = await _documents(world.tender_id, rows)
        response, statements = _counted_get(
            client, f"/tenders/{world.tender_id}/documents", world.headers["proposal_writer"]
        )
        # In the order they were made here (they share one creation time,
        # so the list's own order among them is not fixed).
        by_id = {document["id"]: document for document in response.json()}
        assert set(by_id) == set(ids)
        body = [by_id[document_id] for document_id in ids]
        # Every fact is there for every row, so each statement ran and found
        # each document's own.
        assert [document["uploaded_by_name"] for document in body] == [
            f"Uploader {i}" for i in range(rows)
        ]
        assert len({document["uploaded_by"] for document in body}) == rows
        assert [document["failure_code"] for document in body] == [
            "FILE_UNREADABLE" if i % 2 else None for i in range(rows)
        ]
        assert [document["extraction_state"] for document in body] == [
            "not_parsed" if i % 2 else "not_read" for i in range(rows)
        ]
        assert all(document["parts_total"] == 2 for document in body)
        counts[rows] = statements

        _, single[rows] = _counted_get(
            client, f"/documents/{ids[-1]}", world.headers["proposal_writer"]
        )
    assert counts[30] == counts[3], counts
    assert single[30] == single[3], single


def _workbook(lines: int) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Schedule"
    sheet.append(["Item", "Unit Cost", "Quantity", "Line Total", "Currency"])
    for n in range(1, lines + 1):
        sheet.append([f"Item {n}", n, 2, 2 * n, "INR"])
    buf = io.BytesIO()
    workbook.save(buf)
    return buf.getvalue()


async def test_a_sheets_rows_cost_the_same_for_3_as_for_30(
    client: TestClient, register_actor, add_member_with_role
):
    counts = {}
    for rows in (3, 30):
        world = build_file_world(client, register_actor, add_member_with_role)
        document, _ = await document_service.create_document(
            tender_id=uuid.UUID(world.tender_id),
            organization_id=uuid.UUID(world.org_id),
            actor_user_id=uuid.UUID(world.user_ids["admin"]),
            filename="pricing_schedule.xlsx",
            content=_workbook(rows),
            mime_type=XLSX,
        )
        (sheet,) = await commercial_service.ingest_pricing_workbook(
            document.id, uuid.UUID(world.tender_id)
        )
        response, statements = _counted_get(
            client,
            f"/pricing-documents/{sheet.id}/line-items",
            world.headers["commercial_reviewer"],
        )
        body = response.json()
        assert (body["state"], body["rows_checked"], len(body["rows"])) == ("ready", rows, rows)
        assert all(
            row["unit_cost"] and row["quantity"] and row["line_total"] for row in body["rows"]
        )
        counts[rows] = statements
    assert counts[30] == counts[3], counts


async def test_opening_a_file_costs_the_same_whatever_its_size(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    counts = {}
    for size in (10, 300_000):
        document_id = await stored_document(
            world, kind="pricing_workbook", content=b"%PDF-1.7\n" + b"x" * size
        )
        response, counts[size] = _counted_get(
            client, f"/documents/{document_id}/file", world.headers["commercial_reviewer"]
        )
        assert len(response.content) == size + 9
    assert counts[300_000] == counts[10], counts
