"""The submission items of a bid, through the two routes that serve them:
GET /tenders/{id}/submission-items and PATCH /submission-items/{id}.

Where an item is asked for:
- each item says where the tender asks for it, by the format of the file (a
  page, a sheet, headings), on the list and on the PATCH's answer, with no
  text; an item with no chunk says null;
- the list has one order, the tender's own, and a PATCH never moves an item.

The file an item holds:
- left out of the body it stays, null takes it off, and a status that holds
  no file takes it off in the same write;
- a file id sent with such a status is refused with nothing written;
- "present" is refused over a match to an older version;
- a file taken off an item can then be removed.

What a role may see of a place is tests/route/test_need_to_know_text.py's,
and the statement count is test_citation_query_counts.py's. The repeats, the
audit rows and the row lock are tests/integration/test_review_repeats.py's.
Every value is fake.
"""

import io
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from citation_seed import chunk_on_new_document, new_bid
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.models.requirement import SubmissionItem
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork

pytestmark = pytest.mark.asyncio

PDF = "application/pdf"
FIRST_DAY = datetime(2026, 11, 2, 6, 0, tzinfo=UTC)


async def _item(uow: UnitOfWork, tender_id: uuid.UUID, name: str, chunk_id=None) -> str:
    item = await uow.requirements.create_submission_item(
        tender_id, name, True, uuid.uuid4().hex, source_chunk_id=chunk_id
    )
    return str(item.id)


async def _stored(item_id: str) -> tuple[str, str | None]:
    async with get_session() as session:
        item = await session.get(SubmissionItem, uuid.UUID(item_id))
        assert item is not None
        return item.status, str(item.matched_document_id) if item.matched_document_id else None


async def _audit_count(item_id: str) -> int:
    async with get_session() as session:
        return await session.scalar(
            select(func.count())
            .select_from(AuditEvent)
            .where(AuditEvent.target_id == uuid.UUID(item_id))
        )


def _list(client: TestClient, tender_id: object, headers: dict) -> list[dict]:
    response = client.get(f"/tenders/{tender_id}/submission-items", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _patch(client: TestClient, item_id: str, headers: dict, **body: object):
    return client.patch(f"/submission-items/{item_id}", json=body, headers=headers)


# --------------------------------------------- where an item is asked for


async def test_each_item_says_where_the_tender_asks_for_it(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    async with UnitOfWork() as uow:
        tender = await new_bid(uow, org_id)
        rfp, page = await chunk_on_new_document(
            uow,
            kind="rfp",
            filename="rfp.pdf",
            text="ZXASKED tax clearance.",
            tender_id=tender.id,
            page_count=240,
            page_num=67,
        )
        annexure, clause = await chunk_on_new_document(
            uow,
            kind="annexure",
            filename="annexure.docx",
            text="ZXASKED bid security.",
            tender_id=tender.id,
            heading_path=["Section 4", "Forms"],
        )
        boq, sheet = await chunk_on_new_document(
            uow,
            kind="pricing_workbook",
            filename="boq.xlsx",
            text="ZXASKED price schedule.",
            tender_id=tender.id,
            sheet_name="BOQ",
        )
        asked = {
            await _item(uow, tender.id, "Tax clearance certificate", page.id): (rfp, page),
            await _item(uow, tender.id, "Bid security form", clause.id): (annexure, clause),
            await _item(uow, tender.id, "Price schedule", sheet.id): (boq, sheet),
        }
        nowhere = await _item(uow, tender.id, "Signed cover letter")
        await uow.commit()
        tender_id = tender.id
        expected = {
            item_id: {
                "chunk_id": str(chunk.id),
                "document_id": str(document.id),
                "document_filename": document.filename,
                "document_kind": document.doc_type,
                "page_num": chunk.page_num,
                "page_count": document.page_count,
                "sheet_name": chunk.sheet_name,
                "heading_path": chunk.heading_path or [],
                "text_withheld": False,
                "text_restricted_to": None,
                "no_longer_in_file": False,
                "document_superseded": False,
            }
            for item_id, (document, chunk) in asked.items()
        }

    response = client.get(f"/tenders/{tender_id}/submission-items", headers=headers)

    assert response.status_code == 200, response.text
    assert "ZXASKED" not in response.text, "the list carries document text"
    listed = {item["id"]: item for item in response.json()}
    assert listed.pop(nowhere)["location"] is None
    assert {item_id: item["location"] for item_id, item in listed.items()} == expected

    # The PATCH answers with the same place, so a screen need not read again.
    for item_id in expected:
        patched = _patch(client, item_id, headers, status="present")
        assert patched.status_code == 200, patched.text
        assert "ZXASKED" not in patched.text
        assert patched.json()["location"] == expected[item_id]
    assert _patch(client, nowhere, headers, status="present").json()["location"] is None


async def test_the_list_is_in_the_tenders_order_and_a_patch_never_moves_an_item(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    async with UnitOfWork() as uow:
        tender = await new_bid(uow, org_id)
        # The later document's row is written first: the order is by when the
        # document came, not by the order of the rows.
        late, late_start = await chunk_on_new_document(
            uow, kind="annexure", filename="a.pdf", text="Late.", tender_id=tender.id, page_num=1
        )
        early, early_start = await chunk_on_new_document(
            uow, kind="rfp", filename="z.pdf", text="Early.", tender_id=tender.id, page_num=1
        )
        early.created_at = FIRST_DAY
        late.created_at = FIRST_DAY + timedelta(days=1)
        early_end = await uow.documents.create_chunk(
            document_id=early.id,
            chunk_index=7,
            chunk_text="Early, near the end.",
            normalized_text="early, near the end.",
            content_hash=uuid.uuid4().hex,
            page_num=90,
        )
        # Made in the reverse of the order they are read in.
        no_place = [await _item(uow, tender.id, "Undertaking") for _ in range(2)]
        no_place_first = await _item(uow, tender.id, "Affidavit")
        in_late = await _item(uow, tender.id, "Annexure form", late_start.id)
        end_second = await _item(uow, tender.id, "Power of attorney", early_end.id)
        end_first = await _item(uow, tender.id, "Bank guarantee", early_end.id)
        at_start = await _item(uow, tender.id, "Z form", early_start.id)
        await uow.commit()
        tender_id = tender.id
    in_order = [at_start, end_first, end_second, in_late, no_place_first, *sorted(no_place)]

    assert [item["id"] for item in _list(client, tender_id, headers)] == in_order

    # Every item changed in turn, first to last and back: Postgres writes a
    # new row version each time, which is what moved an unordered list.
    for status, item_ids in (("present", in_order), ("missing", in_order[::-1])):
        for item_id in item_ids:
            assert _patch(client, item_id, headers, status=status).status_code == 200
            assert [item["id"] for item in _list(client, tender_id, headers)] == in_order


# --------------------------------------------------- the file an item holds


def _upload(client: TestClient, tender_id: str, headers: dict, name: str) -> str:
    content = f"%PDF-1.7\n{name} {uuid.uuid4().hex}\n%%EOF\n".encode()
    response = client.post(
        f"/tenders/{tender_id}/documents",
        files={"file": (name, io.BytesIO(content), PDF)},
        headers=headers,
    )
    assert response.status_code in (200, 202), response.text
    return response.json()["id"]


async def _bid_with_an_item(client: TestClient, register_actor) -> tuple[dict, str, str]:
    """An admin's headers, their bid, and one item with no file."""
    headers, _, org_id = register_actor()
    created = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Items bid"}, headers=headers
    )
    assert created.status_code == 201, created.text
    tender_id = created.json()["id"]
    async with UnitOfWork() as uow:
        item_id = await _item(uow, uuid.UUID(tender_id), "Tax clearance certificate")
        await uow.commit()
    return headers, tender_id, item_id


async def test_a_file_left_out_stays_and_null_takes_it_off(client: TestClient, register_actor):
    headers, tender_id, item_id = await _bid_with_an_item(client, register_actor)
    document_id = _upload(client, tender_id, headers, "tax.pdf")
    matched = _patch(client, item_id, headers, status="present", matched_document_id=document_id)
    assert matched.json()["matched_document_id"] == document_id

    left_out = _patch(client, item_id, headers, status="needs_review")
    assert left_out.status_code == 200, left_out.text
    assert left_out.json()["matched_document_id"] == document_id
    assert await _stored(item_id) == ("needs_review", document_id)

    # Null, with the status it already has: only the file is taken off.
    taken_off = _patch(client, item_id, headers, status="needs_review", matched_document_id=None)
    assert taken_off.status_code == 200, taken_off.text
    assert taken_off.json()["matched_document_id"] is None
    assert await _stored(item_id) == ("needs_review", None)

    # Handed in on paper: present, with no file.
    on_paper = _patch(client, item_id, headers, status="present", matched_document_id=None)
    assert on_paper.status_code == 200, on_paper.text
    assert await _stored(item_id) == ("present", None)


@pytest.mark.parametrize("status", ["missing", "not_applicable"])
async def test_a_status_that_holds_no_file_takes_it_off_and_refuses_one(
    client: TestClient, register_actor, status
):
    headers, tender_id, item_id = await _bid_with_an_item(client, register_actor)
    document_id = _upload(client, tender_id, headers, "tax.pdf")
    assert (
        _patch(
            client, item_id, headers, status="present", matched_document_id=document_id
        ).status_code
        == 200
    )
    written = await _audit_count(item_id)

    refused = _patch(client, item_id, headers, status=status, matched_document_id=document_id)
    assert refused.status_code == 422, refused.text
    assert await _stored(item_id) == ("present", document_id)
    assert await _audit_count(item_id) == written

    taken_off = _patch(client, item_id, headers, status=status)
    assert taken_off.status_code == 200, taken_off.text
    assert taken_off.json()["matched_document_id"] is None
    assert await _stored(item_id) == (status, None)
    assert await _audit_count(item_id) == written + 1


async def test_present_is_refused_over_a_match_to_an_older_version(
    client: TestClient, register_actor
):
    headers, tender_id, item_id = await _bid_with_an_item(client, register_actor)
    first = _upload(client, tender_id, headers, "tax.pdf")
    _patch(client, item_id, headers, status="present", matched_document_id=first)
    replaced = client.post(
        f"/documents/{first}/replacement",
        files={"file": ("tax.pdf", io.BytesIO(b"%PDF-1.7\nnewer\n%%EOF\n"), PDF)},
        headers=headers,
    )
    assert replaced.status_code == 202, replaced.text
    second = replaced.json()["id"]
    assert await _stored(item_id) == ("needs_review", first), "the replace's own write"
    written = await _audit_count(item_id)

    refused = _patch(client, item_id, headers, status="present")
    assert refused.status_code == 422, refused.text
    assert refused.json()["error"]["code"] == "SUBMISSION_ITEM_DOCUMENT_NOT_ON_BID"
    assert await _stored(item_id) == ("needs_review", first)
    assert await _audit_count(item_id) == written

    # Leaving it in review keeps the old match: nothing vouches for it.
    assert _patch(client, item_id, headers, status="needs_review").status_code == 200
    assert await _audit_count(item_id) == written, "a repeat writes nothing"

    chosen = _patch(client, item_id, headers, status="present", matched_document_id=second)
    assert chosen.status_code == 200, chosen.text
    assert await _stored(item_id) == ("present", second)


async def test_a_file_taken_off_an_item_can_be_removed(client: TestClient, register_actor):
    headers, tender_id, item_id = await _bid_with_an_item(client, register_actor)
    document_id = _upload(client, tender_id, headers, "tax.pdf")
    _patch(client, item_id, headers, status="present", matched_document_id=document_id)

    held = client.delete(f"/documents/{document_id}", headers=headers)
    assert held.status_code == 409, held.text
    assert held.json()["error"]["details"] == {"used_by": {"submission_item_match": 1}}

    _patch(client, item_id, headers, status="present", matched_document_id=None)
    removed = client.delete(f"/documents/{document_id}", headers=headers)
    assert removed.status_code == 204, removed.text
    async with get_session() as session:
        assert await session.get(Document, uuid.UUID(document_id)) is None
