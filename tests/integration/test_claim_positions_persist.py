"""PR 58 (B9), build step 4: persist stores each claim's place in its section.

persist_section_and_claims stores a drafted claim's span once it has
checked that the span slices the section's stored content to the claim's
text (D1, D4), and stores a claim draft with no span as not_located. An
in-place redraft retires every live claim of the row it no longer returns
(retired_at set, span cleared, status kept as history) and revives one it
returns again; either bumps the bid's state version, a move alone does not
(D6). A redraft after a person's edit makes a new version with its own
located claims and leaves the old version's claims as they were (D10).

Real Postgres; drafts are built by the real join (section_draft_from_answer)
unless a test needs a draft the join cannot make. The positions are read
back in SQL, so Postgres's own code-point substring agrees with Python's
slice. Every value is fake.
"""

import uuid

import pytest
import review_world
from sqlalchemy import text
from tenderos_backend.agents.proposal.draft_section import section_draft_from_answer
from tenderos_backend.agents.schemas.proposal import (
    PositionedClaimDraft,
    ProposalClaimDraft,
    ProposalSectionAnswer,
    ProposalSectionDraft,
    ProposalSentenceDraft,
)
from tenderos_backend.db.models.proposal import ProposalClaim
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import proposal_service
from tenderos_backend.domain.services.proposal_service import ClaimSpanMismatchError

pytestmark = pytest.mark.asyncio

_SECTION = "Technical Approach"
_ONE = "We run the platform on the buyer's cloud."
_TWO = "Failover is active-active across two regions."
_THREE = "Releases ship every fortnight 🚀 after review."
_FOUR = "Support is staffed around the clock."


def _draft(*texts: str, paragraph_before: frozenset[int] = frozenset()) -> ProposalSectionDraft:
    """The real join of narrative sentences; `paragraph_before` holds the
    indexes of sentences that start a paragraph."""
    return section_draft_from_answer(
        ProposalSectionAnswer(
            sentences=[
                ProposalSentenceDraft(
                    text=t,
                    starts_paragraph=i in paragraph_before,
                    claim_type="other",
                    is_factual=False,
                    claim_kind="current",
                    requirement_refs=[],
                    evidence_refs=[],
                    employee_refs=[],
                )
                for i, t in enumerate(texts)
            ]
        )
    )


async def _persist(tender_id: uuid.UUID, draft: ProposalSectionDraft) -> uuid.UUID:
    section = await proposal_service.persist_section_and_claims(tender_id, _SECTION, draft, [], {})
    return section.id


async def _claims(section_id: uuid.UUID) -> dict[str, ProposalClaim]:
    async with UnitOfWork() as uow:
        rows = await uow.proposal.list_proposal_claims_for_section(section_id)
    return {row.claim_text: row for row in rows}


async def _state_version(tender_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
    assert tender is not None
    return tender.state_version


async def _sql_slices(section_id: uuid.UUID) -> list[tuple[str, str]]:
    """(claim_text, Postgres's substring of the section at the claim's span)
    for every spanned claim of the section."""
    async with get_session() as session:
        result = await session.execute(
            text(
                "SELECT c.claim_text, "
                "substring(s.content from c.span_start + 1 for c.span_end - c.span_start) "
                "FROM proposal_claims c JOIN proposal_sections s ON s.id = c.section_id "
                "WHERE c.section_id = :section AND c.span_start IS NOT NULL"
            ),
            {"section": section_id},
        )
        return [(row[0], row[1]) for row in result.all()]


async def test_a_draft_stores_each_claim_located_and_sql_reads_the_same_text():
    world = await review_world.bid()
    draft = _draft(_ONE, _TWO, _THREE, paragraph_before=frozenset({2}))
    section_id = await _persist(world["tender"], draft)

    claims = await _claims(section_id)
    assert set(claims) == {_ONE, _TWO, _THREE}
    for claim in claims.values():
        assert claim.position_status == "located"
        assert claim.retired_at is None
    # _THREE holds a character outside the BMP, and _TWO's span ends before
    # the paragraph break: Postgres's code points agree with Python's.
    slices = await _sql_slices(section_id)
    assert len(slices) == 3
    assert all(claim_text == sliced for claim_text, sliced in slices)
    assert claims[_THREE].span_start == len(_ONE) + 1 + len(_TWO) + 2


async def test_a_persist_refuses_a_span_that_does_not_slice_to_its_claim():
    world = await review_world.bid()
    content = f"{_ONE} {_TWO}"
    wrong = PositionedClaimDraft(
        claim_text=_TWO,
        claim_type="other",
        is_factual=False,
        span_start=len(_ONE),  # one code point early: the right length, the wrong text
        span_end=len(_ONE) + len(_TWO),
    )
    with pytest.raises(ClaimSpanMismatchError):
        await _persist(world["tender"], ProposalSectionDraft(content=content, claims=[wrong]))

    # Refused whole: no section row, no claim.
    async with UnitOfWork() as uow:
        assert await uow.proposal.get_latest_proposal_section(world["tender"], _SECTION) is None


async def test_a_plain_claim_draft_is_stored_not_located():
    world = await review_world.bid()
    plain = ProposalClaimDraft(claim_text=_ONE, claim_type="other", is_factual=False)
    section_id = await _persist(world["tender"], ProposalSectionDraft(content=_ONE, claims=[plain]))
    claim = (await _claims(section_id))[_ONE]
    assert (claim.position_status, claim.span_start, claim.span_end) == ("not_located", None, None)


async def test_a_sentence_repeated_word_for_word_is_one_claim_at_its_first_occurrence():
    world = await review_world.bid()
    section_id = await _persist(world["tender"], _draft(_ONE, _TWO, _ONE))
    claims = await _claims(section_id)
    assert set(claims) == {_ONE, _TWO}
    assert (claims[_ONE].span_start, claims[_ONE].span_end) == (0, len(_ONE))


async def test_an_in_place_redraft_retires_claims_it_no_longer_returns():
    world = await review_world.bid()
    first = await _persist(world["tender"], _draft(_ONE, _TWO, _THREE))
    second = await _persist(world["tender"], _draft(_FOUR, _ONE))
    assert second == first, "rewritten in place: the section is still a draft"

    claims = await _claims(second)
    assert claims[_TWO].retired_at is not None
    assert claims[_THREE].retired_at is not None
    # The returned claim moved to its new place; the new one is located.
    assert claims[_ONE].retired_at is None
    assert (claims[_ONE].span_start, claims[_ONE].span_end) == (
        len(_FOUR) + 1,
        len(_FOUR) + 1 + len(_ONE),
    )
    assert claims[_FOUR].position_status == "located"
    assert all(claim_text == sliced for claim_text, sliced in await _sql_slices(second))


async def test_a_retired_located_claim_keeps_its_status_with_no_span():
    world = await review_world.bid()
    section_id = await _persist(world["tender"], _draft(_ONE, _TWO))
    await _persist(world["tender"], _draft(_ONE))

    retired = (await _claims(section_id))[_TWO]
    assert retired.retired_at is not None
    assert retired.position_status == "located", "the status is kept as history"
    assert (retired.span_start, retired.span_end) == (None, None)


async def test_a_redraft_that_returns_a_retired_claim_revives_it_with_its_new_span():
    world = await review_world.bid()
    section_id = await _persist(world["tender"], _draft(_ONE, _TWO))
    retired_id = (await _claims(section_id))[_TWO].id
    await _persist(world["tender"], _draft(_ONE))
    await _persist(world["tender"], _draft(_TWO))

    claims = await _claims(section_id)
    revived = claims[_TWO]
    assert revived.id == retired_id, "the same row, not a new claim"
    assert revived.retired_at is None
    assert (revived.position_status, revived.span_start, revived.span_end) == (
        "located",
        0,
        len(_TWO),
    )
    assert claims[_ONE].retired_at is not None


async def test_retiring_a_claim_bumps_the_state_version():
    world = await review_world.bid()
    await _persist(world["tender"], _draft(_ONE, _TWO))

    # A move alone does not bump: both claims exist, nothing is retired, and
    # a span is not on the graph.
    before = await _state_version(world["tender"])
    await _persist(world["tender"], _draft(_TWO, _ONE))
    assert await _state_version(world["tender"]) == before

    # Retiring one does: it leaves the graph.
    await _persist(world["tender"], _draft(_ONE))
    assert await _state_version(world["tender"]) == before + 1

    # And reviving it does: it rejoins.
    await _persist(world["tender"], _draft(_ONE, _TWO))
    assert await _state_version(world["tender"]) == before + 2


async def test_a_redraft_after_an_edit_makes_new_located_claims_and_the_old_stop_being_current():
    world = await review_world.bid()
    first = await _persist(world["tender"], _draft(_ONE, _TWO))
    await proposal_service.update_section_content(first, f"{_ONE} {_FOUR}", world["actor"])

    second = await _persist(world["tender"], _draft(_ONE, _THREE))
    assert second != first, "a reviewed section is redrafted as a new version"
    new = await _claims(second)
    assert set(new) == {_ONE, _THREE}
    assert all(c.position_status == "located" for c in new.values())
    assert all(claim_text == sliced for claim_text, sliced in await _sql_slices(second))

    # Nothing is copied across versions, and the old version's claims are
    # not retired: they stop being current by being on an earlier version
    # (D7, D10).
    old = await _claims(first)
    assert set(old) == {_ONE, _TWO}
    assert all(c.retired_at is None for c in old.values())
    assert {c.id for c in old.values()}.isdisjoint({c.id for c in new.values()})
