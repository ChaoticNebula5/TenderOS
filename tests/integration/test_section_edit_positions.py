"""PR 58 (B9), build step 5: a person's edit and the claims' places.

update_section_content (PATCH /proposal/sections/{id}):
- unchanged content on a section not in draft writes nothing and returns
  the stored row (D8.1); a draft saved unchanged still moves to review and
  every claim keeps its place (D8.2);
- changed content moves each live located claim by the linear rule, or
  clears it (span null, 'edited'), its grounding and links as drafted (D8.3,
  D9).

Locks (D8.6 to D8.8), each pair run, not read: the edit takes the section,
then its live located claims in id order FOR NO KEY UPDATE, then the bid.
So an edit waits for a regrounding holding one of the claims, and for an
in-place redraft holding the section, and both finish; and a requirement
merge's insert of a claim link (copy_claim_links, run here as the merge
runs it, by the repository) does not wait for an edit holding the claim.

Real Postgres; the transactions are ordered by row locks, not sleeps
(_lock_waits). Every value is fake.
"""

import asyncio
import uuid

import pytest
import review_world
from _lock_waits import finished_without_waiting, first_then_second, pause_once
from sqlalchemy import text
from tenderos_backend.agents.proposal.draft_section import section_draft_from_answer
from tenderos_backend.agents.schemas.proposal import (
    ProposalSectionAnswer,
    ProposalSectionDraft,
    ProposalSentenceDraft,
)
from tenderos_backend.db.models.proposal import ProposalClaim, ProposalSection
from tenderos_backend.db.repositories.proposal import ProposalRepository
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import proposal_service

pytestmark = pytest.mark.asyncio

_SECTION = "Technical Approach"
_ONE = "We run the platform on the buyer's cloud."
_TWO = "Failover is active-active across two regions."
_TWO_EDITED = "Failover is active-passive across two regions."
_THREE = "Releases ship every fortnight after review."
_FOUR = "Support is staffed around the clock."
_INTRO = "In short:"


def _draft(*texts: str) -> ProposalSectionDraft:
    return section_draft_from_answer(
        ProposalSectionAnswer(
            sentences=[
                ProposalSentenceDraft(
                    text=t,
                    claim_type="other",
                    is_factual=False,
                    claim_kind="current",
                    requirement_refs=[],
                    evidence_refs=[],
                    employee_refs=[],
                )
                for t in texts
            ]
        )
    )


async def _drafted(*texts: str) -> tuple[dict[str, uuid.UUID], uuid.UUID]:
    """A bid with one drafted section of these sentences; the world and the
    section's id."""
    world = await review_world.bid()
    section = await proposal_service.persist_section_and_claims(
        world["tender"], _SECTION, _draft(*texts), [], {}
    )
    return world, section.id


async def _section(section_id: uuid.UUID) -> ProposalSection:
    async with UnitOfWork() as uow:
        section = await uow.proposal.get_proposal_section(section_id)
    assert section is not None
    return section


async def _claims(section_id: uuid.UUID) -> dict[str, ProposalClaim]:
    async with UnitOfWork() as uow:
        rows = await uow.proposal.list_proposal_claims_for_section(section_id)
    return {row.claim_text: row for row in rows}


async def _place(section_id: uuid.UUID, claim_text: str) -> tuple[str, int | None, int | None]:
    claim = (await _claims(section_id))[claim_text]
    return claim.position_status, claim.span_start, claim.span_end


async def _state_version(tender_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
    assert tender is not None
    return tender.state_version


async def _edit_audit_rows(section_id: uuid.UUID) -> int:
    async with get_session() as session:
        result = await session.execute(
            text(
                "SELECT count(*) FROM audit_events "
                "WHERE action = 'proposal_section_edit' AND target_id = :section"
            ),
            {"section": section_id},
        )
        return result.scalar_one()


async def _sql_slices_agree(section_id: uuid.UUID) -> bool:
    """Every spanned claim of the section reads back as its text in SQL."""
    async with get_session() as session:
        result = await session.execute(
            text(
                "SELECT bool_and(substring(s.content from c.span_start + 1 "
                "for c.span_end - c.span_start) = c.claim_text) "
                "FROM proposal_claims c JOIN proposal_sections s ON s.id = c.section_id "
                "WHERE c.section_id = :section AND c.span_start IS NOT NULL"
            ),
            {"section": section_id},
        )
        return bool(result.scalar_one())


async def test_an_unchanged_save_of_a_reviewed_section_writes_nothing():
    world, section_id = await _drafted(_ONE, _TWO)
    edited = f"{_ONE} {_FOUR}"
    await proposal_service.update_section_content(section_id, edited, world["actor"])
    stored = await _section(section_id)
    assert stored.status == "review"
    audit_rows = await _edit_audit_rows(section_id)
    version = await _state_version(world["tender"])
    places = {t: await _place(section_id, t) for t in (_ONE, _TWO)}

    # Saved again unchanged, by someone else: no write of any kind.
    other = uuid.uuid4()
    returned = await proposal_service.update_section_content(section_id, edited, other)
    assert returned.content == edited
    assert returned.updated_at == stored.updated_at
    again = await _section(section_id)
    assert (again.updated_at, again.last_edited_by, again.last_edited_at) == (
        stored.updated_at,
        stored.last_edited_by,
        stored.last_edited_at,
    )
    assert await _edit_audit_rows(section_id) == audit_rows
    assert await _state_version(world["tender"]) == version
    assert {t: await _place(section_id, t) for t in (_ONE, _TWO)} == places


async def test_an_unchanged_save_of_a_draft_moves_it_to_review_and_keeps_every_position():
    world, section_id = await _drafted(_ONE, _TWO, _THREE)
    before = {t: await _place(section_id, t) for t in (_ONE, _TWO, _THREE)}
    version = await _state_version(world["tender"])
    content = (await _section(section_id)).content

    updated = await proposal_service.update_section_content(section_id, content, world["actor"])

    assert updated.status == "review"
    assert await _edit_audit_rows(section_id) == 1
    assert await _state_version(world["tender"]) == version + 1, "draft to review"
    assert {t: await _place(section_id, t) for t in (_ONE, _TWO, _THREE)} == before


async def test_an_edit_shifts_kept_claims_and_clears_changed_ones():
    world, section_id = await _drafted(_ONE, _TWO, _THREE)
    edited = f"{_INTRO} {_ONE} {_TWO_EDITED} {_THREE}"
    await proposal_service.update_section_content(section_id, edited, world["actor"])

    shift = len(_INTRO) + 1
    assert await _place(section_id, _ONE) == ("located", shift, shift + len(_ONE))
    assert await _place(section_id, _TWO) == ("edited", None, None)
    start = edited.index(_THREE)
    assert await _place(section_id, _THREE) == ("located", start, start + len(_THREE))
    assert await _sql_slices_agree(section_id)
    # The edit's own sentence has no claim until a redraft.
    assert _TWO_EDITED not in await _claims(section_id)


async def test_an_edited_claim_keeps_its_grounding_and_evidence():
    world, section_id = await _drafted(_ONE, _TWO)
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.create(
            tender_id=world["tender"],
            display_code="TEC-001",
            requirement_text="The solution must fail over.",
            normalized_text="the solution must fail over.",
            category="technical",
            mandatory=True,
            source_chunk_id=world["chunk"],
            content_fingerprint=uuid.uuid4().hex,
        )
        claim = (await _claims(section_id))[_TWO]
        await uow.proposal.link_claim_requirement(claim.id, requirement.id)
        await uow.proposal.update_proposal_claim(
            claim.id, is_factual=True, grounding_status="grounded"
        )
        await uow.commit()

    await proposal_service.update_section_content(
        section_id, f"{_ONE} {_TWO_EDITED}", world["actor"]
    )

    cleared = (await _claims(section_id))[_TWO]
    assert cleared.position_status == "edited"
    assert cleared.grounding_status == "grounded", "as drafted, not checked since the edit"
    assert cleared.retired_at is None
    async with UnitOfWork() as uow:
        links = await uow.proposal.list_requirements_for_claim(cleared.id)
    assert [link.requirement_id for link in links] == [requirement.id]


async def test_an_edit_waits_for_a_reground_holding_a_claim_and_both_finish(monkeypatch):
    world, section_id = await _drafted(_ONE, _TWO)
    claim_id = (await _claims(section_id))[_TWO].id
    reached, release = pause_once(
        monkeypatch, ProposalRepository, "get_proposal_claim_for_update", after=True
    )

    async def reground() -> None:
        async with UnitOfWork() as uow:
            await proposal_service.reground_claim(uow, claim_id)
            await uow.commit()

    edited = f"{_INTRO} {_ONE} {_TWO}"
    first = asyncio.create_task(reground())
    regrounded, edit, seen = await first_then_second(
        first,
        reached,
        release,
        lambda: proposal_service.update_section_content(section_id, edited, world["actor"]),
        "the edit did not wait for the claim the regrounding holds",
    )
    assert not isinstance(regrounded, BaseException), regrounded
    assert not isinstance(edit, BaseException), edit
    assert any("FOR NO KEY UPDATE" in q and "proposal_claims" in q for q in seen), seen

    shift = len(_INTRO) + 1
    start = shift + len(_ONE) + 1
    assert await _place(section_id, _TWO) == ("located", start, start + len(_TWO))
    assert await _sql_slices_agree(section_id)


async def test_an_edit_and_an_in_place_redraft_finish_one_after_the_other(monkeypatch):
    world, section_id = await _drafted(_ONE, _TWO)
    # The redraft stops holding the section's lock (its rewrite's UPDATE),
    # before it locks any claim.
    reached, release = pause_once(
        monkeypatch, ProposalRepository, "rewrite_draft_section", after=True
    )
    redraft = asyncio.create_task(
        proposal_service.persist_section_and_claims(
            world["tender"], _SECTION, _draft(_FOUR, _ONE), [], {}
        )
    )
    edited = f"{_FOUR} {_ONE} {_THREE}"
    redrafted, edit, seen = await first_then_second(
        redraft,
        reached,
        release,
        lambda: proposal_service.update_section_content(section_id, edited, world["actor"]),
        "the edit did not wait for the redraft holding the section",
    )
    assert not isinstance(redrafted, BaseException), redrafted
    assert not isinstance(edit, BaseException), edit
    assert any("proposal_sections" in q for q in seen), seen

    # The redraft finished first: it retired _TWO and moved _ONE; the edit
    # then read the redraft's text as "before" and kept _ONE and _FOUR.
    assert redrafted.id == section_id
    section = await _section(section_id)
    assert (section.content, section.status) == (edited, "review")
    claims = await _claims(section_id)
    assert claims[_TWO].retired_at is not None
    assert await _place(section_id, _FOUR) == ("located", 0, len(_FOUR))
    start = len(_FOUR) + 1
    assert await _place(section_id, _ONE) == ("located", start, start + len(_ONE))
    assert await _sql_slices_agree(section_id)


async def test_a_merge_copying_links_to_a_claim_an_edit_holds_does_not_wait(monkeypatch):
    world, section_id = await _drafted(_ONE, _TWO)
    claim_id = (await _claims(section_id))[_TWO].id
    async with UnitOfWork() as uow:
        merged, survivor = [
            await uow.requirements.create(
                tender_id=world["tender"],
                display_code=code,
                requirement_text=f"The solution must fail over ({code}).",
                normalized_text=f"the solution must fail over ({code.lower()}).",
                category="technical",
                mandatory=True,
                source_chunk_id=world["chunk"],
                content_fingerprint=uuid.uuid4().hex,
            )
            for code in ("TEC-001", "TEC-002")
        ]
        await uow.proposal.link_claim_requirement(claim_id, merged.id)
        await uow.commit()

    # The edit stops holding the section and its claims' locks.
    reached, release = pause_once(
        monkeypatch, ProposalRepository, "lock_live_located_claims", after=True
    )
    edit = asyncio.create_task(
        proposal_service.update_section_content(
            section_id, f"{_INTRO} {_ONE} {_TWO}", world["actor"]
        )
    )

    async def copy_links() -> list[uuid.UUID]:
        async with UnitOfWork() as uow:
            copied = await uow.proposal.copy_claim_links([merged.id], survivor.id)
            await uow.commit()
            return copied

    try:
        await asyncio.wait_for(reached.wait(), timeout=10)
        copy = asyncio.create_task(copy_links())
        await finished_without_waiting(copy, "the merge's link insert")
        assert copy.result() == [claim_id]
    finally:
        release.set()
        await asyncio.wait_for(edit, timeout=10)
    assert (await _place(section_id, _TWO))[0] == "located"
