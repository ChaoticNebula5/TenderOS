"""Two writers of an answer's proof at the same moment.

- A check and a person's change of one answer, and a check and a join, in
  both orders: the second waits for the first and is judged against what it
  committed, so a person's proof is never overwritten by a check that began
  before they answered, and a change of an answer the check wrote meanwhile
  is refused.
- Two checks of different requirements that rewrite the same two proof rows:
  they take them by id, whatever order each answer cites them in. In the order
  cited, each held one and waited for the other, and Postgres ended one.
- Two checks that need the same new proof row: one inserts it, the other
  waits and uses it. Looking first and inserting after, the second failed on
  the row's unique key. Two that cite two new proofs in opposite orders take
  them in one order.

No sleeps: the first writer is held inside its transaction and the second is
seen waiting on a lock (_lock_waits.py). Real Postgres.
"""

import asyncio
import uuid

import pytest
from _lock_waits import first_then_second, pause_once
from compliance_acts import change
from proof_world import (
    MET,
    NO_PROOF_FOUND,
    WORDS,
    Bid,
    answer,
    certificate,
    check,
    new_bid,
    offered,
    proof,
    requirement,
    run_out,
    state_version,
    stored,
)
from tenderos_backend.db.repositories.compliance import ComplianceRepository
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import compliance_service, requirement_service

pytestmark = pytest.mark.asyncio


def _waits_on(queries: list[str], table: str) -> bool:
    """One of the waiting statements is a row lock on this table."""
    return any(f"FROM {table}" in " ".join(q.split()) and "FOR " in q for q in queries)


async def _answered_once(bid: Bid) -> tuple[uuid.UUID, uuid.UUID, uuid.UUID]:
    """The requirement, its answer citing "First", and "Second", for the
    check that comes next."""
    requirement_id = await requirement(bid)
    entry_id = await check(bid, requirement_id, MET, [await certificate(bid, "First")])
    return requirement_id, entry_id, await certificate(bid, "Second")


# --- a check and a person's change ------------------------------------------


async def test_a_check_that_meets_a_change_leaves_the_persons_proof_alone(monkeypatch):
    bid = await new_bid()
    requirement_id, entry_id, second = await _answered_once(bid)
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "update_compliance_entry", after=True
    )

    changed, checked, waiting_sql = await first_then_second(
        asyncio.create_task(change(entry_id, reason="A person: held.")),
        reached,
        release,
        lambda: check(bid, requirement_id, MET, [second]),
        "the check did not wait for the change",
    )

    assert not isinstance(changed, BaseException), changed
    assert checked == entry_id, checked
    assert _waits_on(waiting_sql, "compliance_entries"), waiting_sql
    assert (await stored(entry_id)).decided_by == "reviewer"
    assert await proof(entry_id) == (["First"], ["Second"])


async def test_a_change_that_meets_a_check_is_refused(monkeypatch):
    """The person read the answer before the check wrote: they never saw the
    proof it left, although it says the same."""
    bid = await new_bid()
    requirement_id, entry_id, second = await _answered_once(bid)
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "set_latest_evidence", after=True
    )

    checked, changed, waiting_sql = await first_then_second(
        asyncio.create_task(check(bid, requirement_id, MET, [second])),
        reached,
        release,
        lambda: change(entry_id, reason="A person: held."),
        "the change did not wait for the check",
    )

    assert checked == entry_id, checked
    assert isinstance(changed, compliance_service.ComplianceEntryChangedError), changed
    assert changed.current_status == MET
    assert _waits_on(waiting_sql, "compliance_entries"), waiting_sql
    assert (await stored(entry_id)).decided_by == "analysis"
    assert await proof(entry_id) == (["Second"], ["Second"])


# --- a check and a join -----------------------------------------------------


async def _two_to_join(bid: Bid) -> tuple[uuid.UUID, uuid.UUID, uuid.UUID, uuid.UUID]:
    """_answered_once, and another requirement whose answer cites "Other"."""
    requirement_id, entry_id, second = await _answered_once(bid)
    other = await requirement(bid, "ELG-002")
    await check(bid, other, MET, [await certificate(bid, "Other")])
    return requirement_id, entry_id, second, other


def _join(bid: Bid, *requirement_ids: uuid.UUID):
    return requirement_service.merge_requirements(
        list(requirement_ids), WORDS, "eligibility", True, bid.org, uuid.uuid4()
    )


async def test_a_check_that_meets_a_join_answers_for_the_joined_requirement(monkeypatch):
    bid = await new_bid()
    requirement_id, entry_id, second, other = await _two_to_join(bid)
    reached, release = pause_once(monkeypatch, ComplianceRepository, "copy_evidence", after=True)

    joined, checked, waiting_sql = await first_then_second(
        asyncio.create_task(_join(bid, requirement_id, other)),
        reached,
        release,
        lambda: check(bid, requirement_id, MET, [second]),
        "the check did not wait for the join",
    )

    assert not isinstance(joined, BaseException), joined
    assert checked == entry_id, checked
    assert _waits_on(waiting_sql, "compliance_entries"), waiting_sql
    # What the joined answer took over is dropped with the rest.
    assert await proof(entry_id) == (["Second"], ["Second"])


async def test_a_join_that_meets_a_check_takes_what_the_check_left(monkeypatch):
    bid = await new_bid()
    requirement_id, entry_id, second, other = await _two_to_join(bid)
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "set_latest_evidence", after=True
    )

    checked, joined, waiting_sql = await first_then_second(
        asyncio.create_task(check(bid, requirement_id, MET, [second])),
        reached,
        release,
        lambda: _join(bid, requirement_id, other),
        "the join did not wait for the check",
    )

    assert checked == entry_id, checked
    assert not isinstance(joined, BaseException), joined
    assert _waits_on(waiting_sql, "compliance_entries"), waiting_sql
    assert await proof(entry_id) == (["Other", "Second"], ["Other", "Second"])


# --- two checks that rewrite the same proof rows ----------------------------


async def test_two_checks_citing_the_same_proof_in_opposite_orders_both_finish(monkeypatch):
    """Both certificates ran out since they were cited, so each check has to
    rewrite both rows. The first is held after its first row."""
    bid = await new_bid()
    first, second = await requirement(bid, "ELG-001"), await requirement(bid, "ELG-002")
    one, two = await certificate(bid, "One"), await certificate(bid, "Two")
    entries = [await check(bid, r, MET, [one, two]) for r in (first, second)]
    await run_out(one, two)
    first_answer = await answer(bid, NO_PROOF_FOUND, [one, two])
    second_answer = await answer(bid, NO_PROOF_FOUND, [two, one])
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "refresh_evidence_link_signals", after=True
    )

    outcomes = await first_then_second(
        asyncio.create_task(compliance_service.persist_compliance_decision(first, *first_answer)),
        reached,
        release,
        lambda: compliance_service.persist_compliance_decision(second, *second_answer),
        "the second check did not wait for the first",
    )

    assert [getattr(o, "id", o) for o in outcomes[:2]] == entries
    async with UnitOfWork() as uow:
        rows = await uow.compliance.list_evidence_links_for_tender(bid.tender)
    assert [row.validity_status for row in rows] == ["expired", "expired"]


# --- two checks that need the same new proof row ----------------------------


async def _links(bid: Bid) -> list[uuid.UUID]:
    async with UnitOfWork() as uow:
        return [link.id for link in await uow.compliance.list_evidence_links_for_tender(bid.tender)]


def _print(bid: Bid, certificate_id: uuid.UUID) -> str:
    return compliance_service._fingerprint(str(bid.tender), str(certificate_id), str(bid.chunk))


async def _materialize(bid: Bid, certificates: list[uuid.UUID], cited: list[str]):
    return await compliance_service.materialize_evidence(
        bid.tender, await offered(bid, certificates), cited
    )


async def test_six_checks_that_need_one_new_proof_at_once_share_its_row():
    bid = await new_bid()
    item = await certificate(bid, "New to all six")
    before = await state_version(bid)

    outcomes = await asyncio.gather(
        *(_materialize(bid, [item], ["evidence_1"]) for _ in range(6)), return_exceptions=True
    )

    assert [o for o in outcomes if isinstance(o, BaseException)] == []
    (link_id,) = await _links(bid)
    assert [[e.id for e in found] for found in outcomes] == [[link_id]] * 6
    # Only the one that made the row changed the graph.
    assert await state_version(bid) == before + 1


@pytest.mark.parametrize("first_commits", [True, False], ids=["it-commits", "it-rolls-back"])
async def test_the_second_waits_for_the_first_and_judges_what_it_left(monkeypatch, first_commits):
    """Held while both have found no row: the second insert waits for the
    first one's transaction, and only then knows whose row it is."""
    bid = await new_bid()
    item = await certificate(bid, "New to both")
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "find_or_create_evidence_link", after=True
    )

    async def first():
        async with UnitOfWork() as uow:
            await uow.compliance.find_or_create_evidence_link(
                tender_id=bid.tender,
                source_kind="certification",
                content_fingerprint=_print(bid, item),
                knowledge_item_id=item,
                source_chunk_id=bid.chunk,
                excerpt="The first one's.",
                confidence=0.5,
                verified=True,
                validity_status="valid",
            )
            if first_commits:
                await uow.commit()

    done, found, waiting_sql = await first_then_second(
        asyncio.create_task(first()),
        reached,
        release,
        lambda: _materialize(bid, [item], ["evidence_1"]),
        "the second did not wait for the first",
    )

    assert done is None
    assert any("INSERT INTO evidence_links" in sql for sql in waiting_sql), waiting_sql
    (link_id,) = await _links(bid)
    assert [e.id for e in found] == [link_id]
    async with UnitOfWork() as uow:
        row = await uow.compliance.get_evidence_link(link_id)
    assert row is not None
    assert (row.excerpt == "The first one's.") is first_commits


async def test_two_checks_citing_two_new_proofs_in_opposite_orders_both_finish(monkeypatch):
    """The first is held after its first row, whichever that is."""
    bid = await new_bid()
    items = [await certificate(bid, "One"), await certificate(bid, "Two")]
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "find_or_create_evidence_link", after=True
    )

    forwards, backwards, _ = await first_then_second(
        asyncio.create_task(_materialize(bid, items, ["evidence_1", "evidence_2"])),
        reached,
        release,
        lambda: _materialize(bid, items, ["evidence_2", "evidence_1"]),
        "the second did not wait for the first",
    )

    assert not isinstance(forwards, BaseException), forwards
    assert not isinstance(backwards, BaseException), backwards
    assert len(await _links(bid)) == 2
    # Each in the order its own answer cited them.
    assert [e.id for e in backwards] == [e.id for e in forwards][::-1]


@pytest.mark.parametrize("known", [0, 1], ids=["taken-first", "taken-last"])
async def test_a_new_proof_beside_a_known_one_moves_the_version_once(known: int):
    """Whichever of the two is taken last: a new row is a new graph node."""
    bid = await new_bid()
    items = [await certificate(bid, "One"), await certificate(bid, "Two")]
    items.sort(key=lambda item: _print(bid, item))
    await _materialize(bid, [items[known]], ["evidence_1"])
    before = await state_version(bid)

    await _materialize(bid, items, ["evidence_1", "evidence_2"])

    assert len(await _links(bid)) == 2
    assert await state_version(bid) == before + 1


async def test_a_proof_cited_twice_and_a_label_never_offered():
    """The model may repeat a label or make one up. A repeat is one row and
    is reported each time; a made up one is left out."""
    bid = await new_bid()
    item = await certificate(bid, "One")

    found = await _materialize(bid, [item], ["evidence_1", "evidence_9", "evidence_1"])

    (link_id,) = await _links(bid)
    assert [e.id for e in found] == [link_id, link_id]
