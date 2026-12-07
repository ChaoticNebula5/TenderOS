"""PR 57b: DELETE /documents/{id}, through the route.

- A current bid document nothing rests on is removed: its row, its chunks,
  sheets and line items with it, its stored file after the commit, one
  document_remove row (the kind, no file name), and a history line with no
  label. A second remove is 404.
- Anything resting on it refuses the removal, one case per kind of pointer,
  each counted in details.used_by and nothing written.
- A stored file another row still names (an earlier version with the same
  bytes and name) is kept.
- Removing a replacement makes the version it replaced current again (D8):
  its requirements' `replaced` marks end, its pricing note's link is valid
  and verified again, and the state version moves once.
- That restore is refused, before anything is written, when the earlier
  version's bytes have since come back as another current document: two
  current rows of one file are not allowed (DOCUMENT_DUPLICATE, naming it).
- A replacement something rests on is refused like any document (D19).
- A superseded version, a kind the caller may not open, and a role that
  does not upload are refused.

The FK backstop (a pointer written between the count and the delete) is
tests/integration/test_document_change_races.py's. Every value is fake.
"""

import io
import uuid
from collections.abc import Awaitable, Callable

import pytest
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient
from file_world import FileWorld, build_file_world
from sqlalchemy import func, select
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.commercial import PricingDocument, PricingLineItem
from tenderos_backend.db.models.compliance import DOCUMENT_EXCERPT, EvidenceLink
from tenderos_backend.db.models.document import CHUNK_ORIGIN_SYNTHETIC, Document, DocumentChunk
from tenderos_backend.db.models.knowledge import KnowledgeItem, KnowledgeItemChunk
from tenderos_backend.db.models.requirement import (
    Requirement,
    RequirementCitation,
    SubmissionItem,
)
from tenderos_backend.db.models.talent import RoleRequirement
from tenderos_backend.db.session import get_session
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork

pytestmark = pytest.mark.asyncio

PDF = "application/pdf"


def _pdf(tag: str) -> bytes:
    return f"%PDF-1.7\n{tag}\n%%EOF\n".encode()


def _upload(client, world: FileWorld, name: str, content: bytes, **form) -> dict:
    response = client.post(
        f"/tenders/{world.tender_id}/documents",
        files={"file": (name, io.BytesIO(content), PDF)},
        data=form,
        headers=world.headers["admin"],
    )
    assert response.status_code in (200, 202), response.text
    return response.json()


def _replace(client, world: FileWorld, document_id: str, name: str, content: bytes) -> dict:
    response = client.post(
        f"/documents/{document_id}/replacement",
        files={"file": (name, io.BytesIO(content), PDF)},
        headers=world.headers["admin"],
    )
    assert response.status_code == 202, response.text
    return response.json()


def _remove(client, world: FileWorld, document_id: str, role: str = "admin"):
    return client.delete(f"/documents/{document_id}", headers=world.headers[role])


async def _chunk(document_id: str, text: str, *, synthetic: bool = False) -> uuid.UUID:
    async with UnitOfWork() as uow:
        document = uuid.UUID(document_id)
        chunk = await uow.documents.create_chunk(
            document_id=document,
            chunk_index=(
                await uow.documents.next_synthetic_chunk_index(document) if synthetic else 0
            ),
            chunk_text=text,
            normalized_text=text,
            content_hash=uuid.uuid4().hex,
            origin=CHUNK_ORIGIN_SYNTHETIC if synthetic else "parsed",
        )
        await uow.commit()
        return chunk.id


async def _requirement(tender_id: str, chunk_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        created = await uow.requirements.create(
            tender_id=uuid.UUID(tender_id),
            display_code=f"ELIG-{uuid.uuid4().hex[:6]}",
            requirement_text="The bidder shall hold a licence.",
            normalized_text="the bidder shall hold a licence.",
            category="eligibility",
            mandatory=True,
            source_chunk_id=chunk_id,
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return created.id


async def _sheet(tender_id: str, document_id: str) -> uuid.UUID:
    async with UnitOfWork() as uow:
        sheet = await uow.commercial.create_pricing_document(
            uuid.UUID(tender_id), uuid.UUID(document_id), "Schedule"
        )
        await uow.commit()
        return sheet.id


async def _version(tender_id: str) -> int:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(uuid.UUID(tender_id))
        return tender.state_version


async def _counts() -> tuple[int, int]:
    async with get_session() as session:
        documents = await session.scalar(select(func.count()).select_from(Document))
        rows = await session.scalar(select(func.count()).select_from(AuditEvent))
    return documents, rows


# --- one case per kind of pointer --------------------------------------------
# Each builder writes one row resting on the document (through its chunk, its
# sheet, or the document itself).

Builder = Callable[[FileWorld, str, uuid.UUID, uuid.UUID], Awaitable[None]]


async def _requirement_source(world, document_id, chunk, other):
    await _requirement(world.tender_id, chunk)


async def _requirement_citation(world, document_id, chunk, other):
    requirement = await _requirement(world.tender_id, other)
    async with UnitOfWork() as uow:
        uow.session.add(RequirementCitation(requirement_id=requirement, chunk_id=chunk))
        await uow.commit()


async def _add(row) -> None:
    async with UnitOfWork() as uow:
        uow.session.add(row)
        await uow.commit()


async def _submission_item_source(world, document_id, chunk, other):
    await _add(
        SubmissionItem(
            tender_id=uuid.UUID(world.tender_id),
            name="Licence copy",
            source_chunk_id=chunk,
            content_fingerprint=uuid.uuid4().hex,
        )
    )


async def _submission_item_match(world, document_id, chunk, other):
    await _add(
        SubmissionItem(
            tender_id=uuid.UUID(world.tender_id),
            name="Licence copy",
            matched_document_id=uuid.UUID(document_id),
            status="present",
            content_fingerprint=uuid.uuid4().hex,
        )
    )


async def _role_source(world, document_id, chunk, other):
    await _add(
        RoleRequirement(
            tender_id=uuid.UUID(world.tender_id),
            role_name="Site engineer",
            source_chunk_id=chunk,
            content_fingerprint=uuid.uuid4().hex,
        )
    )


async def _evidence(world, document_id, chunk, other):
    await _add(
        EvidenceLink(
            tender_id=uuid.UUID(world.tender_id),
            source_chunk_id=chunk,
            source_kind=DOCUMENT_EXCERPT,
            excerpt="A note.",
            verified=True,
            validity_status="valid",
            content_fingerprint=uuid.uuid4().hex,
        )
    )


async def _pricing_finding(world, document_id, chunk, other):
    sheet = await _sheet(world.tender_id, document_id)
    async with UnitOfWork() as uow:
        await uow.commercial.create_pricing_finding(
            tender_id=uuid.UUID(world.tender_id),
            finding_type="missing_cell",
            note="A missing cell.",
            content_fingerprint=uuid.uuid4().hex,
            pricing_document_id=sheet,
        )
        await uow.commit()


async def _cross_sheet_finding(world, document_id, chunk, other):
    """A finding with no sheet of its own, naming this document's sheet in
    its second reference."""
    sheet = await _sheet(world.tender_id, document_id)
    async with UnitOfWork() as uow:
        await uow.commercial.create_pricing_finding(
            tender_id=uuid.UUID(world.tender_id),
            finding_type="cross_doc_mismatch",
            note="Two sheets disagree.",
            content_fingerprint=uuid.uuid4().hex,
            item_a_ref={"pricing_document_id": str(uuid.uuid4()), "cell_ref": "B2"},
            item_b_ref={"pricing_document_id": str(sheet), "cell_ref": "B2"},
        )
        await uow.commit()


async def _knowledge_item(world, **fields) -> uuid.UUID:
    item = KnowledgeItem(
        organization_id=uuid.UUID(world.org_id),
        item_type="capability",
        title="Harbour works",
        content_fingerprint=uuid.uuid4().hex,
        **fields,
    )
    await _add(item)
    return item.id


async def _knowledge_item_source(world, document_id, chunk, other):
    await _knowledge_item(world, source_chunk_id=chunk)


async def _knowledge_item_document(world, document_id, chunk, other):
    await _knowledge_item(world, source_document_id=uuid.UUID(document_id))


async def _knowledge_item_chunk(world, document_id, chunk, other):
    item = await _knowledge_item(world)
    await _add(KnowledgeItemChunk(knowledge_item_id=item, chunk_id=chunk))


# case -> (builder, the counts it leaves). A requirement's own source is
# also one of its citations (RequirementRepository.create records both).
POINTER_CASES: dict[str, tuple[Builder, dict[str, int]]] = {
    "requirement_source": (
        _requirement_source,
        {"requirement_source": 1, "requirement_citation": 1},
    ),
    "requirement_citation": (_requirement_citation, {"requirement_citation": 1}),
    "submission_item_source": (_submission_item_source, {"submission_item_source": 1}),
    "submission_item_match": (_submission_item_match, {"submission_item_match": 1}),
    "role_source": (_role_source, {"role_source": 1}),
    "evidence": (_evidence, {"evidence": 1}),
    "pricing_finding": (_pricing_finding, {"pricing_finding": 1}),
    "cross_sheet_finding": (_cross_sheet_finding, {"pricing_finding": 1}),
    "knowledge_item_source": (_knowledge_item_source, {"knowledge_item_source": 1}),
    "knowledge_item_document": (_knowledge_item_document, {"knowledge_item_document": 1}),
    "knowledge_item_chunk": (_knowledge_item_chunk, {"knowledge_item_chunk": 1}),
}


async def test_a_document_nothing_rests_on_is_removed_with_its_file(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    content = _pdf("annex")
    document = _upload(client, world, "annex.pdf", content, kind="annexure")
    chunk = await _chunk(document["id"], "An annexure paragraph.")
    sheet = await _sheet(world.tender_id, document["id"])
    async with UnitOfWork() as uow:
        await uow.commercial.create_pricing_line_item(sheet, "B2", uuid.uuid4().hex)
        await uow.commit()
    async with get_session() as session:
        key = (await session.get(Document, uuid.UUID(document["id"]))).storage_key
    assert await storage.get(key) == content

    removed = _remove(client, world, document["id"], "proposal_writer")

    assert removed.status_code == 204, removed.text
    assert removed.content == b""
    gone = client.get(f"/documents/{document['id']}", headers=world.headers["admin"])
    assert gone.status_code == 404
    async with get_session() as session:
        assert await session.get(Document, uuid.UUID(document["id"])) is None
        assert await session.get(DocumentChunk, chunk) is None
        assert await session.get(PricingDocument, sheet) is None
        lines = await session.scalar(
            select(func.count())
            .select_from(PricingLineItem)
            .where(PricingLineItem.pricing_document_id == sheet)
        )
        row = (
            await session.execute(select(AuditEvent).where(AuditEvent.action == "document_remove"))
        ).scalar_one()
    assert lines == 0
    with pytest.raises(ClientError):
        await storage.get(key)
    assert (str(row.target_id), row.before) == (document["id"], {"doc_type": "annexure"})
    assert "annex.pdf" not in str(row.before) + str(row.after) + str(row.event_metadata)

    history = client.get(f"/tenders/{world.tender_id}/history", headers=world.headers["admin"])
    entries = [
        entry for entry in history.json()["entries"] if "document_removed" in entry["counts"]
    ]
    assert len(entries) == 1

    again = _remove(client, world, document["id"])
    assert again.status_code == 404


@pytest.mark.parametrize("case", sorted(POINTER_CASES))
async def test_each_kind_of_pointer_refuses_the_removal_with_its_count(
    client: TestClient, register_actor, add_member_with_role, case
):
    world = build_file_world(client, register_actor, add_member_with_role)
    document = _upload(client, world, "rfp.pdf", _pdf(case))
    other = _upload(client, world, "other.pdf", _pdf(f"other-{case}"))
    chunk = await _chunk(document["id"], "A paragraph.")
    other_chunk = await _chunk(other["id"], "Another paragraph.")
    build, used_by = POINTER_CASES[case]
    await build(world, document["id"], chunk, other_chunk)
    before = await _counts()

    refused = _remove(client, world, document["id"])

    assert refused.status_code == 409, refused.text
    error = refused.json()["error"]
    assert error["code"] == "DOCUMENT_IN_USE"
    assert error["details"] == {"used_by": used_by}
    assert await _counts() == before


async def test_a_file_another_version_still_names_is_kept(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    first = _upload(client, world, "rfp.pdf", _pdf("A"))
    second = _replace(client, world, first["id"], "rfp.pdf", _pdf("B"))
    third = _replace(client, world, second["id"], "rfp.pdf", _pdf("A"))
    async with get_session() as session:
        keys = {
            d.id: d.storage_key
            for d in (await session.execute(select(Document))).scalars()
            if str(d.id) in (first["id"], third["id"])
        }
    assert len(set(keys.values())) == 1, "the first and third share a stored file"

    assert _remove(client, world, third["id"]).status_code == 204

    assert await storage.get(next(iter(keys.values()))) == _pdf("A")
    listed = client.get(f"/tenders/{world.tender_id}/documents", headers=world.headers["admin"])
    assert [d["id"] for d in listed.json()] == [second["id"]]


async def test_removing_a_replacement_restores_the_version_it_replaced(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    first = _upload(client, world, "rfp.pdf", _pdf("v1"))
    chunk = await _chunk(first["id"], "The bidder shall hold a licence.")
    requirement = await _requirement(world.tender_id, chunk)
    note = await _chunk(first["id"], "A resolved finding's note.", synthetic=True)
    link = EvidenceLink(
        tender_id=uuid.UUID(world.tender_id),
        source_chunk_id=note,
        source_kind=DOCUMENT_EXCERPT,
        excerpt="A resolved finding's note.",
        verified=True,
        validity_status="valid",
        content_fingerprint=uuid.uuid4().hex,
    )
    await _add(link)

    second = _replace(client, world, first["id"], "rfp.pdf", _pdf("v2"))
    async with get_session() as session:
        marked = await session.get(Requirement, requirement)
        invalid = await session.get(EvidenceLink, link.id)
    assert marked.source_mark_reason == "replaced"
    assert (invalid.verified, invalid.validity_status) == (False, "invalid")
    version = await _version(world.tender_id)

    removed = _remove(client, world, second["id"])

    assert removed.status_code == 204, removed.text
    restored = client.get(f"/documents/{first['id']}", headers=world.headers["admin"]).json()
    assert (restored["is_current"], restored["superseded_at"]) == (True, None)
    assert restored["superseded_by_document_id"] is None
    listed = client.get(f"/tenders/{world.tender_id}/documents", headers=world.headers["admin"])
    assert [d["id"] for d in listed.json()] == [first["id"]]
    async with get_session() as session:
        cleared = await session.get(Requirement, requirement)
        valid = await session.get(EvidenceLink, link.id)
        row = (
            await session.execute(select(AuditEvent).where(AuditEvent.action == "document_remove"))
        ).scalar_one()
    assert (cleared.source_mark_reason, cleared.source_marked_at) == (None, None)
    assert (valid.verified, valid.validity_status) == (True, "valid")
    assert await _version(world.tender_id) == version + 1
    assert row.event_metadata == {
        "restored_document_id": first["id"],
        "requirements_cleared": 1,
        "links_set_valid": 1,
    }


async def test_the_restore_is_refused_when_the_old_bytes_are_another_document_now(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    first = _upload(client, world, "rfp.pdf", _pdf("v1"))
    second = _replace(client, world, first["id"], "rfp.pdf", _pdf("v2"))
    # The first file's bytes uploaded again: a new current document, since
    # the first version is superseded.
    again = _upload(client, world, "rfp-copy.pdf", _pdf("v1"))
    assert again["id"] not in (first["id"], second["id"])
    before = await _counts()

    refused = _remove(client, world, second["id"])

    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "DOCUMENT_DUPLICATE"
    assert refused.json()["error"]["details"] == {"document_id": again["id"]}
    assert await _counts() == before
    still = client.get(f"/documents/{first['id']}", headers=world.headers["admin"]).json()
    assert still["is_current"] is False
    assert still["superseded_by_document_id"] == second["id"]


async def test_a_replacement_something_rests_on_is_refused(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    first = _upload(client, world, "rfp.pdf", _pdf("v1"))
    second = _replace(client, world, first["id"], "rfp.pdf", _pdf("v2"))
    await _requirement(world.tender_id, await _chunk(second["id"], "A read paragraph."))

    refused = _remove(client, world, second["id"])

    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["details"] == {
        "used_by": {"requirement_source": 1, "requirement_citation": 1}
    }
    assert (
        client.get(f"/documents/{first['id']}", headers=world.headers["admin"]).json()["is_current"]
        is False
    )


async def test_the_other_refusals(client: TestClient, register_actor, add_member_with_role):
    world = build_file_world(client, register_actor, add_member_with_role)
    first = _upload(client, world, "rfp.pdf", _pdf("v1"))
    second = _replace(client, world, first["id"], "rfp.pdf", _pdf("v2"))
    before = await _counts()

    superseded = _remove(client, world, first["id"])
    assert superseded.status_code == 409, superseded.text
    assert superseded.json()["error"]["code"] == "DOCUMENT_SUPERSEDED"
    assert superseded.json()["error"]["details"] == {"current_document_id": second["id"]}

    resume = _upload(client, world, "cv.pdf", _pdf("cv"), kind="resume")
    before = await _counts()
    restricted = _remove(client, world, resume["id"], "proposal_writer")
    assert restricted.status_code == 403, restricted.text
    assert restricted.json()["error"]["details"] == {"restricted_to": "personal_details"}
    assert _remove(client, world, resume["id"], "talent_reviewer").status_code == 403
    assert _remove(client, world, str(uuid.uuid4())).status_code == 404
    assert await _counts() == before
