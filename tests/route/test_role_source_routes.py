"""PR 53 (decision 0149): the roles list carries each role's source: the
chunk the role was read from, with its document, place and text.

- A role with a source chunk has it, whole.
- A role with none has `source: null`.
- Two roles from two documents each keep their own.

Who may read which text is tests/route/test_need_to_know_text.py.
"""

import uuid

import pytest
from citation_seed import chunk_on_new_document, new_bid
from fastapi.testclient import TestClient
from tenderos_backend.db.unit_of_work import UnitOfWork

ENGINEER_TEXT = "One resident engineer with 12 years of experience."
SURVEYOR_TEXT = "Two quantity surveyors, each with 8 years of experience."


@pytest.mark.asyncio
async def test_each_role_carries_its_own_source(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    async with UnitOfWork() as uow:
        tender = await new_bid(uow, org_id)
        pdf, pdf_chunk = await chunk_on_new_document(
            uow,
            kind="rfp",
            filename="rfp-volume-2.pdf",
            text=ENGINEER_TEXT,
            tender_id=tender.id,
            page_count=96,
            page_num=31,
        )
        word, word_chunk = await chunk_on_new_document(
            uow,
            kind="annexure",
            filename="annexure-staffing.docx",
            text=SURVEYOR_TEXT,
            tender_id=tender.id,
            heading_path=["Key personnel"],
        )
        roles = {}
        for name, chunk_id in (
            ("Resident engineer", pdf_chunk.id),
            ("Quantity surveyor", word_chunk.id),
            ("Safety officer", None),
        ):
            role = await uow.talent.create_role_requirement(
                tender_id=tender.id,
                role_name=name,
                content_fingerprint=uuid.uuid4().hex,
                source_chunk_id=chunk_id,
            )
            roles[name] = str(role.id)
        await uow.commit()

    response = client.get(f"/tenders/{tender.id}/roles", headers=headers)

    assert response.status_code == 200, response.text
    by_name = {r["role_name"]: r for r in response.json()}
    assert {name: r["id"] for name, r in by_name.items()} == roles

    assert by_name["Safety officer"]["source"] is None

    engineer = by_name["Resident engineer"]["source"]
    assert engineer == {
        "chunk_id": str(pdf_chunk.id),
        "document_id": str(pdf.id),
        "document_filename": "rfp-volume-2.pdf",
        "document_kind": "rfp",
        "page_num": 31,
        "page_count": 96,
        "sheet_name": None,
        "heading_path": [],
        "text_withheld": False,
        "text_restricted_to": None,
        # PR 57b: in the file as it reads, and its document current.
        "no_longer_in_file": False,
        "document_superseded": False,
        "contact_details_masked": False,
        "text": ENGINEER_TEXT,
    }

    surveyor = by_name["Quantity surveyor"]["source"]
    assert surveyor == {
        "chunk_id": str(word_chunk.id),
        "document_id": str(word.id),
        "document_filename": "annexure-staffing.docx",
        "document_kind": "annexure",
        "page_num": None,
        "page_count": None,
        "sheet_name": None,
        "heading_path": ["Key personnel"],
        "text_withheld": False,
        "text_restricted_to": None,
        # PR 57b: in the file as it reads, and its document current.
        "no_longer_in_file": False,
        "document_superseded": False,
        "contact_details_masked": False,
        "text": SURVEYOR_TEXT,
    }
