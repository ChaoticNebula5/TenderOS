"""Confirming many answers of a bid at once
(compliance_service.confirm_compliance_entries).

Only a met answer that needs nothing else is confirmed this way. Each other
one is left out with its reason and stops none of them, and each confirmed one
has its own audit row, so who confirmed it stays readable. All of it is one
transaction with one move of the bid's version. The order of the reasons is
tests/unit/test_compliance_look.py; a list that meets another writer is
test_compliance_confirm_many_races.py; its record for the claims is
test_compliance_answer_changed_writers.py.

Real Postgres.
"""

import uuid
from datetime import datetime

import pytest
from all_text import ALL_TEXT
from compliance_acts import approve, change, shown_at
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
    run_out,
    state_version,
    stored,
)
from sqlalchemy import select
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.session import get_session
from tenderos_backend.domain.services import compliance_service, requirement_service
from tenderos_backend.domain.services.compliance_service import (
    COMPLIANCE_CONFIRM_MANY,
    ComplianceEntryNotFoundError,
)

pytestmark = pytest.mark.asyncio

PARTLY = "partially_compliant"


async def _met(bid: Bid, code: str, cites: uuid.UUID) -> uuid.UUID:
    """TenderOS says it is met. Nobody has confirmed it."""
    return await check(bid, await requirement(bid, code), MET, [cites])


async def _page(*entry_ids: uuid.UUID) -> dict[uuid.UUID, datetime]:
    """These answers as a page reads them now, in this order."""
    return {entry_id: await shown_at(entry_id) for entry_id in entry_ids}


async def _confirm(bid: Bid, page: dict[uuid.UUID, datetime], actor: uuid.UUID | None = None):
    return await compliance_service.confirm_compliance_entries(
        bid.tender, actor or uuid.uuid4(), page, access=ALL_TEXT
    )


async def test_each_answer_is_approved_as_it_is_with_a_row_of_its_own():
    bid = await new_bid()
    held = await certificate(bid, "Held")
    entries = [await _met(bid, f"ELG-00{n}", held) for n in (3, 1, 2)]
    actor, before = uuid.uuid4(), await state_version(bid)

    done = await _confirm(bid, await _page(*entries), actor)

    assert ([e.id for e in done.confirmed], done.left_out) == (entries, [])
    assert await state_version(bid) == before + 1
    for returned, entry_id in zip(done.confirmed, entries, strict=True):
        entry = await stored(entry_id)
        # TenderOS's answer still, on the proof it had.
        assert (entry.status, entry.decided_by, entry.human_approved) == (MET, "analysis", True)
        assert await proof(entry_id) == (["Held"], ["Held"])
        # What is returned is the answer as it is now: the next act on it
        # names this time.
        assert returned.updated_at == entry.updated_at
        assert returned.human_approved is True
        assert await acts(entry_id) == [(COMPLIANCE_CONFIRM_MANY, str(actor))]
    async with get_session() as session:
        rows = (
            (
                await session.execute(
                    select(AuditEvent).where(AuditEvent.action == COMPLIANCE_CONFIRM_MANY)
                )
            )
            .scalars()
            .all()
        )
    for row in rows:
        assert (row.organization_id, row.tender_id) == (bid.org, bid.tender)
        assert (row.actor_type, row.target_type) == ("user", "compliance_entry")
        assert row.before == {"human_approved": False, "status": MET}
        assert row.after == {"human_approved": True, "status": MET}


async def test_every_other_answer_is_named_and_stops_none():
    bid, elsewhere = await new_bid(), await new_bid()
    held, lapsed = await certificate(bid, "Held"), await certificate(bid, "Lapsed")

    first = await _met(bid, "ELG-001", held)
    unknown = uuid.uuid4()
    other_bids = await _met(elsewhere, "ELG-001", await certificate(elsewhere, "Held"))
    aside_requirement = await requirement(bid, "ELG-002")
    aside = await check(bid, aside_requirement, MET, [held])
    await requirement_service.patch_requirement(
        aside_requirement, bid.org, uuid.uuid4(), action="reject", notes="Not in scope."
    )
    confirmed = await _met(bid, "ELG-003", held)
    await approve(confirmed, shows=MET)
    changed_requirement = await requirement(bid, "ELG-004")
    changed = await check(bid, changed_requirement, MET, [held])
    reworded_requirement = await requirement(bid, "ELG-005")
    reworded = await check(bid, reworded_requirement, MET, [held])
    await reword(bid, reworded_requirement, WORDS.replace("27001", "9001"))
    opened_requirement = await requirement(bid, "ELG-006")
    opened = await check(bid, opened_requirement, MET, [held])
    await change(opened, reason="A person: held.")
    await check(bid, opened_requirement, NOT_MET, [held])
    partly = await check(bid, await requirement(bid, "ELG-007"), PARTLY, [held])
    on_lapsed = await _met(bid, "ELG-008", lapsed)
    await run_out(lapsed)
    last = await _met(bid, "ELG-009", held)

    left_out = {
        unknown: "gone",
        other_bids: "gone",
        aside: "gone",
        confirmed: "already_confirmed",
        changed: "changed",
        reworded: "wording_changed",
        opened: "opened_again",
        partly: "not_met",
        on_lapsed: "proof_does_not_count",
    }
    page = await _page(first, other_bids, aside, confirmed, changed, reworded, opened, partly)
    page |= await _page(on_lapsed, last)
    page[unknown] = page[first]
    await check(bid, changed_requirement, MET, [held])
    there = {entry_id: await stored(entry_id) for entry_id in left_out if entry_id != unknown}
    versions = await state_version(bid), await state_version(elsewhere)

    done = await _confirm(bid, page)

    assert [e.id for e in done.confirmed] == [first, last]
    assert {one.compliance_entry_id: one.reason for one in done.left_out} == left_out
    # In the order asked, as the confirmed ones are.
    assert [one.compliance_entry_id for one in done.left_out] == [i for i in page if i in left_out]
    for entry_id, entry in there.items():
        now = await stored(entry_id)
        assert (now.updated_at, now.human_approved) == (entry.updated_at, entry.human_approved)
        assert COMPLIANCE_CONFIRM_MANY not in [action for action, _ in await acts(entry_id)]
    assert (await state_version(bid), await state_version(elsewhere)) == (
        versions[0] + 1,
        versions[1],
    )


async def test_the_same_list_sent_twice_confirms_each_once():
    """The second one carries the times from before the first."""
    bid = await new_bid()
    held = await certificate(bid, "Held")
    entries = [await _met(bid, f"ELG-00{n}", held) for n in (1, 2, 3)]
    page, actor = await _page(*entries), uuid.uuid4()
    await _confirm(bid, page, actor)
    there, version = await _page(*entries), await state_version(bid)

    done = await _confirm(bid, page)

    assert done.confirmed == []
    assert [(one.compliance_entry_id, one.reason) for one in done.left_out] == [
        (entry_id, "already_confirmed") for entry_id in entries
    ]
    for entry_id in entries:
        assert await acts(entry_id) == [(COMPLIANCE_CONFIRM_MANY, str(actor))]
    assert (await _page(*entries), await state_version(bid)) == (there, version)


async def test_a_bid_that_is_not_there():
    with pytest.raises(ComplianceEntryNotFoundError):
        await compliance_service.confirm_compliance_entries(
            uuid.uuid4(),
            uuid.uuid4(),
            {uuid.uuid4(): datetime.now().astimezone()},
            access=ALL_TEXT,
        )
