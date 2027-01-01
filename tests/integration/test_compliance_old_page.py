"""A person's act on an answer that was written after their page read it.

Each act names the answer by its updated_at. Six things can have happened
since the page read it: the requirement's words were edited, edited a second
time, TenderOS answered the same, TenderOS answered something else, a
colleague gave another reason, or the requirement was joined with another.
In four of the six the status is what the page shows, so comparing the status
alone let the act through: a person approved words, proof or a reason they
never saw.

Every act is refused after every one of them, with nothing written, and goes
through with the time as it is now. Confirming many leaves the answer out and
confirms the others.

The order of two at the same moment is test_compliance_approval_race.py and
test_compliance_confirm_many_races.py. Real Postgres.
"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timedelta

import pytest
from all_text import ALL_TEXT
from compliance_acts import REASON, approve, change, shown_at
from proof_world import (
    MET,
    NOT_MET,
    WORDS,
    Bid,
    acts,
    certificate,
    check,
    join,
    new_bid,
    proof,
    requirement,
    reword,
    state_version,
    stored,
)
from tenderos_backend.db.models.compliance import ComplianceEntry
from tenderos_backend.domain.services import compliance_service
from tenderos_backend.domain.services.compliance_service import (
    ComplianceEntryChangedError,
    ComplianceEntryNotFoundError,
    LeftOut,
)

pytestmark = pytest.mark.asyncio

SECOND_WORDS = WORDS.replace("27001", "9001")
THIRD_WORDS = WORDS.replace("27001", "20000")


@dataclass(frozen=True)
class Answer:
    """One answer, "met" and citing "Seen", and the requirement next to it,
    answered the same, that a join can take in."""

    bid: Bid
    requirement_id: uuid.UUID
    entry_id: uuid.UUID
    seen: uuid.UUID
    neighbour: uuid.UUID
    neighbours_entry_id: uuid.UUID


async def _tenderos() -> Answer:
    """TenderOS's answers, which nobody has confirmed."""
    bid = await new_bid()
    seen = await certificate(bid, "Seen")
    requirement_id, neighbour = await requirement(bid), await requirement(bid, "ELG-002")
    return Answer(
        bid=bid,
        requirement_id=requirement_id,
        entry_id=await check(bid, requirement_id, MET, [seen]),
        seen=seen,
        neighbour=neighbour,
        neighbours_entry_id=await check(bid, neighbour, MET, [seen]),
    )


async def _persons() -> Answer:
    """The same, and a person has given their own reason for each."""
    answer = await _tenderos()
    for entry_id in (answer.entry_id, answer.neighbours_entry_id):
        await change(entry_id, reason="A person: held.")
    return answer


STARTS = {"tenderos-answer": _tenderos, "a-persons-answer": _persons}


# --- what happened since the page read it -----------------------------------

Event = Callable[[Answer], Awaitable[object]]


async def _nothing(answer: Answer) -> None:
    """Nothing had happened before the page read the answer."""


async def _edited(answer: Answer) -> None:
    await reword(answer.bid, answer.requirement_id, SECOND_WORDS)


async def _edited_again(answer: Answer) -> None:
    await reword(answer.bid, answer.requirement_id, THIRD_WORDS)


async def _checked_the_same(answer: Answer) -> None:
    await check(answer.bid, answer.requirement_id, MET, [answer.seen])


async def _checked_otherwise(answer: Answer) -> None:
    await check(answer.bid, answer.requirement_id, NOT_MET, [answer.seen])


async def _colleagues_reason(answer: Answer) -> None:
    await change(answer.entry_id, reason="A colleague: held, for another reason.")


async def _joined(answer: Answer) -> None:
    await join(answer.bid, answer.requirement_id, answer.neighbour)


# Each: what came before the page read the answer, and what came after.
SINCE: dict[str, tuple[Event, Event]] = {
    "the-words-were-edited": (_nothing, _edited),
    "the-words-were-edited-a-second-time": (_edited, _edited_again),
    "a-check-said-the-same": (_nothing, _checked_the_same),
    "a-check-said-something-else": (_nothing, _checked_otherwise),
    "a-colleague-gave-another-reason": (_nothing, _colleagues_reason),
    "it-was-joined-with-another": (_nothing, _joined),
}


# --- the acts ----------------------------------------------------------------

Act = Callable[[uuid.UUID, datetime], Awaitable[ComplianceEntry]]


async def _approve(entry_id: uuid.UUID, shown: datetime) -> ComplianceEntry:
    return await compliance_service.approve_compliance_entry(
        entry_id, uuid.uuid4(), shown_updated_at=shown, access=ALL_TEXT
    )


async def _change(entry_id: uuid.UUID, shown: datetime) -> ComplianceEntry:
    return await compliance_service.override_compliance_entry(
        entry_id,
        uuid.uuid4(),
        shown_updated_at=shown,
        access=ALL_TEXT,
        status=NOT_MET,
        reasoning_summary=REASON,
    )


async def _take(entry_id: uuid.UUID, shown: datetime) -> ComplianceEntry:
    return await compliance_service.take_tenderos_answer(
        entry_id, uuid.uuid4(), shown_updated_at=shown, access=ALL_TEXT
    )


async def _confirm(bid: Bid, shown: dict[uuid.UUID, datetime]):
    return await compliance_service.confirm_compliance_entries(
        bid.tender, uuid.uuid4(), shown, access=ALL_TEXT
    )


async def _everything(answer: Answer) -> dict[str, object]:
    """All that an act on this answer could write."""
    entry = await stored(answer.entry_id)
    return {
        "row": {c.name: getattr(entry, c.name) for c in ComplianceEntry.__table__.columns},
        "proof": await proof(answer.entry_id),
        "acts": await acts(answer.entry_id),
        "version": await state_version(answer.bid),
    }


@pytest.mark.parametrize("start", STARTS.values(), ids=STARTS)
@pytest.mark.parametrize("act", [_approve, _change, _take], ids=["approve", "change", "take"])
@pytest.mark.parametrize(("before", "since"), SINCE.values(), ids=SINCE)
async def test_an_act_on_an_older_answer_is_refused_and_writes_nothing(
    start: Callable[[], Awaitable[Answer]], act: Act, before: Event, since: Event
):
    answer = await start()
    await before(answer)
    page = await shown_at(answer.entry_id)
    await since(answer)
    there = await _everything(answer)

    with pytest.raises(ComplianceEntryChangedError) as refused:
        await act(answer.entry_id, page)

    assert refused.value.current_status == (await stored(answer.entry_id)).status
    assert await _everything(answer) == there


@pytest.mark.parametrize("act", [_approve, _change], ids=["approve", "change"])
@pytest.mark.parametrize(("before", "since"), SINCE.values(), ids=SINCE)
async def test_the_same_act_goes_through_once_the_page_has_read_it_again(
    act: Act, before: Event, since: Event
):
    """So it was refused for the time and for nothing else."""
    answer = await _tenderos()
    await before(answer)
    await since(answer)

    done = await act(answer.entry_id, await shown_at(answer.entry_id))

    assert done.human_approved is True
    assert done.requirement_changed_at is None


@pytest.mark.parametrize("act", [_approve, _change, _take], ids=["approve", "change", "take"])
@pytest.mark.parametrize("off_by", [-1, 1], ids=["a-microsecond-early", "a-microsecond-late"])
async def test_a_time_that_is_nearly_right_is_another_answer(act: Act, off_by: int):
    answer = await _persons()
    page = await shown_at(answer.entry_id) + timedelta(microseconds=off_by)

    with pytest.raises(ComplianceEntryChangedError):
        await act(answer.entry_id, page)


async def test_a_second_click_names_the_answer_from_before_the_first():
    answer = await _tenderos()
    page = await shown_at(answer.entry_id)
    await _approve(answer.entry_id, page)
    there = await _everything(answer)

    with pytest.raises(ComplianceEntryChangedError):
        await _approve(answer.entry_id, page)
    # Read again, it is approved already: there is nothing to write.
    await approve(answer.entry_id, shows=MET)

    assert await _everything(answer) == there


# --- confirming many ----------------------------------------------------------


@pytest.mark.parametrize(("before", "since"), SINCE.values(), ids=SINCE)
async def test_confirming_many_leaves_an_older_answer_out_and_confirms_the_rest(
    before: Event, since: Event
):
    answer = await _tenderos()
    other = await check(answer.bid, await requirement(answer.bid, "ELG-003"), MET, [answer.seen])
    await before(answer)
    page = {entry_id: await shown_at(entry_id) for entry_id in (answer.entry_id, other)}
    await since(answer)
    there = await _everything(answer)

    done = await _confirm(answer.bid, page)

    # A colleague who gives a reason approves the answer with it. That it is
    # met and approved now is said before that it is not the one shown.
    reason = "already_confirmed" if since is _colleagues_reason else "changed"
    assert done.left_out == [LeftOut(answer.entry_id, reason)]
    assert [entry.id for entry in done.confirmed] == [other]
    after = await _everything(answer)
    # The other one's bump is the only thing that moved.
    assert after == {**there, "version": there["version"] + 1}


async def test_an_answer_that_a_join_took_away_is_not_there():
    """The neighbour's own answer went with the join."""
    answer = await _tenderos()
    away = answer.neighbours_entry_id
    page = await shown_at(away)
    await _joined(answer)

    for act in (_approve, _change, _take):
        with pytest.raises(ComplianceEntryNotFoundError):
            await act(away, page)
    done = await _confirm(answer.bid, {away: page})
    assert (done.confirmed, done.left_out) == ([], [LeftOut(away, "gone")])
