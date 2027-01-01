"""An answer written after reading a money paper: who may read it, who may act
on it, and which papers it goes on being written from (migration 069,
domain/services/closed_answers.py).

The rule: what was read is closed, cited or not. Each check stores the
company papers the model was given, and the kind each has when somebody asks
decides whether the sentence is open to them. So the tests come in three
groups: what is stored and when it moves, what each role reads, and what each
act asks before it writes anything.

The papers are read out of the table itself (company_papers.papers_stored).
The same rule over HTTP is in tests/route/: test_money_paper_text.py has the
answers, their traces and the acts, and test_read_access_matrix.py looks for
the figures in every read there is. Every value is made up.
"""

import asyncio
import logging
import uuid

import pytest
from _lock_waits import first_then_second, pause_once
from all_text import ALL_TEXT
from company_papers import (
    ACCOUNTS,
    ACCOUNTS_NAME,
    FIGURE,
    POLICY,
    POLICY_NAME,
    Paper,
    check_reading,
    found,
    paper,
    papers_stored,
    set_kind,
)
from compliance_acts import REASON, approve, change, shown_at, take
from proof_world import (
    MET,
    NO_PROOF_FOUND,
    NOT_MET,
    Bid,
    acts,
    certificate,
    join,
    new_bid,
    proof,
    requirement,
    state_version,
    stored,
)
from readers import text_access
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.core.enums import Role
from tenderos_backend.db.repositories.compliance import ComplianceRepository
from tenderos_backend.db.repositories.compliance_papers import CompliancePaperRepository
from tenderos_backend.domain.services import compliance_answers, compliance_service
from tenderos_backend.domain.services.closed_answers import AnswerAsRead, as_read
from tenderos_backend.domain.services.compliance_service import (
    ComplianceAnswerClosedError,
    ComplianceEntryChangedError,
)

pytestmark = pytest.mark.asyncio

SAYS = f"TenderOS: turnover averaged {FIGURE}."
ASKS = f"Does {FIGURE} meet what you ask for?"
OPENS_MONEY = {
    Role.BID_MANAGER,
    Role.COMMERCIAL_REVIEWER,
    Role.APPROVER,
    Role.ADMIN,
}
ARCHITECT = text_access(Role.SOLUTION_ARCHITECT)


async def _read_by(entry_id: uuid.UUID, role: Role) -> AnswerAsRead:
    """The answer as the compliance reads serve it to this role."""
    [now] = await compliance_answers.answers_now([entry_id])
    return as_read(now.entry, now.facts.papers, now.facts.question, access=text_access(role))


async def _is_open(entry_id: uuid.UUID) -> tuple[bool, bool]:
    """Whether an architect reads the answer in effect, and TenderOS's
    latest."""
    read = await _read_by(entry_id, Role.SOLUTION_ARCHITECT)
    return not read.answer_closed, not read.latest_closed


def _the_check_reads(monkeypatch: pytest.MonkeyPatch, *given: Paper, during=None) -> None:
    """The evaluation's search finds these papers, and its model answers from
    them and names none. `during` runs while the model is asked."""

    async def _search(*_args, **_kwargs):
        return [found(one) for one in given]

    async def _propose(*_args, **_kwargs):
        if during is not None:
            await during()
        return ComplianceProposal(
            status=NOT_MET, evidence_refs=[], confidence=0.5, reasoning_summary=SAYS
        )

    monkeypatch.setattr(compliance_service, "search_company_knowledge", _search)
    monkeypatch.setattr(compliance_service, "propose_compliance", _propose)


async def _evaluate(requirement_id: uuid.UUID) -> uuid.UUID:
    entry = await compliance_service.evaluate_compliance_for_requirement(
        FakeLLMClient(), "made-up-model", requirement_id
    )
    return entry.id


# --- what a check stores ----------------------------------------------------


async def test_a_check_stores_every_company_paper_the_model_was_given(monkeypatch):
    """None of them cited, and the ordinary one too: its kind can be
    corrected to a money paper's later. A resume is not a company's paper."""
    bid = await new_bid()
    accounts = await paper(bid.org)
    policy = await paper(bid.org, POLICY, POLICY_NAME, words="We write our work down.")
    resume = await paper(bid.org, "resume", "A made up resume", words="Ten years of Java.")
    _the_check_reads(monkeypatch, accounts, policy, resume)

    entry_id = await _evaluate(await requirement(bid))

    assert await papers_stored(entry_id) == (
        [ACCOUNTS_NAME, POLICY_NAME],
        [ACCOUNTS_NAME, POLICY_NAME],
    )
    assert await proof(entry_id) == ([], [])


async def test_the_second_of_two_first_answers_stores_its_papers_too(monkeypatch, caplog):
    """Its insert meets the other's, so it is written again as a second
    answer (test_compliance_check_races.py). It was still written from the
    accounts."""
    bid = await new_bid()
    requirement_id = await requirement(bid)
    _the_check_reads(monkeypatch, await paper(bid.org))
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "create_compliance_entry", after=True
    )

    with caplog.at_level(logging.INFO, logger=compliance_service.__name__):
        first, entry_id, _ = await first_then_second(
            asyncio.create_task(check_reading(bid, requirement_id, NOT_MET, says="The first.")),
            reached,
            release,
            lambda: _evaluate(requirement_id),
            "the second first answer did not wait for the first",
        )

    assert first == entry_id, (first, entry_id)
    assert [r for r in caplog.records if "persisting this answer again" in r.getMessage()]
    assert (await stored(entry_id)).reasoning_summary == SAYS
    assert await papers_stored(entry_id) == ([ACCOUNTS_NAME], [ACCOUNTS_NAME])


async def test_a_later_check_that_read_no_money_paper_opens_the_answer():
    bid = await new_bid()
    requirement_id = await requirement(bid)
    entry_id = await check_reading(bid, requirement_id, NOT_MET, read=[await paper(bid.org)])
    assert await _is_open(entry_id) == (False, False)

    await check_reading(bid, requirement_id, NOT_MET, says="TenderOS: nothing was found.")

    assert await papers_stored(entry_id) == ([], [])
    assert await _is_open(entry_id) == (True, True)


async def test_a_check_under_a_persons_answer_moves_only_its_own_papers():
    bid = await new_bid()
    requirement_id = await requirement(bid)
    old, both, new = [await paper(bid.org, name=name) for name in ("Old", "Both", "New")]
    entry_id = await check_reading(bid, requirement_id, NOT_MET, read=[old, both])
    await change(entry_id)

    await check_reading(bid, requirement_id, NOT_MET, read=[both, new])
    assert await papers_stored(entry_id) == (["Both", "Old"], ["Both", "New"])

    # And one that reads none leaves the person's as they are.
    await check_reading(bid, requirement_id, NOT_MET)
    assert await papers_stored(entry_id) == (["Both", "Old"], [])


@pytest.mark.parametrize("first_answer", [True, False])
async def test_a_failure_between_the_sentence_and_its_papers_leaves_neither(
    monkeypatch, first_answer: bool
):
    """There is no moment when the sentence is there and its papers are not:
    one transaction, so a check that dies between the two wrote nothing."""
    bid = await new_bid()
    requirement_id = await requirement(bid)
    if not first_answer:
        await check_reading(bid, requirement_id, NOT_MET, says="The sentence before.")
    accounts = await paper(bid.org)

    async def _dies(*_args, **_kwargs):
        raise RuntimeError("the worker died here")

    with monkeypatch.context() as broken:
        broken.setattr(CompliancePaperRepository, "set_latest_papers", _dies)
        with pytest.raises(RuntimeError, match="died here"):
            await check_reading(bid, requirement_id, MET, cites=[accounts])

    [answer] = await compliance_answers.answers_of_bid(bid.tender) or [None]
    if first_answer:
        assert answer is None
        return
    assert answer is not None
    assert answer.entry.reasoning_summary == "The sentence before."
    assert answer.entry.automated_reasoning_summary == "The sentence before."
    assert answer.entry.status == NOT_MET
    assert await proof(answer.entry.id) == ([], [])
    assert await papers_stored(answer.entry.id) == ([], [])


# --- who reads it -----------------------------------------------------------


@pytest.mark.parametrize("cited", [True, False], ids=["cited", "only_read"])
@pytest.mark.parametrize("role", list(Role))
async def test_what_was_read_is_closed_to_who_may_not_open_it(role: Role, cited: bool):
    bid = await new_bid()
    accounts = await paper(bid.org)
    entry_id = await check_reading(
        bid,
        await requirement(bid),
        MET if cited else NOT_MET,
        asks=ASKS,
        says=SAYS,
        **{"cites" if cited else "read": [accounts]},
    )

    read = await _read_by(entry_id, role)

    opens = role in OPENS_MONEY
    assert read.reasoning_summary == (SAYS if opens else None)
    assert read.automated_reasoning_summary == (SAYS if opens else None)
    assert read.question == (ASKS if opens else None)
    assert (read.answer_closed, read.latest_closed, read.question_closed) == (not opens,) * 3
    # Everybody is told which paper it is, and whether it is cited.
    assert [(p.name, p.kind, p.cited, p.cited_by_latest) for p in read.money_papers] == [
        (ACCOUNTS_NAME, ACCOUNTS, cited, cited)
    ]


@pytest.mark.parametrize("role", list(Role))
async def test_an_ordinary_paper_closes_nothing(role: Role):
    bid = await new_bid()
    policy = await paper(bid.org, POLICY, POLICY_NAME)
    entry_id = await check_reading(bid, await requirement(bid), MET, cites=[policy], asks=ASKS)

    read = await _read_by(entry_id, role)

    assert (read.reasoning_summary, read.question) == (SAYS, ASKS)
    assert (read.answer_closed, read.latest_closed, read.question_closed) == (False,) * 3
    assert read.money_papers == []


async def test_no_question_is_not_a_closed_one():
    bid = await new_bid()
    entry_id = await check_reading(
        bid, await requirement(bid), NOT_MET, read=[await paper(bid.org)]
    )
    read = await _read_by(entry_id, Role.SOLUTION_ARCHITECT)
    assert (read.question, read.question_closed) == (None, False)


async def test_an_answer_follows_the_kind_the_paper_has_now():
    """Both ways, at once, and without another check."""
    bid = await new_bid()
    put_in_as_a_policy = await paper(bid.org, POLICY)
    entry_id = await check_reading(
        bid, await requirement(bid), NOT_MET, read=[put_in_as_a_policy], asks=ASKS
    )
    assert await _is_open(entry_id) == (True, True)

    await set_kind(put_in_as_a_policy, ACCOUNTS)
    assert await _is_open(entry_id) == (False, False)
    with pytest.raises(ComplianceAnswerClosedError):
        await approve(entry_id, shows=NOT_MET, access=ARCHITECT)

    await set_kind(put_in_as_a_policy, POLICY)
    assert await _is_open(entry_id) == (True, True)
    await approve(entry_id, shows=NOT_MET, access=ARCHITECT)


# --- the papers move with the answer ----------------------------------------


async def _reads_then_answers(
    in_effect: bool, latest: bool, asks: str | None = None
) -> tuple[Bid, uuid.UUID, uuid.UUID, Paper]:
    """A person's answer and TenderOS's newer one, each written after reading
    the accounts or not. The newer one says something else, so the person's
    waits for them. `asks`: its question for the client."""
    bid = await new_bid()
    requirement_id = await requirement(bid)
    accounts = await paper(bid.org)
    entry_id = await check_reading(
        bid, requirement_id, NOT_MET, read=[accounts] if in_effect else [], says="The first."
    )
    await change(entry_id)
    await check_reading(
        bid,
        requirement_id,
        NO_PROOF_FOUND,
        read=[accounts] if latest else [],
        says=SAYS,
        asks=asks,
    )
    assert await _is_open(entry_id) == (not in_effect, not latest)
    return bid, requirement_id, entry_id, accounts


@pytest.mark.parametrize(("in_effect", "latest"), [(True, False), (False, True)])
async def test_a_question_closes_with_the_answer_that_asks_it(in_effect: bool, latest: bool):
    """It is TenderOS's latest answer's, whatever a person's was written
    from."""
    _, _, entry_id, _ = await _reads_then_answers(in_effect, latest, asks=ASKS)

    read = await _read_by(entry_id, Role.SOLUTION_ARCHITECT)

    assert (read.question, read.question_closed) == ((None, True) if latest else (ASKS, False))


async def test_taking_tenderos_answer_takes_its_papers():
    _, _, entry_id, _ = await _reads_then_answers(in_effect=False, latest=True)

    await take(entry_id)

    assert (await stored(entry_id)).reasoning_summary == SAYS
    assert await papers_stored(entry_id) == ([ACCOUNTS_NAME], [ACCOUNTS_NAME])
    assert await _is_open(entry_id) == (False, False)


async def test_taking_tenderos_answer_drops_the_papers_of_the_one_given_up():
    _, _, entry_id, _ = await _reads_then_answers(in_effect=True, latest=False)

    await take(entry_id)

    assert await papers_stored(entry_id) == ([], [])
    assert await _is_open(entry_id) == (True, True)


async def test_a_persons_reason_can_speak_of_every_paper_of_the_answer():
    """Whoever gives a reason could read both answers. So it closes when
    either was written from the accounts, whatever the reason says, and
    whether or not the proof moved."""
    bid = await new_bid()
    requirement_id = await requirement(bid)
    old, new = await paper(bid.org, name="Old"), await paper(bid.org, name="New")
    held = await certificate(bid, "Held")
    entry_id = await check_reading(bid, requirement_id, MET, certificates=[held], read=[old])
    await change(entry_id)
    # The same answer again, so nothing is opened and no proof will move.
    await check_reading(bid, requirement_id, MET, certificates=[held], read=[new])
    assert await papers_stored(entry_id) == (["Old"], ["New"])
    before = await proof(entry_id)

    await change(entry_id, reason=f"A person: {FIGURE} is enough.")

    assert await papers_stored(entry_id) == (["New", "Old"], ["New"])
    assert await proof(entry_id) == before

    # The next check moves TenderOS's own only, so the reason stays closed.
    await check_reading(bid, requirement_id, MET, certificates=[held])
    assert await papers_stored(entry_id) == (["New", "Old"], [])
    assert await _is_open(entry_id) == (False, True)


async def test_confirming_an_answer_moves_no_paper():
    _, _, entry_id, _ = await _reads_then_answers(in_effect=False, latest=True)
    await approve(entry_id, shows=NOT_MET)
    assert await papers_stored(entry_id) == ([], [ACCOUNTS_NAME])


async def test_a_join_keeps_each_paper_in_the_sets_it_was_in():
    """A is in one set of the kept answer and in the other of a dropped one,
    and B between the two dropped ones. C and D are in one set only."""
    bid = await new_bid()
    first, second, third = [await requirement(bid, f"ELG-00{n}") for n in (1, 2, 3)]
    a, b, c, d = [await paper(bid.org, name=name) for name in "ABCD"]

    async def a_persons_answer(of: uuid.UUID, rests_on: list, latest: list) -> uuid.UUID:
        entry = await check_reading(bid, of, NOT_MET, read=rests_on)
        await change(entry)
        await check_reading(bid, of, NOT_MET, read=latest)
        return entry

    kept = await a_persons_answer(first, [a], [])
    dropped = await a_persons_answer(second, [b, c], [a])
    also_dropped = await a_persons_answer(third, [], [b, d])
    assert await papers_stored(kept) == (["A"], [])
    assert await papers_stored(dropped) == (["B", "C"], ["A"])
    assert await papers_stored(also_dropped) == ([], ["B", "D"])

    await join(bid, first, second, third)

    assert await papers_stored(kept) == (["A", "B", "C"], ["A", "B", "D"])


async def test_a_join_closes_an_answer_that_was_open():
    bid = await new_bid()
    first, second = await requirement(bid), await requirement(bid, "ELG-002")
    kept = await check_reading(bid, first, NOT_MET, says="TenderOS: nothing was found.")
    await check_reading(bid, second, NOT_MET, read=[await paper(bid.org)])
    assert await _is_open(kept) == (True, True)

    await join(bid, first, second)

    assert await _is_open(kept) == (False, False)


# --- who acts on it ---------------------------------------------------------


@pytest.mark.parametrize(
    ("act", "in_effect", "latest", "refused"),
    [
        # Confirming speaks for the answer in effect.
        ("confirm", True, False, True),
        ("confirm", False, True, False),
        # Taking puts TenderOS's latest in effect.
        ("take", True, False, False),
        ("take", False, True, True),
        # Changing is done with both in front of the person.
        ("change", True, False, True),
        ("change", False, True, True),
        ("change", False, False, False),
    ],
)
async def test_nobody_acts_on_an_answer_they_cannot_read(
    act: str, in_effect: bool, latest: bool, refused: bool
):
    bid, _, entry_id, _ = await _reads_then_answers(in_effect, latest)
    person = uuid.uuid4()

    async def _act(access):
        if act == "confirm":
            return await approve(entry_id, person, shows=NOT_MET, access=access)
        if act == "take":
            return await take(entry_id, person, access=access)
        return await change(entry_id, person, reason="Another reason.", access=access)

    async def _all_of_it():
        entry = await stored(entry_id)
        columns = {c.key: getattr(entry, c.key) for c in entry.__table__.columns}
        return (
            columns,
            await acts(entry_id),
            await papers_stored(entry_id),
            await proof(entry_id),
            await state_version(bid),
        )

    before = await _all_of_it()
    if not refused:
        await _act(ARCHITECT)
        assert (await acts(entry_id))[-1][1] == str(person)
        return

    with pytest.raises(ComplianceAnswerClosedError) as raised:
        await _act(ARCHITECT)
    assert [one.name for one in raised.value.papers] == [ACCOUNTS_NAME]
    # Its words go to a log, so it names neither the paper nor what it says.
    assert ACCOUNTS_NAME not in str(raised.value)
    assert await _all_of_it() == before

    # A bid manager does the same thing.
    await _act(text_access(Role.BID_MANAGER))
    assert (await acts(entry_id))[-1][1] == str(person)


@pytest.mark.parametrize("act", ["confirm", "take", "change"])
async def test_an_old_page_is_told_so_before_anything_else(act: str):
    """The same order as in confirming many: what the person saw is gone, so
    whether they may read it says nothing yet."""
    bid, requirement_id, entry_id, accounts = await _reads_then_answers(True, True)
    saw = await shown_at(entry_id)
    await check_reading(bid, requirement_id, NOT_MET, read=[accounts])

    with pytest.raises(ComplianceEntryChangedError):
        if act == "confirm":
            await compliance_service.approve_compliance_entry(
                entry_id, uuid.uuid4(), shown_updated_at=saw, access=ARCHITECT
            )
        elif act == "take":
            await compliance_service.take_tenderos_answer(
                entry_id, uuid.uuid4(), shown_updated_at=saw, access=ARCHITECT
            )
        else:
            await compliance_service.override_compliance_entry(
                entry_id,
                uuid.uuid4(),
                shown_updated_at=saw,
                access=ARCHITECT,
                reasoning_summary=REASON,
            )


async def test_confirming_many_leaves_out_what_the_person_cannot_read():
    """One opens to them, one is closed, one is closed and changed since, and
    one is closed and confirmed already: the first reason is the one said."""
    bid = await new_bid()
    policy = await paper(bid.org, POLICY, POLICY_NAME)
    accounts = await paper(bid.org)
    is_open, closed, changed, confirmed = [
        await check_reading(bid, await requirement(bid, f"ELG-00{n}"), MET, cites=[cited])
        for n, cited in enumerate((policy, accounts, accounts, accounts), start=1)
    ]
    await approve(confirmed, shows=MET)
    shown = {one: await shown_at(one) for one in (is_open, closed, changed, confirmed)}
    changed_requirement = (await stored(changed)).requirement_id
    await check_reading(bid, changed_requirement, MET, cites=[accounts])

    async def _confirm(access):
        done = await compliance_service.confirm_compliance_entries(
            bid.tender, uuid.uuid4(), shown, access=access
        )
        return (
            [entry.id for entry in done.confirmed],
            {one.compliance_entry_id: one.reason for one in done.left_out},
        )

    assert await _confirm(ARCHITECT) == (
        [is_open],
        {closed: "proof_is_closed", changed: "changed", confirmed: "already_confirmed"},
    )
    assert (await stored(closed)).human_approved is False
    # A bid manager confirms the one that was closed.
    assert await _confirm(ALL_TEXT) == (
        [closed],
        {is_open: "already_confirmed", changed: "changed", confirmed: "already_confirmed"},
    )


# --- two at once ------------------------------------------------------------


async def test_a_read_beside_a_check_pairs_a_sentence_with_its_own_papers(monkeypatch):
    """The read has the row and has not read its papers yet when a check that
    reads no money paper commits. Without one snapshot for both, the old
    sentence would be served with the new answer's papers: none."""
    bid = await new_bid()
    requirement_id = await requirement(bid)
    entry_id = await check_reading(bid, requirement_id, NOT_MET, read=[await paper(bid.org)])

    for read in (
        lambda: compliance_answers.answers_now([entry_id]),
        lambda: compliance_answers.answers_of_bid(bid.tender),
        lambda: compliance_service.get_compliance_trace(entry_id, access=ARCHITECT),
    ):
        await check_reading(
            bid, requirement_id, NOT_MET, read=[await paper(bid.org)], says=SAYS, asks=ASKS
        )
        with monkeypatch.context() as paused:
            reached, release = pause_once(
                paused, CompliancePaperRepository, "papers_of", after=False
            )
            reading = asyncio.create_task(read())
            try:
                await asyncio.wait_for(reached.wait(), timeout=10)
                await check_reading(bid, requirement_id, NOT_MET, says="TenderOS: nothing.")
            finally:
                release.set()
            seen = await asyncio.wait_for(reading, timeout=10)
        if isinstance(seen, list):
            [now] = seen
            assert now.entry.reasoning_summary == SAYS
            seen = as_read(now.entry, now.facts.papers, now.facts.question, access=ARCHITECT)
        assert (seen.reasoning_summary, seen.answer_closed) == (None, True)
        assert (seen.automated_reasoning_summary, seen.latest_closed) == (None, True)


async def test_a_confirm_that_meets_a_check_is_judged_by_what_the_check_left(monkeypatch):
    """The check holds the row with its papers not stored yet. The confirm
    waits, and then what it saw is gone."""
    bid = await new_bid()
    requirement_id = await requirement(bid)
    held = await certificate(bid, "Held")
    entry_id = await check_reading(bid, requirement_id, MET, certificates=[held])
    accounts = await paper(bid.org)
    reached, release = pause_once(
        monkeypatch, CompliancePaperRepository, "set_latest_papers", after=False
    )

    checked, confirmed, waiting_sql = await first_then_second(
        asyncio.create_task(
            check_reading(bid, requirement_id, MET, certificates=[held], read=[accounts])
        ),
        reached,
        release,
        lambda: approve(entry_id, shows=MET, access=ARCHITECT),
        "the confirm did not wait for the check",
    )

    assert checked == entry_id, checked
    assert isinstance(confirmed, ComplianceEntryChangedError), confirmed
    assert any("compliance_entries" in q and "FOR " in q for q in waiting_sql), waiting_sql
    assert (await stored(entry_id)).human_approved is False
    assert await papers_stored(entry_id) == ([ACCOUNTS_NAME], [ACCOUNTS_NAME])


async def test_a_kind_corrected_while_an_answer_is_confirmed(monkeypatch):
    """The confirm read the paper's kind first, so the answer was theirs to
    confirm then. It is closed to them from the next read on."""
    bid = await new_bid()
    put_in_as_a_policy = await paper(bid.org, POLICY)
    entry_id = await check_reading(bid, await requirement(bid), MET, cites=[put_in_as_a_policy])
    reached, release = pause_once(monkeypatch, CompliancePaperRepository, "papers_of", after=True)

    confirming = asyncio.create_task(approve(entry_id, shows=MET, access=ARCHITECT))
    try:
        await asyncio.wait_for(reached.wait(), timeout=10)
        # Nobody waits: the kind is on the document's row, which the confirm
        # does not hold.
        await asyncio.wait_for(set_kind(put_in_as_a_policy, ACCOUNTS), timeout=10)
    finally:
        release.set()
    confirmed = await asyncio.wait_for(confirming, timeout=10)

    assert confirmed.human_approved is True
    assert await _is_open(entry_id) == (False, False)


async def test_a_kind_corrected_while_a_check_runs_closes_its_answer(monkeypatch):
    """The check stores the paper, not its kind."""
    bid = await new_bid()
    put_in_as_a_policy = await paper(bid.org, POLICY)
    _the_check_reads(
        monkeypatch, put_in_as_a_policy, during=lambda: set_kind(put_in_as_a_policy, ACCOUNTS)
    )

    entry_id = await _evaluate(await requirement(bid))

    assert (await stored(entry_id)).reasoning_summary == SAYS
    assert await _is_open(entry_id) == (False, False)
