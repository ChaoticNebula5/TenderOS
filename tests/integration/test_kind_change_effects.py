"""PR 57: what a change of a document's kind does to the bid, at the service
and in the database. (The same change through the route, with its roles and
refusals, is tests/route/test_document_kind_change.py and
test_kind_change_route_effects.py.)

- Extraction's two queries read a document because its kind is on the
  positive list, and skip every other kind, one the code does not know
  included; readiness counts each skip.
- A kind set away from a source marks the document's live requirements and
  keeps them; set back, the marks go. A set-aside requirement is never
  marked.
- A person's confirm, edit or set aside clears a mark while the cause still
  holds, and a later change that begins nothing does not mark it again.
- A requirement that comes into the live set while the cause holds is
  marked: written late by an extraction, restored, or made by a split.
- The change and an extraction's persist take the same lock, so in either
  order a requirement written around the change ends up marked.

Real Postgres. Every value is fake.
"""

import asyncio
import json
import uuid

import pytest
import review_world
from _lock_waits import first_then_second, pause_once
from sqlalchemy import select, update
from tenderos_backend.core.document_kinds import DOCUMENT_KINDS, REQUIREMENT_SOURCES
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.models.requirement import Requirement
from tenderos_backend.db.repositories.documents import DocumentRepository
from tenderos_backend.db.repositories.requirements import RequirementRepository
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import readiness_wording
from tenderos_backend.domain.services import (
    document_service,
    readiness_service,
    requirement_service,
)
from tenderos_backend.domain.services.requirement_service import (
    RequirementDraft,
    persist_extraction_results,
)

pytestmark = pytest.mark.asyncio

UNKNOWN_KIND = "site_photographs"
NEEDS_REVIEW = "requirement_source_needs_review"


async def _document(
    world: dict, kind: str, filename: str, *, chunks: int = 1
) -> tuple[uuid.UUID, list[uuid.UUID]]:
    """A parsed bid document of `kind` with its own chunks."""
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type=kind,
            filename=filename,
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/octet-stream",
            file_size_bytes=10,
            tender_id=world["tender"],
        )
        chunk_ids = []
        for index in range(chunks):
            text = f"{filename} part {index}. The bidder shall comply."
            chunk = await uow.documents.create_chunk(
                document_id=document.id,
                chunk_index=index,
                chunk_text=text,
                normalized_text=text.lower(),
                content_hash=uuid.uuid4().hex,
            )
            chunk_ids.append(chunk.id)
        await uow.documents.update_parse_status(document.id, "parsed")
        await uow.commit()
        return document.id, chunk_ids


async def _requirement(world: dict, chunk_id: uuid.UUID, text: str) -> uuid.UUID:
    return await review_world.requirement({**world, "chunk": chunk_id}, text)


async def _set_kind(world: dict, document_id: uuid.UUID, kind: str) -> Document | None:
    return await document_service.set_document_kind(
        document_id, world["org"], world["actor"], kind, may_leave=lambda _kind: True
    )


async def _marks(*requirement_ids: uuid.UUID) -> list[str | None]:
    found = [await review_world.stored(requirement_id) for requirement_id in requirement_ids]
    for row in found:
        assert (row.source_marked_at is None) == (row.source_mark_reason is None)
    return [row.source_mark_reason for row in found]


async def _kind_row(document_id: uuid.UUID) -> AuditEvent:
    rows = [
        row
        for row in await review_world.audit_rows(document_id)
        if row.action == "document_kind_change"
    ]
    return rows[-1]


async def _review_blockers(tender_id: uuid.UUID) -> tuple[list[dict], dict[str, int]]:
    result = await readiness_service.evaluate_readiness(tender_id)
    return [b for b in result.blockers if b["category"] == NEEDS_REVIEW], result.counts


# --- the filter --------------------------------------------------------------


async def test_extraction_reads_a_document_because_its_kind_is_on_the_list():
    world = await review_world.bid()
    kinds = sorted(DOCUMENT_KINDS | {UNKNOWN_KIND})
    documents = {kind: await _document(world, kind, f"{kind}.pdf") for kind in kinds}

    async with UnitOfWork() as uow:
        listed = await uow.documents.list_chunks_for_tender(world["tender"])
        coverage = await uow.documents.extraction_coverage_for_tender(world["tender"])

    by_document = {document_id: kind for kind, (document_id, _chunks) in documents.items()}
    # review_world's own rfp.txt is read too; it is not one of these.
    read = {by_document[c.document_id] for c in listed if c.document_id in by_document}
    covered = {by_document[d] for d in coverage if d in by_document}
    assert read == set(REQUIREMENT_SOURCES)
    assert covered == set(REQUIREMENT_SOURCES)
    assert UNKNOWN_KIND not in read, "a kind the code does not know is never read"

    # Never silent: readiness counts every parsed document skipped by kind,
    # the unknown one included, and blocks on none of them.
    result = await readiness_service.evaluate_readiness(world["tender"])
    skipped = len(kinds) - len(REQUIREMENT_SOURCES)
    # The six kinds of the bidder's own, the nine of its company papers, and
    # the unknown one.
    assert skipped == 16
    assert result.counts["documents_skipped_by_kind"] == skipped
    not_read = {
        b["target_id"] for b in result.blockers if b["category"] == "document_not_extracted"
    }
    for kind, (document_id, _chunks) in documents.items():
        assert (str(document_id) in not_read) is (kind in REQUIREMENT_SOURCES), kind


# --- away, and back ----------------------------------------------------------


async def test_away_marks_the_documents_live_requirements_and_back_clears_them():
    world = await review_world.bid()
    annex, (first_chunk, second_chunk) = await _document(world, "annexure", "annex.docx", chunks=2)
    one = await _requirement(world, first_chunk, "The bidder shall provide a site plan.")
    two = await _requirement(world, second_chunk, "The bidder shall name a site lead.")
    set_aside = await _requirement(world, first_chunk, "The bidder shall list plant.")
    elsewhere = await review_world.requirement(world, "The bidder shall be solvent.")
    await requirement_service.patch_requirement(
        set_aside, world["org"], world["actor"], action="reject"
    )
    before = {r: await review_world.stored(r) for r in (one, two, set_aside, elsewhere)}
    version = await review_world.version(world["tender"])
    count = await review_world.requirement_count(world["tender"])

    changed = await _set_kind(world, annex, "bidder_document")
    assert changed is not None and changed.doc_type == "bidder_document"

    # The two live requirements on the document are marked, with one time.
    # The set-aside one is not, and neither is one on another document.
    assert await _marks(one, two, set_aside, elsewhere) == [
        "not_a_source",
        "not_a_source",
        None,
        None,
    ]
    after = {r: await review_world.stored(r) for r in (one, two, set_aside, elsewhere)}
    assert after[one].source_marked_at == after[two].source_marked_at
    # Kept, and not edited: no row is gone, nobody's review is undone, the
    # time of the last edit has not moved, and the graph's version neither.
    assert await review_world.requirement_count(world["tender"]) == count
    for requirement_id in before:
        assert after[requirement_id].updated_at == before[requirement_id].updated_at
        assert after[requirement_id].human_reviewed == before[requirement_id].human_reviewed
    assert await review_world.version(world["tender"]) == version

    row = await _kind_row(annex)
    assert (row.before, row.after) == ({"doc_type": "annexure"}, {"doc_type": "bidder_document"})
    assert row.event_metadata == {
        "requirements_marked": 2,
        "requirements_cleared": 0,
        "amount_unit_cleared": False,
        "older_versions_closed": 0,
    }

    # Readiness: one blocker for the document, not one per requirement.
    blockers, counts = await _review_blockers(world["tender"])
    assert counts["requirements_source_needs_review"] == 2
    assert len(blockers) == 1
    (blocker,) = blockers
    assert (blocker["target_type"], blocker["target_id"]) == ("document", str(annex))
    assert blocker["reason"] == "not_a_source"
    assert blocker["facts"] == {"requirement_count": 2, "document_kind": "bidder_document"}
    assert blocker["labels"] == {"file_name": "annex.docx"}
    assert readiness_wording.render(blocker).message == (
        "TenderOS took 2 requirements from 'annex.docx', which is one of your own documents. "
        "Requirements are not taken from that kind of file. Confirm, edit or set aside each one."
    )

    # Between two kinds that are both not sources: nothing begins, nothing
    # ends. The blocker's sentence follows the kind the document has now.
    assert (await _set_kind(world, annex, "resume")) is not None
    assert await _marks(one, two) == ["not_a_source", "not_a_source"]
    assert (await _kind_row(annex)).event_metadata["requirements_marked"] == 0
    (blocker,) = (await _review_blockers(world["tender"]))[0]
    assert blocker["facts"]["document_kind"] == "resume"
    assert "which is a resume." in readiness_wording.render(blocker).message

    # Back to a source: the marks go, and so does the blocker.
    assert (await _set_kind(world, annex, "annexure")) is not None
    assert await _marks(one, two, set_aside, elsewhere) == [None, None, None, None]
    assert (await _kind_row(annex)).event_metadata == {
        "requirements_marked": 0,
        "requirements_cleared": 2,
        "amount_unit_cleared": False,
        "older_versions_closed": 0,
    }
    blockers, counts = await _review_blockers(world["tender"])
    assert (blockers, counts["requirements_source_needs_review"]) == ([], 0)


async def test_one_requirement_reads_as_one():
    world = await review_world.bid()
    workbook, (chunk,) = await _document(world, "annexure", "list.xlsx")
    await _requirement(world, chunk, "The bidder shall price every line.")
    await _set_kind(world, workbook, "pricing_workbook")
    (blocker,) = (await _review_blockers(world["tender"]))[0]
    assert readiness_wording.render(blocker).message == (
        "TenderOS took 1 requirement from 'list.xlsx', which is a pricing workbook. "
        "Requirements are not taken from that kind of file. Confirm, edit or set it aside."
    )


@pytest.mark.parametrize("stored_kind", [UNKNOWN_KIND, "Site photographs, 2024!"])
async def test_a_kind_the_code_does_not_know_is_no_kind_in_the_blocker(stored_kind):
    """A stored kind is free text (the column has no check); a blocker's fact
    is a code that is hashed and served to every member. A document holding
    a kind the code does not know still holds the bid, in fixed words, and
    none of that text reaches the report. The second value is not even
    shaped like a code, which a blocker refuses outright."""
    world = await review_world.bid()
    document, (chunk,) = await _document(world, "annexure", "photos.pdf")
    requirement = await _requirement(world, chunk, "The bidder shall attach site photographs.")
    # No code writes such a kind, so the row is written directly; the
    # requirement is then settled as extraction settles one it has written.
    async with UnitOfWork() as uow:
        await uow.requirements.lock_tender_requirements(world["tender"])
        await uow.session.execute(
            update(Document).where(Document.id == document).values(doc_type=stored_kind)
        )
        settled = await requirement_service.settle_source_marks(
            uow, [requirement], newly_written=True
        )
        await uow.commit()
    assert settled.marked == 1

    result = await readiness_service.evaluate_readiness(world["tender"])
    (blocker,) = [b for b in result.blockers if b["category"] == NEEDS_REVIEW]
    assert blocker["facts"] == {"requirement_count": 1, "document_kind": None}
    assert readiness_wording.render(blocker).message == (
        "TenderOS took 1 requirement from 'photos.pdf', which is a document of a kind "
        "TenderOS does not know. Requirements are not taken from that kind of file. Confirm, "
        "edit or set it aside."
    )
    assert stored_kind not in json.dumps(result.blockers, default=str)


async def test_to_a_source_writes_no_mark_and_the_document_then_blocks_as_not_read():
    world = await review_world.bid()
    brochure, _chunks = await _document(world, "bidder_document", "brochure.pdf")

    before = await readiness_service.evaluate_readiness(world["tender"])
    assert before.counts["documents_skipped_by_kind"] == 1
    assert str(brochure) not in {
        b["target_id"] for b in before.blockers if b["category"] == "document_not_extracted"
    }

    await _set_kind(world, brochure, "annexure")

    # Its text has never been read, so the bid is held until the next
    # extraction reads it. Nothing is written to its chunks.
    after = await readiness_service.evaluate_readiness(world["tender"])
    assert after.counts["documents_skipped_by_kind"] == 0
    (blocker,) = [
        b
        for b in after.blockers
        if b["category"] == "document_not_extracted" and b["target_id"] == str(brochure)
    ]
    assert blocker["reason"] == "not_read"


# --- a person's clear --------------------------------------------------------


async def test_a_persons_review_clears_the_mark_and_a_change_that_begins_nothing_keeps_it_clear():
    world = await review_world.bid()
    annex, (chunk,) = await _document(world, "annexure", "annex.docx")
    confirmed = await _requirement(world, chunk, "The bidder shall provide a site plan.")
    edited = await _requirement(world, chunk, "The bidder shall name a site lead.")
    put_aside = await _requirement(world, chunk, "The bidder shall list plant.")
    left = await _requirement(world, chunk, "The bidder shall insure the works.")
    # Already confirmed once, before anything was marked.
    await requirement_service.patch_requirement(
        confirmed, world["org"], world["actor"], action="confirm"
    )
    confirms_before = len(await review_world.audit_rows(confirmed))
    # The same confirm again changes nothing and writes nothing (PR 55).
    await requirement_service.patch_requirement(
        confirmed, world["org"], world["actor"], action="confirm"
    )
    assert len(await review_world.audit_rows(confirmed)) == confirms_before

    await _set_kind(world, annex, "bidder_document")
    assert await _marks(confirmed, edited, put_aside, left) == ["not_a_source"] * 4

    # Confirm, edit, set aside: each clears its own requirement's mark while
    # the document is still not a source.
    await requirement_service.patch_requirement(
        confirmed, world["org"], world["actor"], action="confirm"
    )
    await requirement_service.patch_requirement(
        edited, world["org"], world["actor"], requirement_text="The bidder shall name a lead."
    )
    await requirement_service.patch_requirement(
        put_aside, world["org"], world["actor"], action="reject"
    )
    assert await _marks(confirmed, edited, put_aside, left) == [None, None, None, "not_a_source"]

    # The confirm of an already confirmed requirement changed something (the
    # mark), so it is recorded, with the mark going in before and after.
    rows = await review_world.audit_rows(confirmed)
    assert len(rows) == confirms_before + 1
    assert rows[-1].action == "requirement_confirm"
    assert rows[-1].before["source_mark_reason"] == "not_a_source"
    assert rows[-1].after["source_mark_reason"] is None

    # A change that begins nothing: the same kind again, and a move between
    # two kinds that are both not sources. Neither marks the reviewed ones
    # again; the one nobody reviewed stays marked.
    await _set_kind(world, annex, "bidder_document")
    await _set_kind(world, annex, "resume")
    assert await _marks(confirmed, edited, put_aside, left) == [None, None, None, "not_a_source"]
    blockers, counts = await _review_blockers(world["tender"])
    assert counts["requirements_source_needs_review"] == 1
    assert blockers[0]["facts"]["requirement_count"] == 1

    # Back and away again: a cause begins, so every live one is marked,
    # whatever was confirmed before. The set-aside one is not.
    await _set_kind(world, annex, "annexure")
    assert await _marks(confirmed, edited, put_aside, left) == [None] * 4
    await _set_kind(world, annex, "bidder_document")
    assert await _marks(confirmed, edited, put_aside, left) == [
        "not_a_source",
        "not_a_source",
        None,
        "not_a_source",
    ]


# --- rows that come into the live set while the cause holds -------------------


async def test_a_requirement_written_restored_or_split_while_the_cause_holds_is_marked():
    world = await review_world.bid()
    annex, (chunk,) = await _document(world, "annexure", "annex.docx")
    put_aside = await _requirement(world, chunk, "The bidder shall list plant.")
    to_split = await _requirement(world, chunk, "The bidder shall plan and insure the works.")
    await requirement_service.patch_requirement(
        put_aside, world["org"], world["actor"], action="reject"
    )
    await _set_kind(world, annex, "bidder_document")
    assert await _marks(put_aside, to_split) == [None, "not_a_source"]

    # Written late by an extraction that listed the document before its
    # kind changed.
    (late,) = await persist_extraction_results(
        world["tender"],
        [
            RequirementDraft(
                requirement_text="The bidder shall fence the site.",
                category="eligibility",
                mandatory=True,
                source_chunk_id=chunk,
                document_id=annex,
            )
        ],
    )
    assert late.source_mark_reason == "not_a_source", "what is returned is what is stored"
    assert await _marks(late.id) == ["not_a_source"]

    # Restored: nobody has looked at it with its source as it is now.
    restored = await requirement_service.patch_requirement(
        put_aside, world["org"], world["actor"], action="restore"
    )
    assert restored.source_mark_reason == "not_a_source"
    assert await _marks(put_aside) == ["not_a_source"]

    # A person confirms the one to be split, then splits it: the split does
    # not mark the first part again (it began nothing for that row), and the
    # new part, a new row on the same source, is marked.
    await requirement_service.patch_requirement(to_split, world["org"], world["actor"])
    assert await _marks(to_split) == [None]
    first, second = await requirement_service.split_requirement(
        to_split,
        [
            {"requirement_text": "The bidder shall plan the works."},
            {"requirement_text": "The bidder shall insure the works."},
        ],
        world["org"],
        world["actor"],
        expected_text="The bidder shall plan and insure the works.",
    )
    assert first.id == to_split
    assert await _marks(first.id, second.id) == [None, "not_a_source"]
    assert second.source_mark_reason == "not_a_source"

    # A marked requirement that is split keeps its mark: a split is not a
    # review of where the words came from.
    marked_first, marked_second = await requirement_service.split_requirement(
        late.id,
        [
            {"requirement_text": "The bidder shall fence the site."},
            {"requirement_text": "The bidder shall light the site."},
        ],
        world["org"],
        world["actor"],
        expected_text="The bidder shall fence the site.",
    )
    assert await _marks(marked_first.id, marked_second.id) == ["not_a_source", "not_a_source"]


async def test_a_merge_keeps_the_survivors_mark():
    world = await review_world.bid()
    annex, (chunk,) = await _document(world, "annexure", "annex.docx")
    kept = await _requirement(world, chunk, "The bidder shall provide a site plan.")
    merged_away = await _requirement(world, chunk, "The bidder shall provide a site layout.")
    await _set_kind(world, annex, "bidder_document")

    survivor = await requirement_service.merge_requirements(
        [kept, merged_away],
        "The bidder shall provide a site plan and layout.",
        "experience",
        True,
        world["org"],
        world["actor"],
    )
    assert survivor.id == kept
    assert await _marks(kept) == ["not_a_source"], "a merge is not a review of the source"


# --- the lock ----------------------------------------------------------------


def _late_draft(annex: uuid.UUID, chunk: uuid.UUID) -> RequirementDraft:
    return RequirementDraft(
        requirement_text="The bidder shall fence the site.",
        category="eligibility",
        mandatory=True,
        source_chunk_id=chunk,
        document_id=annex,
    )


async def _on_document(document_id: uuid.UUID) -> dict[str, str | None]:
    async with get_session() as session:
        result = await session.execute(
            select(Requirement.requirement_text, Requirement.source_mark_reason).where(
                Requirement.id.in_(
                    await RequirementRepository(session).ids_with_source_on_document(document_id)
                )
            )
        )
        return dict(result.all())


async def test_an_extraction_persisting_during_a_kind_change_waits_and_marks_its_row(
    monkeypatch,
):
    """The kind change is held after it has written the kind, before it
    commits. The extraction's persist waits for the bid's requirement-set
    lock, then writes its row against the document as it now is: marked."""
    world = await review_world.bid()
    annex, (chunk,) = await _document(world, "annexure", "annex.docx")
    reached, release = pause_once(monkeypatch, DocumentRepository, "set_kind", after=True)

    change, persisted, _waiting = await first_then_second(
        asyncio.create_task(_set_kind(world, annex, "bidder_document")),
        reached,
        release,
        lambda: persist_extraction_results(world["tender"], [_late_draft(annex, chunk)]),
        "the extraction did not wait for the kind change",
    )
    assert not isinstance(change, BaseException), change
    assert not isinstance(persisted, BaseException), persisted
    assert await _on_document(annex) == {"The bidder shall fence the site.": "not_a_source"}


async def test_a_kind_change_during_an_extractions_persist_waits_and_marks_its_row(monkeypatch):
    """The other order. The persist is held after writing its row, before
    it commits; the row is not marked, because the document is still an
    annexure. The kind change waits for the lock, then finds the committed
    row and marks it."""
    world = await review_world.bid()
    annex, (chunk,) = await _document(world, "annexure", "annex.docx")
    reached, release = pause_once(monkeypatch, RequirementRepository, "create", after=True)

    persisted, change, _waiting = await first_then_second(
        asyncio.create_task(
            persist_extraction_results(world["tender"], [_late_draft(annex, chunk)])
        ),
        reached,
        release,
        lambda: _set_kind(world, annex, "bidder_document"),
        "the kind change did not wait for the extraction",
    )
    assert not isinstance(persisted, BaseException), persisted
    assert not isinstance(change, BaseException), change
    assert await _on_document(annex) == {"The bidder shall fence the site.": "not_a_source"}
    assert (await _kind_row(annex)).event_metadata["requirements_marked"] == 1
