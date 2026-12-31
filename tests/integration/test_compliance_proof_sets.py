"""What an answer rests on (migration 067): the two sets of proof an entry
has, and what moves each.

- in effect: what the answer in effect rests on. TenderOS's own answer rests
  on what its latest answer cites and on nothing older. A person's rests on
  what it was given on until they answer again.
- the latest: what TenderOS's latest answer cites, whoever's answer is in
  effect, so the new proof can be shown beside a person's.

Before 067 a link was only ever added, so an answer kept the proof of every
earlier one. The table of what moves each set is here, one test a row; that
every reader takes the first set is test_compliance_proof_readers.py, and two
writers at once is test_compliance_proof_races.py.

Real Postgres. Only the search and the model call are left out
(tests/proof_world.py).
"""

import uuid

import pytest
from all_text import ALL_TEXT
from compliance_acts import approve, change, take
from proof_world import (
    MET,
    NO_PROOF_FOUND,
    NOT_MET,
    WORDS,
    Bid,
    certificate,
    check,
    new_bid,
    proof,
    requirement,
    state_version,
    stored,
)
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import compliance_service, requirement_service

pytestmark = pytest.mark.asyncio

OTHER_WORDS = WORDS.replace("27001", "9001")


async def _edit(bid: Bid, requirement_id: uuid.UUID, words: str) -> None:
    await requirement_service.patch_requirement(
        requirement_id, bid.org, uuid.uuid4(), requirement_text=words
    )


# --- TenderOS answers -------------------------------------------------------


@pytest.mark.parametrize("confirmed", [False, True], ids=["not-confirmed", "confirmed"])
async def test_its_own_answer_rests_on_what_the_latest_one_cites(confirmed: bool):
    """Also when a person confirmed the earlier one: it is still TenderOS's
    answer. It says the same, so it stays confirmed."""
    bid = await new_bid()
    requirement_id = await requirement(bid)
    kept, dropped = await certificate(bid, "Kept"), await certificate(bid, "Dropped")
    new = await certificate(bid, "New")
    entry_id = await check(bid, requirement_id, MET, [dropped, kept])
    assert await proof(entry_id) == (["Dropped", "Kept"], ["Dropped", "Kept"])
    if confirmed:
        await approve(entry_id, shows=MET)

    await check(bid, requirement_id, MET, [new, kept])

    assert await proof(entry_id) == (["Kept", "New"], ["Kept", "New"])
    entry = await stored(entry_id)
    assert (entry.decided_by, entry.human_approved) == ("analysis", confirmed)


async def test_its_own_answer_that_cites_nothing_rests_on_nothing():
    bid = await new_bid()
    requirement_id = await requirement(bid)
    entry_id = await check(bid, requirement_id, MET, [await certificate(bid, "Before")])

    await check(bid, requirement_id, NO_PROOF_FOUND, [])

    assert await proof(entry_id) == ([], [])
    # The proof row itself stays: a claim may cite it.
    async with UnitOfWork() as uow:
        assert len(await uow.compliance.list_evidence_links_for_tender(bid.tender)) == 1


async def test_under_a_persons_answer_only_the_latest_set_moves():
    bid = await new_bid()
    requirement_id = await requirement(bid)
    seen, later = await certificate(bid, "Seen"), await certificate(bid, "Later")
    entry_id = await check(bid, requirement_id, MET, [seen])
    await change(entry_id, reason="A person: held and checked.")

    async def checked_again(status: str, *cites: uuid.UUID) -> tuple[list[str], list[str]]:
        await check(bid, requirement_id, status, list(cites))
        assert (await stored(entry_id)).decided_by == "reviewer"
        return await proof(entry_id)

    # Other proof, both, none, then the person's own again: theirs is never
    # taken away nor added to, whether or not the answer was opened again.
    assert await checked_again(MET, later) == (["Seen"], ["Later"])
    assert await checked_again(NOT_MET, later, seen) == (["Seen"], ["Later", "Seen"])
    assert await checked_again(NO_PROOF_FOUND) == (["Seen"], [])
    assert await checked_again(MET, seen) == (["Seen"], ["Seen"])


# --- a person answers -------------------------------------------------------


async def _a_persons_answer_and_a_newer_one(newer_status: str) -> tuple[Bid, uuid.UUID, uuid.UUID]:
    """A person changed a met answer, resting on "Seen"; TenderOS answered
    again, citing "Later". Opened again when the newer status differs.
    Returns the bid, the requirement and the entry."""
    bid = await new_bid()
    requirement_id = await requirement(bid)
    seen, later = await certificate(bid, "Seen"), await certificate(bid, "Later")
    entry_id = await check(bid, requirement_id, MET, [seen])
    await change(entry_id, reason="A person: held and checked.")
    await check(bid, requirement_id, newer_status, [later])
    assert await proof(entry_id) == (["Seen"], ["Later"]), "the premise"
    assert (await stored(entry_id)).human_approved is (newer_status == MET), "the premise"
    return bid, requirement_id, entry_id


async def test_confirming_an_answer_opened_again_keeps_its_own_proof():
    _, _, entry_id = await _a_persons_answer_and_a_newer_one(NOT_MET)

    await approve(entry_id, shows=MET)

    assert await proof(entry_id) == (["Seen"], ["Later"])


@pytest.mark.parametrize("opened_again", [True, False], ids=["opened-again", "not-opened-again"])
@pytest.mark.parametrize("cites", [True, False], ids=["cites-one", "cites-none"])
async def test_taking_tenderos_answer_rests_on_what_it_cites(opened_again: bool, cites: bool):
    """Also when that is nothing: the answer is TenderOS's own afterwards,
    and the person's proof was never what it rests on."""
    bid, requirement_id, entry_id = await _a_persons_answer_and_a_newer_one(MET)
    status = NOT_MET if opened_again else MET
    if cites:
        await check(bid, requirement_id, status, [await certificate(bid, "Newest")])
    else:
        # An answer that cites nothing is never "met", so it differs from the
        # person's and opens it again. They answer "no proof found" too, and
        # keep the proof they had: only TenderOS's answer rests on nothing.
        await check(bid, requirement_id, NO_PROOF_FOUND, [])
        if not opened_again:
            await change(entry_id, status=NO_PROOF_FOUND)
            assert await proof(entry_id) == (["Seen"], []), "the premise"
    latest = ["Newest"] if cites else []
    assert (await proof(entry_id))[1] == latest, "the premise"
    assert (await stored(entry_id)).human_approved is not opened_again, "the premise"

    await take(entry_id)

    assert await proof(entry_id) == (latest, latest)


async def test_a_new_reason_alone_leaves_the_proof_as_it_is():
    """TenderOS found other proof and said the same, so the answer was not
    opened again."""
    _, _, entry_id = await _a_persons_answer_and_a_newer_one(MET)

    await change(entry_id, reason="A person: the same, better said.")

    assert await proof(entry_id) == (["Seen"], ["Later"])


async def test_a_change_of_status_rests_on_what_the_latest_answer_cites():
    _, _, entry_id = await _a_persons_answer_and_a_newer_one(MET)

    await change(entry_id, status="partially_compliant")

    assert await proof(entry_id) == (["Later"], ["Later"])


@pytest.mark.parametrize(
    "answered",
    [{"reason": "A person: still held."}, {"status": MET}, {"status": NOT_MET}],
    ids=["a-reason-alone", "the-same-status", "another-status"],
)
async def test_any_change_of_an_answer_opened_again_rests_on_the_latest(answered: dict):
    _, _, entry_id = await _a_persons_answer_and_a_newer_one(NOT_MET)

    await change(entry_id, **answered)

    assert await proof(entry_id) == (["Later"], ["Later"])


@pytest.mark.parametrize(
    "answered",
    [{"reason": "A person: still held."}, {"status": "partially_compliant"}],
    ids=["a-reason-alone", "another-status"],
)
async def test_a_change_keeps_its_proof_when_the_latest_answer_cites_none(answered: dict):
    """A person does not lose valid proof by answering."""
    bid, requirement_id, entry_id = await _a_persons_answer_and_a_newer_one(NOT_MET)
    await check(bid, requirement_id, NO_PROOF_FOUND, [])
    assert await proof(entry_id) == (["Seen"], [])

    await change(entry_id, **answered)

    assert await proof(entry_id) == (["Seen"], [])
    assert (await stored(entry_id)).human_approved is True


async def test_a_first_change_rests_on_what_the_person_saw():
    bid = await new_bid()
    requirement_id = await requirement(bid)
    entry_id = await check(bid, requirement_id, MET, [await certificate(bid, "Seen")])

    await change(entry_id, status=NOT_MET, reason="A person: it covers another office.")

    assert await proof(entry_id) == (["Seen"], ["Seen"])


# --- the requirement's words change -----------------------------------------


async def test_an_edit_moves_neither_set_and_a_new_reason_waits_for_the_new_words():
    """After an edit the answer waits for a person, and TenderOS's latest is
    still for the older words: nothing new stands beside the person's answer,
    so a new reason keeps their proof. Once TenderOS has answered the words
    there are now, it was opened again."""
    bid, requirement_id, entry_id = await _a_persons_answer_and_a_newer_one(MET)

    await _edit(bid, requirement_id, OTHER_WORDS)
    assert (await stored(entry_id)).human_approved is False
    assert await proof(entry_id) == (["Seen"], ["Later"])
    await change(entry_id, reason="A person: covers the new words too.")
    assert await proof(entry_id) == (["Seen"], ["Later"])

    await _edit(bid, requirement_id, WORDS)
    newest = await certificate(bid, "Newest")
    await check(bid, requirement_id, MET, [newest], words=WORDS)
    assert (await stored(entry_id)).human_approved is False
    assert await proof(entry_id) == (["Seen"], ["Newest"])
    await change(entry_id, reason="A person: and again.")
    assert await proof(entry_id) == (["Newest"], ["Newest"])


# --- requirements are joined and split --------------------------------------


async def test_a_join_keeps_each_link_in_the_sets_it_was_in():
    """A and B are in one set of the kept answer and in the other set of a
    dropped one, and so is E between the two dropped ones. D and F are in one
    set only, wherever they are."""
    bid = await new_bid()
    first, second, third = [await requirement(bid, f"ELG-00{n}") for n in (1, 2, 3)]
    a, b, d, e, f = [await certificate(bid, title) for title in "ABDEF"]

    async def a_persons_answer(of: uuid.UUID, rests_on: list, latest: list) -> uuid.UUID:
        entry = await check(bid, of, MET, rests_on)
        await change(entry, reason="A person: held.")
        await check(bid, of, MET, latest)
        return entry

    kept = await a_persons_answer(first, [a], [b])
    dropped = await a_persons_answer(second, [b, d], [a, e, f])
    also_dropped = await a_persons_answer(third, [e], [f])
    assert await proof(kept) == (["A"], ["B"])
    assert await proof(dropped) == (["B", "D"], ["A", "E", "F"])
    assert await proof(also_dropped) == (["E"], ["F"])

    await requirement_service.merge_requirements(
        [first, second, third], WORDS, "eligibility", True, bid.org, uuid.uuid4()
    )

    assert await proof(kept) == (["A", "B", "D", "E"], ["A", "B", "E", "F"])


async def test_a_splits_first_part_keeps_both_sets():
    bid, requirement_id, entry_id = await _a_persons_answer_and_a_newer_one(MET)

    first, second = await requirement_service.split_requirement(
        requirement_id,
        [
            {"requirement_text": text, "category": "eligibility", "mandatory": True}
            for text in (WORDS, OTHER_WORDS)
        ],
        bid.org,
        uuid.uuid4(),
        expected_text=WORDS,
    )

    assert (await stored(entry_id)).requirement_id == first.id
    assert await proof(entry_id) == (["Seen"], ["Later"])
    async with UnitOfWork() as uow:
        assert await uow.compliance.get_compliance_entry_by_requirement(second.id) is None


async def test_a_link_the_latest_answer_already_cites_can_come_into_effect():
    """Asked of the repository: no service leaves TenderOS's own answer with a
    link in the latest set alone. Taking its answer in place of a person's
    moves the two sets together first."""
    _, _, entry_id = await _a_persons_answer_and_a_newer_one(MET)

    async with UnitOfWork() as uow:
        await uow.compliance.get_compliance_entry_for_update(entry_id)
        latest = await uow.compliance.list_latest_evidence_link_ids(entry_id)
        assert await uow.compliance.set_latest_evidence(entry_id, latest, in_effect=True)
        await uow.commit()

    assert await proof(entry_id) == (["Later"], ["Later"])


# --- the bid's version ------------------------------------------------------


async def test_the_version_moves_with_the_proof_in_effect_and_with_nothing_else():
    """The graph has an edge for each link in effect, so losing one is a
    change like gaining one. The statuses and the confidence are the same
    throughout, and both certificates' rows exist from the start."""
    bid = await new_bid()
    requirement_id = await requirement(bid)
    one, two = await certificate(bid, "One"), await certificate(bid, "Two")
    entry_id = await check(bid, requirement_id, MET, [one, two])

    async def moved_by(act) -> int:
        before = await state_version(bid)
        await act
        return await state_version(bid) - before

    assert await moved_by(check(bid, requirement_id, MET, [one, two])) == 0
    assert await moved_by(check(bid, requirement_id, MET, [one])) == 1
    assert await moved_by(check(bid, requirement_id, MET, [one])) == 0
    assert await moved_by(check(bid, requirement_id, MET, [one, two])) == 1

    # A person's answer: other proof for TenderOS's is no reader's but the
    # trace's.
    await change(entry_id, reason="A person: held.")
    assert await moved_by(check(bid, requirement_id, MET, [two])) == 0
    assert await proof(entry_id) == (["One", "Two"], ["Two"])
    # Their change takes the latest set, and moves the version once.
    assert await moved_by(change(entry_id, status=NOT_MET)) == 1
    assert await proof(entry_id) == (["Two"], ["Two"])


# --- the trace --------------------------------------------------------------


async def test_the_trace_serves_both_sets_side_by_side():
    bid, requirement_id, entry_id = await _a_persons_answer_and_a_newer_one(NOT_MET)

    trace = await compliance_service.get_compliance_trace(entry_id, access=ALL_TEXT)
    assert (trace.status, trace.automated_status, trace.decided_by) == (MET, NOT_MET, "reviewer")
    assert [e.knowledge_item_title for e in trace.evidence] == ["Seen"]
    assert [e.knowledge_item_title for e in trace.automated_evidence] == ["Later"]

    # TenderOS's own answer: one set, served in both, in one order.
    other = await requirement(bid, "ELG-002")
    items = [await certificate(bid, title) for title in ("B", "A", "C")]
    own = await check(bid, other, MET, items)
    trace = await compliance_service.get_compliance_trace(own, access=ALL_TEXT)
    assert sorted(e.knowledge_item_title or "" for e in trace.evidence) == ["A", "B", "C"]
    assert trace.automated_evidence == trace.evidence
