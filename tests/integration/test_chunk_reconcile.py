"""PR 57b: a re-parse keeps every chunk row, whatever the new parse holds.

Through the real ingestion job, against real Postgres and S3, with the
parser's output substituted (as test_chunk_origin.py does) so each parse
holds exactly the paragraphs a case needs, and a fixed vector in place of
the embedding model.

A bid document is parsed into A, B, C, D, E, F (pages 1 to 6). A
requirement's primary source is B, its citation C; a role's source is D; a
submission item's source is E; a resolved finding's note sits beside them on
a synthetic chunk with its evidence link. It is parsed again into X, C, A
and E-on-page-9: X is new, C and A swap places, B, D and F are gone, E only
moved. Then:

- the job completes, and every row that was pointed at still exists and
  every pointer names the same id;
- X, C, A, E are live at 0, 1, 2, 3, and E has its new page;
- B, D and F are retired with no vector, numbered after the live rows in
  the order they had;
- the note's chunk and link are as they were;
- the requirement on B is marked text_gone;
- extraction's list and coverage hold the four live chunks;
- no chunk is left at a negative index;
- a third parse equal to the second writes nothing;
- a fourth that brings B back revives the same row and clears the mark.

A library document's re-parse retires as well, so a bid's evidence link on
its chunk keeps it (before, the chunk was deleted and the link nulled; after
migration 060 the delete would be refused and the parse would fail).
"""

import uuid

import pytest
from sqlalchemy import select
from tenderos_backend.db.models.compliance import EvidenceLink
from tenderos_backend.db.models.document import (
    CHUNK_ORIGIN_SYNTHETIC,
    DocumentChunk,
    DocumentIngestionRun,
)
from tenderos_backend.db.models.requirement import RequirementCitation, SubmissionItem
from tenderos_backend.db.models.talent import RoleRequirement
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import auth_service, document_service
from tenderos_backend.ingestion.chunk import ChunkDraft, content_hash_for, normalize_text
from tenderos_worker.jobs import ingestion as ingestion_job
from tenderos_worker.jobs.ingestion import PARSER_VERSION, parse_and_embed_document

pytestmark = pytest.mark.asyncio

VECTOR = [0.25] * 384

TEXT = {
    "A": "Bidders must submit a signed covering letter.",
    "B": "The bid security is two per cent of the bid value.",
    "C": "Bids are valid for one hundred and eighty days.",
    "D": "The project manager holds a PMP certification.",
    "E": "A site visit is held on the tenth of the month.",
    "F": "Late bids are returned unopened.",
    "X": "The bidder's annual turnover exceeds five crore rupees.",
}


def _draft(name: str, page: int) -> ChunkDraft:
    normalized = normalize_text(TEXT[name])
    return ChunkDraft(
        chunk_text=TEXT[name],
        normalized_text=normalized,
        content_hash=content_hash_for(normalized, page),
        page_num=page,
        sheet_name=None,
        cell_range=None,
        heading_path=[],
        token_count=len(normalized.split()),
    )


FIRST = [_draft(name, page) for page, name in enumerate("ABCDEF", start=1)]
SECOND = [_draft("X", 1), _draft("C", 3), _draft("A", 1), _draft("E", 9)]
FOURTH = [_draft("X", 1), _draft("B", 2), _draft("C", 3), _draft("A", 1), _draft("E", 9)]


@pytest.fixture
def parser(monkeypatch):
    """Each parse returns the drafts the test sets, with a fixed vector."""
    current: dict[str, list[ChunkDraft]] = {"drafts": FIRST}

    async def fixed_embed(texts):
        return [VECTOR for _ in texts]

    monkeypatch.setattr(ingestion_job, "_extract_blocks", lambda filename, content: ([], 1, None))
    monkeypatch.setattr(ingestion_job, "build_chunks", lambda blocks: list(current["drafts"]))
    monkeypatch.setattr(ingestion_job, "embed_texts", fixed_embed)
    return current


async def _org_user_tender() -> tuple[uuid.UUID, uuid.UUID, uuid.UUID]:
    registered = await auth_service.register(
        email=f"{uuid.uuid4().hex}@example.com",
        password=uuid.uuid4().hex,
        organization_name=f"Reconcile {uuid.uuid4().hex[:8]}",
        display_name="Test User",
    )
    org_id, user_id = registered.organization.id, registered.user.id
    async with get_session() as session:
        tender = Tender(organization_id=org_id, name="Reconcile Tender")
        session.add(tender)
        await session.commit()
        return org_id, user_id, tender.id


async def _parse_again(document_id: uuid.UUID) -> None:
    """A deliberate re-parse: the completed run reopened, then the job."""
    async with UnitOfWork() as uow:
        await uow.documents.reopen_completed_ingestion_runs(document_id)
        await uow.commit()
    await parse_and_embed_document(str(document_id))


async def _chunks(document_id: uuid.UUID) -> dict[str, DocumentChunk]:
    """Every chunk of the document, by the paragraph it holds (the note by
    "note")."""
    async with get_session() as session:
        rows = (
            (
                await session.execute(
                    select(DocumentChunk).where(DocumentChunk.document_id == document_id)
                )
            )
            .scalars()
            .all()
        )
    named = {}
    for row in rows:
        if row.origin == CHUNK_ORIGIN_SYNTHETIC:
            named["note"] = row
            continue
        named[next(name for name, text in TEXT.items() if text == row.chunk_text)] = row
    return named


def _snapshot(chunks: dict[str, DocumentChunk]) -> dict[str, tuple]:
    return {
        name: (
            chunk.id,
            chunk.chunk_index,
            chunk.content_hash,
            chunk.page_num,
            chunk.retired_at,
            chunk.embedding is None,
        )
        for name, chunk in chunks.items()
    }


async def _bid_world():
    org_id, user_id, tender_id = await _org_user_tender()
    document, _ = await document_service.create_document(
        tender_id=tender_id,
        organization_id=org_id,
        actor_user_id=user_id,
        filename="rfp.pdf",
        content=uuid.uuid4().bytes,
        mime_type="application/pdf",
    )
    await parse_and_embed_document(str(document.id))
    chunks = await _chunks(document.id)
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.create(
            tender_id=tender_id,
            display_code="ELIG-001",
            requirement_text=TEXT["B"],
            normalized_text=normalize_text(TEXT["B"]),
            category="eligibility",
            mandatory=True,
            source_chunk_id=chunks["B"].id,
            content_fingerprint=uuid.uuid4().hex,
        )
        uow.session.add(RequirementCitation(requirement_id=requirement.id, chunk_id=chunks["C"].id))
        role = RoleRequirement(
            tender_id=tender_id,
            role_name="Project Manager",
            source_chunk_id=chunks["D"].id,
            content_fingerprint=uuid.uuid4().hex,
        )
        item = SubmissionItem(
            tender_id=tender_id,
            name="Site visit certificate",
            source_chunk_id=chunks["E"].id,
            content_fingerprint=uuid.uuid4().hex,
        )
        uow.session.add_all([role, item])
        note = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=await uow.documents.next_synthetic_chunk_index(document.id),
            chunk_text="A resolved finding's note.",
            normalized_text="A resolved finding's note.",
            content_hash=uuid.uuid4().hex,
            origin=CHUNK_ORIGIN_SYNTHETIC,
        )
        link = EvidenceLink(
            tender_id=tender_id,
            source_chunk_id=note.id,
            source_kind="document_excerpt",
            excerpt="A resolved finding's note.",
            verified=True,
            validity_status="valid",
            content_fingerprint=uuid.uuid4().hex,
        )
        uow.session.add(link)
        await uow.commit()
    return {
        "org": org_id,
        "tender": tender_id,
        "document": document.id,
        "requirement": requirement.id,
        "role": role.id,
        "item": item.id,
        "link": link.id,
        "note_index": note.chunk_index,
    }


async def _pointers(world) -> dict[str, uuid.UUID | None]:
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.get(world["requirement"])
        citations = (
            (
                await uow.session.execute(
                    select(RequirementCitation.chunk_id).where(
                        RequirementCitation.requirement_id == world["requirement"]
                    )
                )
            )
            .scalars()
            .all()
        )
        role = await uow.session.get(RoleRequirement, world["role"])
        item = await uow.session.get(SubmissionItem, world["item"])
        link = await uow.session.get(EvidenceLink, world["link"])
        return {
            "requirement": requirement.source_chunk_id,
            "citation": sorted(citations),
            "role": role.source_chunk_id,
            "item": item.source_chunk_id,
            "link": link.source_chunk_id,
            "mark": requirement.source_mark_reason,
            "link_values": (link.verified, link.validity_status),
        }


async def test_a_reparse_retires_what_it_no_longer_produces_and_keeps_every_pointer(parser):
    world = await _bid_world()
    before = await _chunks(world["document"])
    pointers_before = await _pointers(world)
    assert pointers_before["mark"] is None

    parser["drafts"] = SECOND
    await _parse_again(world["document"])

    async with UnitOfWork() as uow:
        document = await uow.documents.get(world["document"])
        run = await uow.documents.get_ingestion_run(world["document"], PARSER_VERSION)
        extraction = await uow.documents.list_chunks_for_tender(world["tender"])
        coverage = await uow.documents.extraction_coverage_for_tender(world["tender"])
    assert document.parse_status == "parsed" and run.status == "completed"

    after = await _chunks(world["document"])
    # Every row that existed still does, under the same id.
    assert {name: chunk.id for name, chunk in before.items()} == {
        name: after[name].id for name in before
    }
    # The pointers name the same rows; only the mark moved.
    pointers_after = await _pointers(world)
    assert {k: v for k, v in pointers_after.items() if k != "mark"} == {
        k: v for k, v in pointers_before.items() if k != "mark"
    }
    assert pointers_after["mark"] == "text_gone"

    live = {name: chunk for name, chunk in after.items() if name != "note" and not chunk.retired_at}
    retired = {name: chunk for name, chunk in after.items() if chunk.retired_at is not None}
    assert {name: chunk.chunk_index for name, chunk in live.items()} == {
        "X": 0,
        "C": 1,
        "A": 2,
        "E": 3,
    }
    assert after["E"].page_num == 9 and after["E"].content_hash == SECOND[3].content_hash
    assert all(chunk.embedding is not None for chunk in live.values())
    # Retired after the live ones, in the order they had (B, D, F), with no vector.
    assert {name: chunk.chunk_index for name, chunk in retired.items()} == {"B": 4, "D": 5, "F": 6}
    assert all(chunk.embedding is None for chunk in retired.values())
    # The note is not the parser's: untouched.
    assert after["note"].retired_at is None
    assert after["note"].chunk_index == world["note_index"]
    assert after["note"].embedding is None and before["note"].embedding is None
    # No chunk is left parked.
    assert all(chunk.chunk_index >= 0 for chunk in after.values())

    assert [chunk.id for chunk in extraction] == [live[n].id for n in ("X", "C", "A", "E")]
    assert coverage == {world["document"]: (4, 4)}

    # A third parse equal to the second writes nothing.
    snapshot = _snapshot(after)
    await _parse_again(world["document"])
    assert _snapshot(await _chunks(world["document"])) == snapshot
    assert (await _pointers(world))["mark"] == "text_gone"

    # A fourth brings B back: the same row, its vector, and the mark ends.
    parser["drafts"] = FOURTH
    await _parse_again(world["document"])
    fourth = await _chunks(world["document"])
    assert fourth["B"].id == before["B"].id
    assert fourth["B"].retired_at is None and fourth["B"].embedding is not None
    assert {name: chunk.chunk_index for name, chunk in fourth.items() if name not in ("note",)} == {
        "X": 0,
        "B": 1,
        "C": 2,
        "A": 3,
        "E": 4,
        "D": 5,
        "F": 6,
    }
    assert (await _pointers(world))["mark"] is None


async def test_a_library_documents_reparse_retires_and_a_bids_link_keeps_its_chunk(parser):
    org_id, user_id, tender_id = await _org_user_tender()
    document, _ = await document_service.create_document(
        tender_id=None,
        organization_id=org_id,
        actor_user_id=user_id,
        filename="capability.pdf",
        content=uuid.uuid4().bytes,
        mime_type="application/pdf",
        side="company",
        doc_type="capability_statement",
    )
    await parse_and_embed_document(str(document.id))
    chunks = await _chunks(document.id)
    async with UnitOfWork() as uow:
        link = EvidenceLink(
            tender_id=tender_id,
            source_chunk_id=chunks["F"].id,
            source_kind="capability",
            excerpt=TEXT["F"],
            verified=True,
            validity_status="valid",
            content_fingerprint=uuid.uuid4().hex,
        )
        uow.session.add(link)
        await uow.commit()

    parser["drafts"] = SECOND
    await _parse_again(document.id)

    async with UnitOfWork() as uow:
        refreshed = await uow.documents.get(document.id)
        kept = await uow.session.get(EvidenceLink, link.id)
        live = await uow.documents.list_chunks_for_document(document.id)
    after = await _chunks(document.id)
    assert refreshed.parse_status == "parsed"
    assert kept.source_chunk_id == chunks["F"].id
    assert after["F"].retired_at is not None and after["F"].embedding is None
    # The imports read live chunks only.
    assert [chunk.chunk_text for chunk in live] == [TEXT[n] for n in ("X", "C", "A", "E")]


async def test_a_failed_parse_leaves_the_chunks_and_retires_nothing(parser, monkeypatch):
    world = await _bid_world()
    before = _snapshot(await _chunks(world["document"]))

    async def broken_embed(texts):
        raise RuntimeError("embedding model")

    monkeypatch.setattr(ingestion_job, "embed_texts", broken_embed)
    parser["drafts"] = SECOND
    with pytest.raises(RuntimeError, match="embedding model"):
        await _parse_again(world["document"])

    assert _snapshot(await _chunks(world["document"])) == before
    async with get_session() as session:
        run = (
            await session.execute(
                select(DocumentIngestionRun).where(
                    DocumentIngestionRun.document_id == world["document"]
                )
            )
        ).scalar_one()
    assert run.status == "failed" and run.error_code == "INTERNAL_ERROR"
