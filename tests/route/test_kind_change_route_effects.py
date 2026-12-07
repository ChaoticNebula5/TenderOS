"""PR 57, through the real routes: a person gives a document a kind that is
not read for requirements, and what every screen's read then says.

- PATCH /documents/{id} marks the document's requirements.
- The requirement reads serve the mark (source_marked_at,
  source_mark_reason), to every member: a requirement's text is every
  member's, marked or not.
- Readiness serves one blocker for the document, with the server's own
  words, the file's name and who added the file.
- A confirm or a set aside through PATCH /requirements/{id} clears that
  requirement's mark; when none is left the blocker is gone.

The marks themselves, every order of events and the lock are
tests/integration/test_kind_change_effects.py. Every value is fake.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from tenderos_backend.db.unit_of_work import UnitOfWork

pytestmark = pytest.mark.asyncio

NEEDS_REVIEW = "requirement_source_needs_review"
ONE = "The bidder shall provide a site plan."
TWO = "The bidder shall name a site lead."


async def _annex_with_two_requirements(tender_id: str, uploader: str) -> tuple[str, str, str]:
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="annexure",
            filename="site annex.docx",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/octet-stream",
            file_size_bytes=10,
            tender_id=uuid.UUID(tender_id),
            uploaded_by=uuid.UUID(uploader),
        )
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text=f"{ONE} {TWO}",
            normalized_text=f"{ONE} {TWO}".lower(),
            content_hash=uuid.uuid4().hex,
        )
        await uow.documents.update_parse_status(document.id, "parsed")
        ids = []
        for index, text in enumerate((ONE, TWO)):
            requirement = await uow.requirements.create(
                tender_id=uuid.UUID(tender_id),
                display_code=f"EXP-00{index + 1}",
                requirement_text=text,
                normalized_text=text.lower(),
                category="experience",
                mandatory=True,
                source_chunk_id=chunk.id,
                content_fingerprint=uuid.uuid4().hex,
            )
            ids.append(str(requirement.id))
        await uow.commit()
        return str(document.id), ids[0], ids[1]


def _review_blockers(client: TestClient, tender_id: str, headers: dict) -> tuple[list[dict], dict]:
    response = client.post(f"/tenders/{tender_id}/readiness/generate", headers=headers)
    assert response.status_code == 200, response.text
    body = response.json()
    return [b for b in body["blockers"] if b["category"] == NEEDS_REVIEW], body


async def test_a_kind_change_is_seen_by_the_requirement_reads_and_by_readiness(
    client: TestClient, register_actor, add_member_with_role
):
    admin, admin_id, org_id = register_actor(display_name="Asha Rao")
    writer_email = f"{uuid.uuid4()}@example.com"
    writer, _writer_id, _ = register_actor(email=writer_email, display_name="Bilal Khan")
    add_member_with_role(admin, org_id, writer_email, "proposal_writer")
    tender = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Kind Bid"}, headers=admin
    )
    tender_id = tender.json()["id"]
    document_id, one, two = await _annex_with_two_requirements(tender_id, admin_id)

    def marks(headers: dict) -> dict[str, tuple[str | None, bool]]:
        listed = client.get(f"/tenders/{tender_id}/requirements", headers=headers)
        assert listed.status_code == 200, listed.text
        return {
            r["id"]: (r["source_mark_reason"], r["source_marked_at"] is not None)
            for r in listed.json()
        }

    # Before: nothing is marked and readiness has no such blocker.
    assert marks(admin) == {one: (None, False), two: (None, False)}
    blockers, body = _review_blockers(client, tender_id, admin)
    assert (blockers, body["counts"]["requirements_source_needs_review"]) == ([], 0)

    changed = client.patch(
        f"/documents/{document_id}", json={"doc_type": "bidder_document"}, headers=writer
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["kind_set_by_name"] == "Bilal Khan"
    assert changed.json()["extraction_state"] == "not_a_requirement_source"

    # Every member reads the mark, the list and the single read alike.
    for headers in (admin, writer):
        assert marks(headers) == {one: ("not_a_source", True), two: ("not_a_source", True)}
    single = client.get(f"/requirements/{one}", headers=writer)
    assert single.status_code == 200, single.text
    assert single.json()["source_mark_reason"] == "not_a_source"
    assert single.json()["requirement_text"] == ONE

    # Readiness: one blocker for the document, in the server's words.
    blockers, body = _review_blockers(client, tender_id, admin)
    assert body["ready"] is False
    assert body["counts"]["requirements_source_needs_review"] == 2
    (blocker,) = blockers
    assert blocker["title"] == "Requirements to check against their file"
    assert blocker["message"] == (
        "TenderOS took 2 requirements from 'site annex.docx', which is one of your own "
        "documents. Requirements are not taken from that kind of file. Confirm, edit or set "
        "aside each one."
    )
    assert (blocker["reason"], blocker["target_type"], blocker["target_id"]) == (
        "not_a_source",
        "document",
        document_id,
    )
    assert blocker["facts"] == {"requirement_count": 2, "document_kind": "bidder_document"}
    assert blocker["labels"] == {"file_name": "site annex.docx"}
    # Who added the file, not who changed its kind: that is in the history.
    assert (blocker["added_by"], blocker["added_by_name"]) == (admin_id, "Asha Rao")
    assert blocker["added_line"].startswith("Added by Asha Rao on ")
    assert blocker["decided_line"] is None

    # A confirm clears one requirement's mark; the blocker now counts one.
    confirmed = client.patch(f"/requirements/{one}", json={}, headers=writer)
    assert confirmed.status_code == 200, confirmed.text
    assert (confirmed.json()["source_mark_reason"], confirmed.json()["source_marked_at"]) == (
        None,
        None,
    )
    assert marks(admin) == {one: (None, False), two: ("not_a_source", True)}
    blockers, body = _review_blockers(client, tender_id, admin)
    assert body["counts"]["requirements_source_needs_review"] == 1
    assert blockers[0]["message"].startswith("TenderOS took 1 requirement from 'site annex.docx',")

    # The other is set aside: nothing is left to review, and the blocker
    # goes. The document's kind has not moved.
    set_aside = client.patch(f"/requirements/{two}", json={"action": "reject"}, headers=writer)
    assert set_aside.status_code == 200, set_aside.text
    assert set_aside.json()["source_mark_reason"] is None
    blockers, body = _review_blockers(client, tender_id, admin)
    assert (blockers, body["counts"]["requirements_source_needs_review"]) == ([], 0)
    assert client.get(f"/documents/{document_id}", headers=admin).json()["doc_type"] == (
        "bidder_document"
    )
