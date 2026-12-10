"""PR 58 (D16): drafting's context offers no requirement whose source is
marked, whatever the reason, and offers it again once a person confirms it.

The live eval of 10 Dec found a bid's Commercial Summary stating line-item
prices, and choosing one of two conflicting Site Survey prices (8500 and
8000 USD). Both came from requirements read out of the bidder's own pricing
workbook before PR 47b; migration 059 marked every one of them
`not_a_source`. A marked requirement's source is in a state no person has
looked at since, so drafting leaves it out, with its entry's evidence.

Drafting's only: the compliance entry stays listed and approved, and
readiness still counts the mark. Real Postgres; the mark is written by the
real kind change and cleared by the real confirm in the first test. The
second writes each reason straight to the row, because the filter, not the
writers, is under test there. Every value is fake.
"""

import uuid

import pytest
import review_world
from sqlalchemy import func, update
from tenderos_backend.db.models.requirement import SOURCE_MARK_REASONS, Requirement
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    document_service,
    proposal_service,
    readiness_service,
    requirement_service,
)
from tenderos_backend.domain.services.proposal_service import PreparedFact

pytestmark = pytest.mark.asyncio

_COMMERCIAL = next(t for t in proposal_service.SECTION_TEMPLATES if t.name == "Commercial Summary")
_TERM = "All prices quoted shall be inclusive of applicable duties and denominated in USD."
_TERM_EVIDENCE = "Our standard price list is quoted in USD inclusive of duties."
_LINE_ITEM = "The bidder must provide a Site Survey for 1 unit at a cost of 8500 USD."
_LINE_ITEM_EVIDENCE = "Site survey priced at 8500 USD in our schedule."

_TERM_ONLY = [
    ("requirement_1", "requirement", _TERM),
    ("evidence_1", "evidence", _TERM_EVIDENCE),
]


async def _schedule_chunk(world: dict[str, uuid.UUID]) -> tuple[uuid.UUID, uuid.UUID]:
    """A parsed annexure (a kind extraction reads) with one chunk holding the
    line item. Returns the document's id and the chunk's."""
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="annexure",
            filename="schedule.docx",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/octet-stream",
            file_size_bytes=10,
            tender_id=world["tender"],
        )
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text=_LINE_ITEM,
            normalized_text=_LINE_ITEM.lower(),
            content_hash=uuid.uuid4().hex,
        )
        await uow.documents.update_parse_status(document.id, "parsed")
        await uow.commit()
        return document.id, chunk.id


async def _approved_commercial(
    world: dict[str, uuid.UUID], chunk_id: uuid.UUID, text: str, evidence: str
) -> uuid.UUID:
    """A commercial requirement read from `chunk_id`, its compliance entry
    approved, with one valid document excerpt as its evidence."""
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.create(
            tender_id=world["tender"],
            display_code=f"COM-{uuid.uuid4().hex[:6]}",
            requirement_text=text,
            normalized_text=text.lower(),
            category="commercial",
            mandatory=True,
            source_chunk_id=chunk_id,
            content_fingerprint=uuid.uuid4().hex,
        )
        entry = await uow.compliance.create_compliance_entry(
            requirement_id=requirement.id, status="fully_compliant"
        )
        await uow.compliance.update_compliance_entry(entry.id, human_approved=True)
        link = await uow.compliance.create_evidence_link(
            tender_id=world["tender"],
            source_kind="document_excerpt",
            content_fingerprint=uuid.uuid4().hex,
            source_chunk_id=chunk_id,
            excerpt=evidence,
            verified=True,
            validity_status="valid",
        )
        await uow.compliance.link_evidence(entry.id, link.id)
        await uow.commit()
        return requirement.id


async def _offered(tender_id: uuid.UUID) -> list[PreparedFact]:
    async with UnitOfWork() as uow:
        return await proposal_service._build_grounded_context(uow, tender_id, _COMMERCIAL)


def _as_rows(facts: list[PreparedFact]) -> list[tuple[str, str, str]]:
    return [(f.label, f.kind, f.excerpt) for f in facts]


def _both_offered(facts: list[PreparedFact]) -> bool:
    """Both entries, each with its evidence, labels without a gap. Compared
    as sets: the builder takes entries in display-code order (D17), and the
    codes here are random."""
    return {(f.kind, f.excerpt) for f in facts} == {
        ("requirement", _TERM),
        ("evidence", _TERM_EVIDENCE),
        ("requirement", _LINE_ITEM),
        ("evidence", _LINE_ITEM_EVIDENCE),
    } and {f.label for f in facts} == {
        "requirement_1",
        "requirement_2",
        "evidence_1",
        "evidence_2",
    }


async def test_a_marked_requirement_is_not_offered_and_comes_back_once_confirmed():
    world = await review_world.bid()
    term = await _approved_commercial(world, world["chunk"], _TERM, _TERM_EVIDENCE)
    schedule, chunk = await _schedule_chunk(world)
    line_item = await _approved_commercial(world, chunk, _LINE_ITEM, _LINE_ITEM_EVIDENCE)
    assert _both_offered(await _offered(world["tender"])), "unmarked, both are offered"

    # The schedule is given a kind extraction does not read: the real writer
    # marks the requirement read from it, and only that one.
    changed = await document_service.set_document_kind(
        schedule, world["org"], world["actor"], "bidder_document", may_leave=lambda _kind: True
    )
    assert changed is not None
    assert (await review_world.stored(line_item)).source_mark_reason == "not_a_source"
    assert (await review_world.stored(term)).source_mark_reason is None

    # Neither the marked requirement nor its entry's evidence is offered,
    # and the labels run on without a gap.
    assert _as_rows(await _offered(world["tender"])) == _TERM_ONLY

    # Drafting's only: the entry is still listed and approved, and readiness
    # still counts the mark.
    async with UnitOfWork() as uow:
        entries = await uow.compliance.list_compliance_entries_for_tender(world["tender"])
    assert {e.requirement_id for e in entries if e.human_approved} == {term, line_item}
    readiness = await readiness_service.evaluate_readiness(world["tender"])
    assert readiness.counts["requirements_source_needs_review"] == 1

    # A person's confirm clears the mark, while the schedule is still not a
    # source, and the requirement is offered again with its evidence.
    await requirement_service.patch_requirement(
        line_item, world["org"], world["actor"], action="confirm"
    )
    assert (await review_world.stored(line_item)).source_mark_reason is None
    assert _both_offered(await _offered(world["tender"]))


@pytest.mark.parametrize("reason", SOURCE_MARK_REASONS)
async def test_a_requirement_marked_for_any_reason_is_not_offered(reason):
    world = await review_world.bid()
    await _approved_commercial(world, world["chunk"], _TERM, _TERM_EVIDENCE)
    line_item = await _approved_commercial(world, world["chunk"], _LINE_ITEM, _LINE_ITEM_EVIDENCE)
    async with get_session() as session:
        await session.execute(
            update(Requirement)
            .where(Requirement.id == line_item)
            .values(source_marked_at=func.now(), source_mark_reason=reason)
        )
        await session.commit()

    assert _as_rows(await _offered(world["tender"])) == _TERM_ONLY
