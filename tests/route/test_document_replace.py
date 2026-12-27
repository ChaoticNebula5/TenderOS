"""PR 57b: POST /documents/{id}/replacement, through the route.

What a replace answers, in its order, and what it writes:

- a new version: version + 1, the old one's id as its predecessor, uploaded
  by the caller, the old kind carried with who chose it (or the kind field,
  set by the caller), no unit; the old version superseded, still read by
  its id, left out of the list unless asked;
- retries converge without a key: the same bytes as the document's own,
  and a replacement already made, answer 200 and write nothing;
- a superseded document is refused (DOCUMENT_SUPERSEDED, naming the current
  version), and so are bytes that are another current document of the bid
  (DOCUMENT_DUPLICATE, naming it);
- the old file's bytes can come back as a later version (D9);
- the kind rules: a kind the file cannot be given (422), the kind carried
  onto a file it does not fit (422), and leaving a kind the caller may not
  open (403). A kind asked for that the caller may not open is taken: they
  close the file to themselves (test_older_versions_close_routes.py);
- a superseded version's kind, unit and processing are refused too.

The open-run refusals (DOCUMENT_BEING_READ, PRICING_CHECK_RUNNING) are
tests/integration/test_open_run_document_rules.py's. Every value is fake.
"""

import io
import uuid

import pytest
from fastapi.testclient import TestClient
from file_world import FileWorld, build_file_world, stored_document
from openpyxl import Workbook
from sqlalchemy import func, select
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.session import get_session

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


def _upload(client, world: FileWorld, role: str, name: str, content: bytes, **form):
    return client.post(
        f"/tenders/{world.tender_id}/documents",
        files={"file": (name, io.BytesIO(content), XLSX if name.endswith(".xlsx") else PDF)},
        data=form,
        headers=world.headers[role],
    )


def _replace(client, world: FileWorld, role: str, document_id: str, name: str, content, **form):
    return client.post(
        f"/documents/{document_id}/replacement",
        files={"file": (name, io.BytesIO(content), XLSX if name.endswith(".xlsx") else PDF)},
        data=form,
        headers=world.headers[role],
    )


def _listed(client, world: FileWorld, **query) -> list[dict]:
    response = client.get(
        f"/tenders/{world.tender_id}/documents", params=query, headers=world.headers["admin"]
    )
    assert response.status_code == 200, response.text
    return response.json()


async def _counts() -> tuple[int, int, int]:
    """Documents, outbox events and audit rows: what a refusal must not add."""
    async with get_session() as session:
        documents = await session.scalar(select(func.count()).select_from(Document))
        events = await session.scalar(select(func.count()).select_from(OutboxEvent))
        rows = await session.scalar(select(func.count()).select_from(AuditEvent))
    return documents, events, rows


def _error(response) -> dict:
    return response.json()["error"]


async def test_a_replace_makes_a_new_version_and_supersedes_the_old_one(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    first = _upload(client, world, "proposal_writer", "rfp.pdf", _pdf("v1"), kind="rfp")
    assert first.status_code == 202, first.text
    old = first.json()

    replaced = _replace(client, world, "bid_manager", old["id"], "rfp-corrected.pdf", _pdf("v2"))

    assert replaced.status_code == 202, replaced.text
    new = replaced.json()
    assert new["id"] != old["id"]
    assert (new["version"], new["supersedes_document_id"]) == (2, old["id"])
    assert (new["is_current"], new["superseded_at"], new["superseded_by_document_id"]) == (
        True,
        None,
        None,
    )
    assert new["filename"] == "rfp-corrected.pdf"
    assert new["uploaded_by"] == world.user_ids["bid_manager"]
    # The kind is carried with who chose it, not set by the replacer.
    assert new["doc_type"] == "rfp"
    assert (new["kind_set_by"], new["kind_set_at"]) == (
        world.user_ids["proposal_writer"],
        old["kind_set_at"],
    )
    assert new["parse_status"] == "uploaded"

    # The old version is read by its id, superseded and pointing at the new.
    read_old = client.get(f"/documents/{old['id']}", headers=world.headers["admin"])
    assert read_old.status_code == 200
    assert read_old.json()["is_current"] is False
    assert read_old.json()["superseded_at"] is not None
    assert read_old.json()["superseded_by_document_id"] == new["id"]

    # The list holds the current version only, unless asked for every one.
    assert [d["id"] for d in _listed(client, world)] == [new["id"]]
    every = _listed(client, world, include_superseded="true")
    assert [d["id"] for d in every] == [old["id"], new["id"]]
    assert [d["superseded_by_document_id"] for d in every] == [new["id"], None]

    # The new version is parsed like any upload: one outbox event for it.
    async with get_session() as session:
        events = (
            await session.execute(
                select(OutboxEvent.aggregate_id).where(
                    OutboxEvent.aggregate_id == uuid.UUID(new["id"])
                )
            )
        ).all()
        row = (
            await session.execute(select(AuditEvent).where(AuditEvent.action == "document_replace"))
        ).scalar_one()
    assert len(events) == 1
    assert (str(row.target_id), str(row.actor_id)) == (new["id"], world.user_ids["bid_manager"])
    assert row.before is None and row.after is None
    assert set(row.event_metadata) == {
        "requirements_marked",
        "links_set_invalid",
        "submission_items_to_review",
        "older_versions_closed",
    }

    history = client.get(f"/tenders/{world.tender_id}/history", headers=world.headers["admin"])
    keys = {key for entry in history.json()["entries"] for key in entry["counts"]}
    assert "document_replaced" in keys


async def test_retries_converge_and_a_superseded_document_is_refused(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    old = _upload(client, world, "admin", "rfp.pdf", _pdf("v1")).json()

    # The same bytes as its own: 200, the document, nothing written.
    before = await _counts()
    same = _replace(client, world, "admin", old["id"], "rfp.pdf", _pdf("v1"))
    assert same.status_code == 200, same.text
    assert same.json()["id"] == old["id"] and same.json()["is_current"] is True
    assert await _counts() == before

    new = _replace(client, world, "admin", old["id"], "rfp.pdf", _pdf("v2"))
    assert new.status_code == 202

    # The same replacement again (a retried request): 200 with that version.
    before = await _counts()
    retried = _replace(client, world, "admin", old["id"], "rfp.pdf", _pdf("v2"))
    assert retried.status_code == 200, retried.text
    assert retried.json()["id"] == new.json()["id"]
    assert await _counts() == before

    # Other bytes on the superseded version: refused, naming the current one.
    refused = _replace(client, world, "admin", old["id"], "rfp.pdf", _pdf("v3"))
    assert refused.status_code == 409, refused.text
    assert _error(refused)["code"] == "DOCUMENT_SUPERSEDED"
    assert _error(refused)["details"] == {"current_document_id": new.json()["id"]}
    assert await _counts() == before

    # Through two replaces, the current version is the last one.
    third = _replace(client, world, "admin", new.json()["id"], "rfp.pdf", _pdf("v3"))
    assert third.status_code == 202
    refused = _replace(client, world, "admin", old["id"], "rfp.pdf", _pdf("v4"))
    assert _error(refused)["details"] == {"current_document_id": third.json()["id"]}


async def test_bytes_that_are_another_current_document_are_refused_and_old_bytes_come_back(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    rfp = _upload(client, world, "admin", "rfp.pdf", _pdf("rfp")).json()
    annex = _upload(client, world, "admin", "annex.pdf", _pdf("annex")).json()

    before = await _counts()
    refused = _replace(client, world, "admin", rfp["id"], "annex.pdf", _pdf("annex"))
    assert refused.status_code == 409, refused.text
    assert _error(refused)["code"] == "DOCUMENT_DUPLICATE"
    assert _error(refused)["details"] == {"document_id": annex["id"]}
    assert await _counts() == before

    # D9: the first file's bytes come back as a third version.
    second = _replace(client, world, "admin", rfp["id"], "rfp.pdf", _pdf("rfp-2")).json()
    third = _replace(client, world, "admin", second["id"], "rfp.pdf", _pdf("rfp"))
    assert third.status_code == 202, third.text
    assert (third.json()["version"], third.json()["sha256"]) == (3, rfp["sha256"])
    # The upload of those bytes now finds the third version, not the first.
    again = _upload(client, world, "admin", "rfp.pdf", _pdf("rfp"))
    assert again.status_code == 200 and again.json()["id"] == third.json()["id"]


async def test_the_kind_rules_of_a_replace(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    rfp = _upload(client, world, "admin", "rfp.pdf", _pdf("rfp")).json()
    workbook = _upload(client, world, "admin", "prices.xlsx", _xlsx("1"), kind="pricing_workbook")
    assert workbook.status_code == 202, workbook.text
    workbook = workbook.json()
    before = await _counts()

    # A kind the file cannot be given.
    for kind in ("capability_statement", "site_photographs", "pricing_workbook"):
        refused = _replace(client, world, "admin", rfp["id"], "rfp.pdf", _pdf(kind), kind=kind)
        assert refused.status_code == 422, (kind, refused.text)
        assert _error(refused)["code"] == "DOCUMENT_KIND_INVALID"
    # The workbook's kind carried onto a PDF.
    carried = _replace(client, world, "admin", workbook["id"], "prices.pdf", _pdf("p"))
    assert carried.status_code == 422, carried.text
    assert _error(carried)["code"] == "DOCUMENT_KIND_INVALID"

    # D6: a role that cannot open a workbook may not leave it behind, whatever
    # kind it asks for, its own included.
    for form in ({}, {"kind": "annexure"}, {"kind": "pricing_workbook"}):
        refused = _replace(
            client, world, "proposal_writer", workbook["id"], "prices.xlsx", _xlsx("2"), **form
        )
        assert refused.status_code == 403, (form, refused.text)
        assert _error(refused)["details"] == {"restricted_to": "pricing"}
    # A role that does not upload is refused by the route.
    refused = _replace(client, world, "talent_reviewer", rfp["id"], "rfp.pdf", _pdf("t"))
    assert refused.status_code == 403
    assert await _counts() == before

    # The workbook's unit is not carried; its kind is.
    unit = client.put(
        f"/documents/{workbook['id']}/amount-unit",
        json={"amount_unit": "lakhs"},
        headers=world.headers["admin"],
    )
    assert unit.status_code == 200, unit.text
    new = _replace(client, world, "commercial_reviewer", workbook["id"], "prices.xlsx", _xlsx("3"))
    assert new.status_code == 202, new.text
    assert new.json()["doc_type"] == "pricing_workbook"
    async with get_session() as session:
        stored = await session.get(Document, uuid.UUID(new.json()["id"]))
        old = await session.get(Document, uuid.UUID(workbook["id"]))
    assert stored.amount_unit is None and old.amount_unit == "lakhs"

    # A kind given with the replace is the replacer's own choice.
    chosen = _replace(
        client, world, "proposal_writer", rfp["id"], "rfp.pdf", _pdf("rfp-2"), kind="annexure"
    )
    assert chosen.status_code == 202, chosen.text
    assert (chosen.json()["doc_type"], chosen.json()["kind_set_by"]) == (
        "annexure",
        world.user_ids["proposal_writer"],
    )
    # One the replacer cannot open is taken too, and then they cannot open it.
    into = _replace(
        client,
        world,
        "proposal_writer",
        chosen.json()["id"],
        "cv.pdf",
        _pdf("cv"),
        kind="resume",
    )
    assert into.status_code == 202, into.text
    assert into.json()["doc_type"] == "resume"
    opened = client.get(
        f"/documents/{into.json()['id']}/file", headers=world.headers["proposal_writer"]
    )
    assert opened.status_code == 403, opened.text


async def test_a_superseded_version_keeps_its_kind_unit_and_parse(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    workbook = _upload(client, world, "admin", "prices.xlsx", _xlsx("1"), kind="pricing_workbook")
    workbook = workbook.json()
    new = _replace(client, world, "admin", workbook["id"], "prices.xlsx", _xlsx("2")).json()
    old_id = workbook["id"]

    kind = client.patch(
        f"/documents/{old_id}", json={"doc_type": "annexure"}, headers=world.headers["admin"]
    )
    unit = client.put(
        f"/documents/{old_id}/amount-unit",
        json={"amount_unit": "crores"},
        headers=world.headers["admin"],
    )
    again = client.post(f"/documents/{old_id}/reprocess", headers=world.headers["admin"])
    for response in (kind, unit, again):
        assert response.status_code == 409, response.text
        assert _error(response) == {
            "code": "DOCUMENT_SUPERSEDED",
            "message": "This document has been replaced by a newer version. Use the current "
            "version.",
            "details": {"current_document_id": new["id"]},
        }
    # The old version still opens, for the roles that could open it.
    opened = client.get(f"/documents/{old_id}/file", headers=world.headers["commercial_reviewer"])
    assert opened.status_code == 200
    closed = client.get(f"/documents/{old_id}/file", headers=world.headers["proposal_writer"])
    assert closed.status_code == 403


async def test_a_missing_or_library_document_is_not_found(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    library = await stored_document(world, kind="resume", content=_pdf("cv"), filename="cv.pdf")
    for document_id in (library, str(uuid.uuid4())):
        response = _replace(client, world, "admin", document_id, "rfp.pdf", _pdf("x"))
        assert response.status_code == 404, response.text
