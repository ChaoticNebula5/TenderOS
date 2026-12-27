"""PR 57b: what a replace does to everything that points at the version it
replaces, and how the next extraction adopts what it finds again.

Through document_service.replace_document (the route's service) and the
real ingestion job with the parser's output substituted. A bid's RFP is
parsed into A to F. On it: a requirement whose primary source is B with a
citation on C, a submission item matched to the document, a resolved
pricing note's evidence link (no knowledge item) on a synthetic chunk, and
a library item's evidence link on chunk D. Then a replace:

- nothing that points at the old version is moved: every pointer names the
  same row;
- the requirement is marked `replaced`, and its citations are served with
  document_superseded;
- the note's link is set invalid and unverified, and the state version
  moves once; the library item's link is as it was;
- the submission item goes to review, with its own history row;
- one document_replace row, with counts only.

Adoption (the fourth rule): a requirement on the old version with the
draft's words is kept by the next extraction's persist, takes the new chunk
as its source, and its mark ends. A row with the same words on an unrelated
document, and a set-aside row, are not adopted.
"""

import uuid
from datetime import UTC, datetime

import pytest
import review_world
from document_versions import (
    TEXT,
    chunks,
    drafts,
    install_parser,
    parse,
    parsed_document,
    replace,
)
from sqlalchemy import select
from tenderos_api.redaction import text_access
from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.compliance import DOCUMENT_EXCERPT, EvidenceLink
from tenderos_backend.db.models.document import CHUNK_ORIGIN_SYNTHETIC
from tenderos_backend.db.models.knowledge import KnowledgeItem
from tenderos_backend.db.models.requirement import (
    Requirement,
    RequirementCitation,
    RequirementKey,
    SubmissionItem,
)
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import readiness_service, requirement_service
from tenderos_backend.domain.services.requirement_service import RequirementDraft
from tenderos_backend.ingestion.chunk import normalize_text

pytestmark = pytest.mark.asyncio


async def _requirement(
    world, chunk_id: uuid.UUID, text: str, *, cite: uuid.UUID | None = None
) -> uuid.UUID:
    async with UnitOfWork() as uow:
        created = await uow.requirements.create(
            tender_id=world["tender"],
            display_code=f"ELIG-{uuid.uuid4().hex[:6]}",
            requirement_text=text,
            normalized_text=normalize_text(text),
            category="eligibility",
            mandatory=True,
            source_chunk_id=chunk_id,
            content_fingerprint=uuid.uuid4().hex,
        )
        if cite is not None:
            uow.session.add(RequirementCitation(requirement_id=created.id, chunk_id=cite))
        await uow.commit()
        return created.id


async def _world(monkeypatch):
    install_parser(monkeypatch)
    world = await review_world.bid()
    rfp = await parsed_document(world, "v1")
    parts = await chunks(rfp)
    requirement = await _requirement(world, parts["B"].id, TEXT["B"], cite=parts["C"].id)
    async with UnitOfWork() as uow:
        note = await uow.documents.create_chunk(
            document_id=rfp,
            chunk_index=await uow.documents.next_synthetic_chunk_index(rfp),
            chunk_text="A resolved finding's note.",
            normalized_text="A resolved finding's note.",
            content_hash=uuid.uuid4().hex,
            origin=CHUNK_ORIGIN_SYNTHETIC,
        )
        note_link = EvidenceLink(
            tender_id=world["tender"],
            source_chunk_id=note.id,
            source_kind=DOCUMENT_EXCERPT,
            excerpt="A resolved finding's note.",
            verified=True,
            validity_status="valid",
            content_fingerprint=uuid.uuid4().hex,
        )
        item = KnowledgeItem(
            organization_id=world["org"],
            item_type="capability",
            title="Harbour works",
            content_fingerprint=uuid.uuid4().hex,
        )
        uow.session.add(item)
        await uow.session.flush()
        item_link = EvidenceLink(
            tender_id=world["tender"],
            knowledge_item_id=item.id,
            source_chunk_id=parts["D"].id,
            source_kind="capability",
            excerpt=TEXT["D"],
            verified=True,
            validity_status="valid",
            content_fingerprint=uuid.uuid4().hex,
        )
        submission = SubmissionItem(
            tender_id=world["tender"],
            name="Signed covering letter",
            matched_document_id=rfp,
            status="present",
            content_fingerprint=uuid.uuid4().hex,
        )
        uow.session.add_all([note_link, item_link, submission])
        await uow.commit()
    return {
        **world,
        "rfp": rfp,
        "requirement": requirement,
        "note_link": note_link.id,
        "item_link": item_link.id,
        "submission": submission.id,
    }


async def _links(world) -> dict[str, tuple]:
    async with get_session() as session:
        found = {}
        for name in ("note_link", "item_link"):
            link = await session.get(EvidenceLink, world[name])
            found[name] = (link.source_chunk_id, link.verified, link.validity_status)
        return found


async def test_a_replace_flags_each_pointer_where_it_is_and_moves_none(monkeypatch):
    world = await _world(monkeypatch)
    parts = await chunks(world["rfp"])
    links_before = await _links(world)
    version_before = await review_world.version(world["tender"])

    replacement, is_new = await replace(world, world["rfp"], "v2")

    assert is_new and replacement.version == 2
    assert replacement.supersedes_document_id == world["rfp"]
    # The requirement: same source and citations, marked replaced.
    requirement = await review_world.stored(world["requirement"])
    assert requirement.source_chunk_id == parts["B"].id
    assert requirement.source_mark_reason == "replaced"
    assert requirement.source_marked_at is not None
    async with UnitOfWork() as uow:
        cited = await uow.documents.cited_chunks(
            [parts["B"].id, parts["C"].id], access=text_access(Role.ADMIN), with_text=False
        )
    assert all(row.document_superseded for row in cited.values()), cited
    assert not any(row.no_longer_in_file for row in cited.values())
    # The note's link is judged invalid now; the library item's is not
    # touched; neither moved.
    links_after = await _links(world)
    assert links_after["note_link"] == (links_before["note_link"][0], False, "invalid")
    assert links_after["item_link"] == links_before["item_link"]
    assert await review_world.version(world["tender"]) == version_before + 1
    # The submission item goes to review, still matched to the old version.
    async with get_session() as session:
        submission = await session.get(SubmissionItem, world["submission"])
        rows = (
            (
                await session.execute(
                    select(AuditEvent).where(
                        AuditEvent.target_id.in_([world["submission"], replacement.id])
                    )
                )
            )
            .scalars()
            .all()
        )
    assert (submission.status, submission.matched_document_id) == ("needs_review", world["rfp"])
    by_action = {row.action: row for row in rows}
    assert by_action["submission_item_status_change"].after == {
        "status": "needs_review",
        "matched_document_id": str(world["rfp"]),
    }
    assert by_action["document_replace"].event_metadata == {
        "requirements_marked": 1,
        "links_set_invalid": 1,
        "submission_items_to_review": 1,
        "older_versions_closed": 0,
    }
    assert by_action["document_replace"].before is None
    # Readiness blocks on the replaced document's requirement, labelled
    # from the old row.
    readiness = await readiness_service.evaluate_readiness(world["tender"])
    (blocker,) = [
        b for b in readiness.blockers if b["category"] == "requirement_source_needs_review"
    ]
    assert (blocker["reason"], blocker["target_id"]) == ("replaced", str(world["rfp"]))
    assert blocker["labels"] == {"file_name": "rfp.pdf"}


async def test_the_next_extraction_adopts_a_requirement_it_finds_again_word_for_word(
    monkeypatch,
):
    world = await _world(monkeypatch)
    old = await chunks(world["rfp"])
    # A person confirmed it before the replace: their flags are kept.
    async with UnitOfWork() as uow:
        row = await uow.session.get(Requirement, world["requirement"])
        row.human_reviewed = True
        row.category = "commercial"
        await uow.commit()
    # A row with the same words on an unrelated document, and one set aside
    # on the old version: neither is adopted.
    other = await parsed_document(world, "unrelated", filename="annex.pdf")
    unrelated = await _requirement(world, (await chunks(other))["B"].id, TEXT["B"])
    set_aside = await _requirement(world, old["A"].id, TEXT["A"])
    async with UnitOfWork() as uow:
        row = await uow.session.get(Requirement, set_aside)
        row.rejected_at = datetime.now(UTC)
        await uow.commit()

    replacement, _ = await replace(world, world["rfp"], "v2")
    await parse(replacement.id)
    new = await chunks(replacement.id)

    persisted = await requirement_service.persist_extraction_results(
        world["tender"],
        [
            RequirementDraft(
                requirement_text=TEXT["B"],
                category="eligibility",
                mandatory=True,
                source_chunk_id=new["B"].id,
                document_id=replacement.id,
            ),
            RequirementDraft(
                requirement_text=TEXT["A"],
                category="eligibility",
                mandatory=True,
                source_chunk_id=new["A"].id,
                document_id=replacement.id,
            ),
        ],
    )

    adopted = await review_world.stored(world["requirement"])
    assert adopted.source_chunk_id == new["B"].id
    assert (adopted.source_mark_reason, adopted.source_marked_at) == (None, None)
    assert adopted.human_reviewed and adopted.category == "commercial"
    async with get_session() as session:
        citations = set(
            (
                await session.execute(
                    select(RequirementCitation.chunk_id).where(
                        RequirementCitation.requirement_id == world["requirement"]
                    )
                )
            )
            .scalars()
            .all()
        )
        keys = (
            (
                await session.execute(
                    select(RequirementKey).where(
                        RequirementKey.requirement_id == world["requirement"]
                    )
                )
            )
            .scalars()
            .all()
        )
    # Its old citations (its first source among them) are kept beside the
    # new one.
    assert citations == {old["B"].id, old["C"].id, new["B"].id}
    assert len(keys) >= 1
    # The other two are left: the unrelated row keeps its source, the set
    # aside row is not brought back, and A is a new requirement.
    assert (await review_world.stored(unrelated)).source_chunk_id != new["B"].id
    assert (await review_world.stored(set_aside)).source_chunk_id == old["A"].id
    ids = [r.id for r in persisted]
    assert ids[0] == world["requirement"] and ids[1] not in {set_aside, unrelated}
    assert (await review_world.stored(ids[1])).source_chunk_id == new["A"].id


async def test_adoption_asks_where_the_source_is_now_and_nothing_else(monkeypatch):
    """Each condition deciding alone. A row with the draft's words whose
    only source is an unrelated document is not adopted, though no other
    row has those words. A row read from the old version is adopted though
    its mark is clear: a person confirmed it after the replace, and the
    rule reads the source's state, not the stored reason."""
    world = await _world(monkeypatch)
    old = await chunks(world["rfp"])
    other = await parsed_document(world, "unrelated", filename="annex.pdf")
    elsewhere_chunk = (await chunks(other))["C"].id
    elsewhere = await _requirement(world, elsewhere_chunk, TEXT["C"])
    confirmed = await _requirement(world, old["D"].id, TEXT["D"])
    # Reviewed, so neither is held to the draft's category or mandatory flag.
    async with UnitOfWork() as uow:
        (await uow.session.get(Requirement, elsewhere)).human_reviewed = True
        await uow.commit()

    replacement, _ = await replace(world, world["rfp"], "v2")
    assert (await review_world.stored(confirmed)).source_mark_reason == "replaced"
    await requirement_service.patch_requirement(
        confirmed, world["org"], world["actor"], action="confirm"
    )
    assert (await review_world.stored(confirmed)).source_mark_reason is None
    await parse(replacement.id)
    new = await chunks(replacement.id)

    from_c, from_d = await requirement_service.persist_extraction_results(
        world["tender"],
        [
            RequirementDraft(
                requirement_text=TEXT[name],
                category="eligibility",
                mandatory=True,
                source_chunk_id=new[name].id,
                document_id=replacement.id,
            )
            for name in "CD"
        ],
    )

    assert from_c.id != elsewhere, "a row on an unrelated document was adopted"
    assert (await review_world.stored(elsewhere)).source_chunk_id == elsewhere_chunk
    assert from_d.id == confirmed, "a confirmed row on the old version was not adopted"
    assert (await review_world.stored(confirmed)).source_chunk_id == new["D"].id


async def test_an_unreviewed_row_must_agree_on_its_flags_to_be_adopted(monkeypatch):
    world = await _world(monkeypatch)
    replacement, _ = await replace(world, world["rfp"], "v2")
    await parse(replacement.id)
    new = await chunks(replacement.id)

    (persisted,) = await requirement_service.persist_extraction_results(
        world["tender"],
        [
            RequirementDraft(
                requirement_text=TEXT["B"],
                category="eligibility",
                mandatory=False,
                source_chunk_id=new["B"].id,
                document_id=replacement.id,
            )
        ],
    )

    assert persisted.id != world["requirement"]
    kept = await review_world.stored(world["requirement"])
    assert kept.source_mark_reason == "replaced"


async def test_a_retired_chunk_of_a_current_document_reads_no_longer_in_file(monkeypatch):
    """The served flags come from the rows' own columns: a retired chunk of
    a current document reads no_longer_in_file, and nothing else."""
    world = await _world(monkeypatch)
    parts = await chunks(world["rfp"])
    current = install_parser(monkeypatch)
    current["drafts"] = drafts("ACDEF")
    await parse(world["rfp"])

    async with UnitOfWork() as uow:
        cited = await uow.documents.cited_chunks(
            [parts["B"].id, parts["C"].id], access=text_access(Role.ADMIN), with_text=False
        )
    assert (cited[parts["B"].id].no_longer_in_file, cited[parts["B"].id].document_superseded) == (
        True,
        False,
    )
    assert (cited[parts["C"].id].no_longer_in_file, cited[parts["C"].id].document_superseded) == (
        False,
        False,
    )
