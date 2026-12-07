"""PR 53 (decision 0149): a requirement's citations as the routes serve them.

- The list carries each citation's place and no text (the payload decision:
  a 98-requirement bid's list would grow by about 60 KB with text).
- The single read, and what PATCH, verify, merge and split answer with,
  carry the text too.
- The primary citation is first, and `citations` is in the order of
  `source_chunk_ids`, also when the primary was not the first one recorded.
- Each place has its format's fields: a PDF's page and page count, a Word
  file's headings, and none of another format's.

Who may read which text is tests/route/test_need_to_know_text.py.
"""

import uuid

import pytest
from citation_seed import chunk_on_new_document, new_bid
from fastapi.testclient import TestClient
from requirement_text import wording
from sqlalchemy import update
from tenderos_backend.db.models.requirement import Requirement
from tenderos_backend.db.unit_of_work import UnitOfWork

LOCATION_FIELDS = {
    "chunk_id",
    "document_id",
    "document_filename",
    "document_kind",
    "page_num",
    "page_count",
    "sheet_name",
    "heading_path",
    "text_withheld",
    "text_restricted_to",
    # PR 57b: the chunk is not in its file as it now reads; its document was
    # replaced.
    "no_longer_in_file",
    "document_superseded",
}
CITATION_FIELDS = LOCATION_FIELDS | {"contact_details_masked", "text"}

PDF_TEXT = "The bidder shall deploy a resident engineer for the contract period."
WORD_TEXT = "A resident engineer shall be deployed for the whole contract period."


async def _bid(org_id: str) -> dict[str, str]:
    """A bid with one requirement found in a Word file first and a PDF
    second, whose primary citation is the PDF: the later one recorded."""
    async with UnitOfWork() as uow:
        tender = await new_bid(uow, org_id)
        word, word_chunk = await chunk_on_new_document(
            uow,
            kind="annexure",
            filename="annexure-b.docx",
            text=WORD_TEXT,
            tender_id=tender.id,
            heading_path=["4 Scope", "4.2 Staffing"],
        )
        pdf, pdf_chunk = await chunk_on_new_document(
            uow,
            kind="rfp",
            filename="rfp-volume-1.pdf",
            text=PDF_TEXT,
            tender_id=tender.id,
            page_count=240,
            page_num=67,
        )
        requirement = await uow.requirements.create(
            tender_id=tender.id,
            display_code="STAFF-001",
            requirement_text=PDF_TEXT,
            normalized_text=PDF_TEXT.lower(),
            category="staffing",
            mandatory=True,
            source_chunk_id=word_chunk.id,
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.requirements.add_citation(requirement.id, pdf_chunk.id)
        # The primary citation moves to the PDF, recorded second.
        await uow.session.execute(
            update(Requirement)
            .where(Requirement.id == requirement.id)
            .values(source_chunk_id=pdf_chunk.id)
        )
        other = await uow.requirements.create(
            tender_id=tender.id,
            display_code="STAFF-002",
            requirement_text="The engineer shall hold a degree in civil engineering.",
            normalized_text="the engineer shall hold a degree in civil engineering.",
            category="staffing",
            mandatory=True,
            source_chunk_id=pdf_chunk.id,
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return {
            "tender_id": str(tender.id),
            "requirement_id": str(requirement.id),
            "other_id": str(other.id),
            "pdf_chunk_id": str(pdf_chunk.id),
            "word_chunk_id": str(word_chunk.id),
            "pdf_document_id": str(pdf.id),
            "word_document_id": str(word.id),
        }


def _assert_places(citations: list[dict], bid: dict[str, str]) -> None:
    pdf, word = citations
    assert (pdf["chunk_id"], word["chunk_id"]) == (bid["pdf_chunk_id"], bid["word_chunk_id"])
    assert pdf["document_id"] == bid["pdf_document_id"]
    assert (pdf["document_filename"], pdf["document_kind"]) == ("rfp-volume-1.pdf", "rfp")
    assert (pdf["page_num"], pdf["page_count"]) == (67, 240)
    assert (pdf["sheet_name"], pdf["heading_path"]) == (None, [])
    assert word["document_id"] == bid["word_document_id"]
    assert (word["document_filename"], word["document_kind"]) == ("annexure-b.docx", "annexure")
    assert word["heading_path"] == ["4 Scope", "4.2 Staffing"]
    assert (word["page_num"], word["page_count"], word["sheet_name"]) == (None, None, None)
    for citation in citations:
        assert (citation["text_withheld"], citation["text_restricted_to"]) == (False, None)


@pytest.mark.asyncio
async def test_the_list_carries_each_citations_place_and_no_text(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)

    response = client.get(f"/tenders/{bid['tender_id']}/requirements", headers=headers)

    assert response.status_code == 200, response.text
    by_id = {r["id"]: r for r in response.json()}
    listed = by_id[bid["requirement_id"]]
    assert listed["source_chunk_id"] == bid["pdf_chunk_id"]
    assert listed["source_chunk_ids"] == [bid["pdf_chunk_id"], bid["word_chunk_id"]]
    assert all(set(c) == LOCATION_FIELDS for c in listed["citations"])
    _assert_places(listed["citations"], bid)
    assert PDF_TEXT not in str(listed["citations"]) and WORD_TEXT not in response.text
    # A requirement with one citation has one place.
    assert [c["chunk_id"] for c in by_id[bid["other_id"]]["citations"]] == [bid["pdf_chunk_id"]]


@pytest.mark.asyncio
async def test_the_single_read_carries_each_citations_text(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)

    response = client.get(f"/requirements/{bid['requirement_id']}", headers=headers)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["source_chunk_ids"] == [bid["pdf_chunk_id"], bid["word_chunk_id"]]
    assert all(set(c) == CITATION_FIELDS for c in body["citations"])
    _assert_places(body["citations"], bid)
    assert [c["text"] for c in body["citations"]] == [PDF_TEXT, WORD_TEXT]
    assert [c["contact_details_masked"] for c in body["citations"]] == [False, False]


@pytest.mark.asyncio
async def test_each_write_answers_with_the_full_citations(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    bid = await _bid(org_id)

    patched = client.patch(f"/requirements/{bid['requirement_id']}", json={}, headers=headers)
    assert patched.status_code == 200, patched.text
    assert [c["text"] for c in patched.json()["citations"]] == [PDF_TEXT, WORD_TEXT]
    _assert_places(patched.json()["citations"], bid)

    verified = client.post(f"/requirements/{bid['requirement_id']}/verify", headers=headers)
    assert verified.status_code == 202, verified.text
    assert [c["text"] for c in verified.json()["citations"]] == [PDF_TEXT, WORD_TEXT]

    split = client.post(
        f"/requirements/{bid['other_id']}/split",
        json={
            # PR 55: the wording as the person saw it.
            "expected_text": await wording(bid["other_id"]),
            "new_items": [
                {"requirement_text": "The engineer shall hold a degree."},
                {"requirement_text": "The degree shall be in civil engineering."},
            ],
        },
        headers=headers,
    )
    assert split.status_code == 200, split.text
    assert len(split.json()) == 2
    for created in split.json():
        assert set(created["citations"][0]) == CITATION_FIELDS
        assert [c["text"] for c in created["citations"]] == [PDF_TEXT]
        assert (created["citations"][0]["page_num"], created["citations"][0]["page_count"]) == (
            67,
            240,
        )

    merged = client.post(
        "/requirements/merge",
        json={
            "requirement_ids": [bid["requirement_id"], split.json()[0]["id"]],
            "merged_text": "A resident engineer with a degree shall be deployed.",
            "category": "staffing",
            "mandatory": True,
        },
        headers=headers,
    )
    assert merged.status_code == 200, merged.text
    body = merged.json()
    assert [c["chunk_id"] for c in body["citations"]] == body["source_chunk_ids"]
    assert {c["chunk_id"] for c in body["citations"]} == {
        bid["pdf_chunk_id"],
        bid["word_chunk_id"],
    }
    assert {c["text"] for c in body["citations"]} == {PDF_TEXT, WORD_TEXT}
