"""A person takes TenderOS's answer in place of the one a person gave
(compliance_service.take_tenderos_answer).

It is TenderOS's answer afterwards, approved by that person: its status and
its reason, and the next check may write it. An override that says the same
would be the person's own, which no check writes. What it rests on is
test_compliance_proof_sets.py, its question test_compliance_questions.py, and
its record for the claims test_compliance_answer_changed_writers.py.

Real Postgres.
"""

import uuid

import pytest
from compliance_acts import approve, change, shown_at, take
from proof_world import (
    MET,
    NOT_MET,
    WORDS,
    Bid,
    acts,
    certificate,
    check,
    new_bid,
    proof,
    requirement,
    reword,
    state_version,
    stored,
)
from sqlalchemy import select
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.session import get_session
from tenderos_backend.domain.services import compliance_service
from tenderos_backend.domain.services.compliance_service import (
    COMPLIANCE_TAKE,
    ComplianceAnswerNotOfferedError,
)

pytestmark = pytest.mark.asyncio

PARTLY = "partially_compliant"
OTHER_WORDS = WORDS.replace("27001", "9001")
THEIRS = "A person: held and checked."


async def _persons(tenderos_says: str) -> tuple[Bid, uuid.UUID, uuid.UUID, uuid.UUID]:
    """A person's own "met"; TenderOS answered this after it. Returns the
    bid, the requirement, the entry and the certificate both cite."""
    bid = await new_bid()
    requirement_id, held = await requirement(bid), await certificate(bid, "Held")
    entry_id = await check(bid, requirement_id, MET, [held])
    await change(entry_id, reason=THEIRS)
    await check(bid, requirement_id, tenderos_says, [held])
    return bid, requirement_id, entry_id, held


@pytest.mark.parametrize("says", [NOT_MET, MET], ids=["opened-again", "not-opened-again"])
async def test_it_is_tenderos_answer_approved_by_the_person(says: str):
    _, _, entry_id, _ = await _persons(says)
    before = await stored(entry_id)
    assert (before.decided_by, before.human_approved) == ("reviewer", says == MET), "the premise"
    actor = uuid.uuid4()

    returned = await take(entry_id, actor)

    entry = await stored(entry_id)
    assert (entry.status, entry.decided_by, entry.human_approved) == (says, "analysis", True)
    assert entry.reasoning_summary == entry.automated_reasoning_summary != THEIRS
    assert entry.requirement_changed_at is None
    assert returned.updated_at == entry.updated_at > before.updated_at
    assert (await acts(entry_id))[-1] == (COMPLIANCE_TAKE, str(actor))
    async with get_session() as session:
        row = (
            await session.execute(select(AuditEvent).where(AuditEvent.action == COMPLIANCE_TAKE))
        ).scalar_one()
    assert row.before == {
        "status": MET,
        "reasoning_summary": THEIRS,
        "human_approved": says == MET,
        "decided_by": "reviewer",
    }
    assert row.after == {
        "status": says,
        "reasoning_summary": entry.automated_reasoning_summary,
        "human_approved": True,
        "decided_by": "analysis",
    }


async def test_the_next_check_may_write_it():
    """Which it may not when the person overrides with the same words."""
    bid, requirement_id, entry_id, held = await _persons(NOT_MET)
    await take(entry_id)

    await check(bid, requirement_id, PARTLY, [held])

    entry = await stored(entry_id)
    assert (entry.status, entry.decided_by, entry.human_approved) == (PARTLY, "analysis", False)


async def _refused(entry_id: uuid.UUID) -> str:
    """Why it cannot be taken. Nothing about the answer moved."""
    there = await shown_at(entry_id), await acts(entry_id), await proof(entry_id)
    with pytest.raises(ComplianceAnswerNotOfferedError) as refused:
        await take(entry_id)
    assert (await shown_at(entry_id), await acts(entry_id), await proof(entry_id)) == there
    return refused.value.reason


async def test_one_that_is_tenderos_already_is_not_offered():
    bid = await new_bid()
    entry_id = await check(bid, await requirement(bid), MET, [await certificate(bid, "Held")])

    assert await _refused(entry_id) == "already_tenderos_answer"
    await approve(entry_id, shows=MET)
    assert await _refused(entry_id) == "already_tenderos_answer"


async def test_an_answer_for_older_words_is_not_offered_until_tenderos_answers_the_new_ones():
    bid, requirement_id, entry_id, held = await _persons(NOT_MET)
    await reword(bid, requirement_id, OTHER_WORDS)

    assert await _refused(entry_id) == "for_older_words"
    # A person who answers the new words clears the mark, and TenderOS has
    # still not read them.
    await change(entry_id, reason="A person: held for the new words too.")
    assert (await stored(entry_id)).requirement_changed_at is None
    assert await _refused(entry_id) == "for_older_words"

    await check(bid, requirement_id, NOT_MET, [held], words=OTHER_WORDS)
    await take(entry_id)
    entry = await stored(entry_id)
    assert (entry.status, entry.decided_by, entry.human_approved) == (NOT_MET, "analysis", True)


async def test_taking_the_answer_for_the_new_words_clears_the_mark():
    """Left there, it would ask for a person again right after one answered."""
    bid, requirement_id, entry_id, held = await _persons(MET)
    await reword(bid, requirement_id, OTHER_WORDS)
    await check(bid, requirement_id, MET, [held], words=OTHER_WORDS)
    before = await stored(entry_id)
    assert before.requirement_changed_at is not None, "a check leaves the mark"
    assert before.human_approved is False

    await take(entry_id)

    entry = await stored(entry_id)
    assert (entry.requirement_changed_at, entry.human_approved) == (None, True)


async def test_an_answer_no_check_gave_the_words_of_is_offered_while_it_is_not_marked():
    """An answer from before its words were recorded: nothing says that they
    are other words now."""
    _, _, entry_id, _ = await _persons(NOT_MET)
    async with compliance_service.UnitOfWork() as uow:
        await uow.compliance.update_compliance_entry(entry_id, analysed_text_hash=None)
        await uow.commit()

    await take(entry_id)

    assert (await stored(entry_id)).decided_by == "analysis"


async def test_what_moves_the_version():
    """The graph has the status, the approval and an edge for each proof. It
    does not have whose answer it is."""
    bid, _, entry_id, _ = await _persons(MET)
    before = await state_version(bid)
    await take(entry_id)
    assert await state_version(bid) == before, "the same answer on the same proof"

    bid, _, entry_id, _ = await _persons(NOT_MET)
    before = await state_version(bid)
    await take(entry_id)
    assert await state_version(bid) == before + 1, "another answer"


@pytest.mark.parametrize(
    ("cites", "rests_on"),
    [
        ((), []),
        (("Held", "Newer"), ["Held", "Newer"]),
        (("Newer",), ["Newer"]),
    ],
    ids=["one-less", "one-more", "another"],
)
async def test_other_proof_alone_moves_the_version(cites: tuple[str, ...], rests_on: list[str]):
    """The same "not met", approved before and after: only the proof is other
    proof, let go, taken on or both."""
    bid = await new_bid()
    requirement_id = await requirement(bid)
    library = {title: await certificate(bid, title) for title in ("Held", "Newer")}
    entry_id = await check(bid, requirement_id, NOT_MET, [library["Held"]])
    await change(entry_id, reason=THEIRS)
    await check(bid, requirement_id, NOT_MET, [library[title] for title in cites])
    assert (await stored(entry_id)).human_approved is True, "the premise"
    assert await proof(entry_id) == (["Held"], rests_on)
    before = await state_version(bid)

    await take(entry_id)

    assert await proof(entry_id) == (rests_on, rests_on)
    assert await state_version(bid) == before + 1
