"""Which question a compliance answer raised is open.

One rule (compliance_service._settle_questions), after every check, change and
take: a question is open only while TenderOS's latest answer asks it, and the
answer in effect either has the same status as TenderOS's or says itself that
a clarification is needed. Before migration 068 nothing closed one, so the
count of open questions only went up.

What the latest answer asks is served with the answer whether the question is
open or not. The questions the requirement checks raised are never touched.

Real Postgres.
"""

import uuid

import pytest
from compliance_acts import approve, change, take
from proof_world import (
    MET,
    NOT_MET,
    Bid,
    certificate,
    check,
    join,
    new_bid,
    requirement,
    state_version,
    stored,
)
from sqlalchemy import select, update
from tenderos_backend.db.models.compliance import ComplianceEntry
from tenderos_backend.db.models.requirement import ClarificationItem
from tenderos_backend.db.session import get_session
from tenderos_backend.domain.services import (
    compliance_answers,
    readiness_service,
    requirement_service,
)
from tenderos_backend.domain.services.requirement_service import ClarificationDraft

pytestmark = pytest.mark.asyncio

PARTLY = "partially_compliant"
ASKS = "clarification_required"
COPY = "Is a copy of the certificate enough?"
SCOPE = "Which site has to be in its scope?"
YEARS = "Which year does the turnover rule mean?"


async def _questions(bid: Bid) -> dict[str, str]:
    """Every question of the bid, and whether it is open."""
    async with get_session() as session:
        found = await session.execute(
            select(ClarificationItem.question, ClarificationItem.status).where(
                ClarificationItem.tender_id == bid.tender
            )
        )
        rows = found.all()
    assert len({row.question for row in rows}) == len(rows), "a question is there once"
    return {row.question: row.status for row in rows}


async def _served(entry_id: uuid.UUID) -> str | None:
    """The question the answer is served with."""
    facts = await compliance_answers.facts_for([await stored(entry_id)])
    return facts[entry_id].question


async def _asked(status: str = PARTLY) -> tuple[Bid, uuid.UUID, uuid.UUID, uuid.UUID]:
    """TenderOS's answer of this status, asking COPY. Returns the bid, the
    requirement, the entry and a certificate that counts."""
    bid = await new_bid()
    requirement_id, held = await requirement(bid), await certificate(bid, "Held")
    entry_id = await check(bid, requirement_id, status, [held], asks=COPY)
    assert await _questions(bid) == {COPY: "open"}, "the premise"
    return bid, requirement_id, entry_id, held


# --- TenderOS answers again ---------------------------------------------------


async def test_only_what_the_latest_answer_asks_is_open():
    bid, requirement_id, entry_id, held = await _asked()

    await check(bid, requirement_id, PARTLY, [held], asks=SCOPE)
    assert await _questions(bid) == {COPY: "closed", SCOPE: "open"}
    assert await _served(entry_id) == SCOPE

    await check(bid, requirement_id, MET, [held])
    assert await _questions(bid) == {COPY: "closed", SCOPE: "closed"}
    assert await _served(entry_id) is None

    # Asked again, it is the same question and no second one.
    await check(bid, requirement_id, PARTLY, [held], asks=COPY)
    assert await _questions(bid) == {COPY: "open", SCOPE: "closed"}
    assert await _served(entry_id) == COPY


async def test_the_sign_offs_count_goes_down_too():
    bid, requirement_id, _, held = await _asked()

    async def counted() -> int:
        return (await readiness_service.evaluate_readiness(bid.tender)).counts[
            "open_clarifications"
        ]

    assert await counted() == 1
    await check(bid, requirement_id, MET, [held])
    assert await counted() == 0


async def test_a_question_can_come_with_any_answer():
    for status in (MET, PARTLY, NOT_MET, ASKS):
        bid, _, entry_id, _ = await _asked(status)
        assert (await stored(entry_id)).status == status
        assert await _served(entry_id) == COPY


# --- a person answers ---------------------------------------------------------


async def test_a_person_who_answers_met_closes_it_until_they_take_tenderos_answer():
    bid, requirement_id, entry_id, held = await _asked()

    await change(entry_id, status=MET)
    assert await _questions(bid) == {COPY: "closed"}
    assert await _served(entry_id) == COPY, "TenderOS's answer still asks it"

    await check(bid, requirement_id, PARTLY, [held], asks=COPY)
    assert await _questions(bid) == {COPY: "closed"}, "asked again under the person's answer"
    assert await _served(entry_id) == COPY

    await take(entry_id)
    assert await _questions(bid) == {COPY: "open"}


async def test_another_question_under_a_persons_answer_is_not_open_either():
    bid, requirement_id, entry_id, held = await _asked()
    await change(entry_id, status=MET)

    await check(bid, requirement_id, PARTLY, [held], asks=SCOPE)

    assert await _questions(bid) == {COPY: "closed", SCOPE: "closed"}
    await take(entry_id)
    assert await _questions(bid) == {COPY: "closed", SCOPE: "open"}


@pytest.mark.parametrize("status", [PARTLY, ASKS], ids=["the-same-status", "it-has-to-be-asked"])
async def test_a_persons_answer_that_leaves_it_standing(status: str):
    """The same status as TenderOS's, or that a clarification is needed."""
    bid, requirement_id, entry_id, held = await _asked()

    await change(entry_id, status=status)
    assert await _questions(bid) == {COPY: "open"}

    # And after TenderOS's next answer, by what the two say then.
    await check(bid, requirement_id, NOT_MET, [held], asks=COPY)
    assert await _questions(bid) == {COPY: "open" if status == ASKS else "closed"}


async def test_a_person_can_change_their_mind():
    bid, _, entry_id, _ = await _asked()

    await change(entry_id, status=MET)
    await change(entry_id, status=PARTLY)

    assert await _questions(bid) == {COPY: "open"}


async def test_approving_an_answer_leaves_its_question_open():
    bid, _, entry_id, _ = await _asked()

    await approve(entry_id, shows=PARTLY)

    assert await _questions(bid) == {COPY: "open"}


# --- whose question it is -----------------------------------------------------


async def test_no_other_question_is_touched():
    """The extraction's, also one that names the requirement; another
    requirement's; and one that somebody answered or waived."""
    bid, requirement_id, entry_id, held = await _asked()
    other = await requirement(bid, "ELG-002")
    await check(bid, other, PARTLY, [held], asks=SCOPE)
    # By the extraction's own writer, which has to say whose they are.
    await requirement_service.persist_clarifications(
        bid.tender,
        [
            ClarificationDraft(question=YEARS, reason="The document says two things."),
            ClarificationDraft(question="Does this clause apply?", requirement_id=requirement_id),
        ],
    )
    there = await _questions(bid)

    await check(bid, requirement_id, MET, [held])
    await change(entry_id, status=NOT_MET)
    await take(entry_id)

    assert await _questions(bid) == {**there, COPY: "closed"}


@pytest.mark.parametrize("settled", ["answered", "waived"])
async def test_one_that_was_answered_or_waived_stays_so(settled: str):
    bid, requirement_id, _, held = await _asked()
    async with get_session() as session:
        await session.execute(update(ClarificationItem).values(status=settled))
        await session.commit()

    await check(bid, requirement_id, MET, [held])
    assert await _questions(bid) == {COPY: settled}
    await check(bid, requirement_id, PARTLY, [held], asks=COPY)
    assert await _questions(bid) == {COPY: settled}


# --- nothing says what it asks ------------------------------------------------


async def test_an_answer_from_before_068_keeps_its_question_until_something_is_known():
    """Nothing is stored of what it asks. A change that leaves a question
    standing says nothing of this one; one that leaves none closes it."""
    bid, requirement_id, entry_id, held = await _asked()
    async with get_session() as session:
        await session.execute(
            update(ComplianceEntry)
            .where(ComplianceEntry.id == entry_id)
            .values(asked_clarification_id=None)
        )
        await session.commit()

    await change(entry_id, reason="A person: only one site.")
    assert await _questions(bid) == {COPY: "open"}
    await change(entry_id, status=MET)
    assert await _questions(bid) == {COPY: "closed"}
    # The next check knows.
    await check(bid, requirement_id, PARTLY, [held], asks=COPY)
    await take(entry_id)
    assert await _questions(bid) == {COPY: "open"}


async def test_a_question_a_join_brought_is_settled_by_the_next_check():
    bid, requirement_id, _, held = await _asked()
    other = await requirement(bid, "ELG-002")
    await check(bid, other, PARTLY, [held], asks=SCOPE)

    await join(bid, requirement_id, other)
    assert await _questions(bid) == {COPY: "open", SCOPE: "open"}

    await check(bid, requirement_id, PARTLY, [held], asks=COPY)
    assert await _questions(bid) == {COPY: "open", SCOPE: "closed"}


async def test_a_question_moves_no_version():
    """No graph node carries one, and nothing is worked out from it."""
    bid, requirement_id, _, held = await _asked()
    before = await state_version(bid)

    await check(bid, requirement_id, PARTLY, [held], asks=SCOPE)

    assert await _questions(bid) == {COPY: "closed", SCOPE: "open"}
    assert await state_version(bid) == before
