"""Confirming many answers at the moment somebody else writes one of them.

The other writer is a check (that says the same, or something else), an edit
of the requirement's words, a colleague's change, a join, or the same list
sent a second time. Whoever holds the answer's row goes first and the other
waits:

- when the other writer was first, that answer is left out by what it is now,
  and the rest are confirmed;
- when confirming was first, the other writer judges a confirmed answer.

No sleeps: the first writer is held inside its transaction and the second is
seen waiting on a lock (_lock_waits.py). Real Postgres.
"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime

import pytest
from _lock_waits import first_then_second, pause_once
from all_text import ALL_TEXT
from compliance_acts import shown_at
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
    requirement,
    reword,
    state_version,
    stored,
)
from tenderos_backend.db.repositories.compliance import ComplianceRepository
from tenderos_backend.domain.services import compliance_service
from tenderos_backend.domain.services.compliance_service import (
    COMPLIANCE_CONFIRM_MANY,
    ComplianceEntryChangedError,
    ConfirmedMany,
)

pytestmark = pytest.mark.asyncio


@dataclass(frozen=True)
class Page:
    """Three met answers nobody has confirmed, as a page read them. The other
    writer writes the first one; a join takes in the second."""

    bid: Bid
    requirements: list[uuid.UUID]
    entries: list[uuid.UUID]
    held: uuid.UUID
    shows: dict[uuid.UUID, datetime]


async def _page() -> Page:
    bid = await new_bid()
    held = await certificate(bid, "Held")
    requirements = [await requirement(bid, f"ELG-00{n}") for n in (1, 2, 3)]
    entries = [await check(bid, r, MET, [held]) for r in requirements]
    return Page(bid, requirements, entries, held, {e: await shown_at(e) for e in entries})


async def _confirm(page: Page) -> ConfirmedMany:
    return await compliance_service.confirm_compliance_entries(
        page.bid.tender, uuid.uuid4(), page.shows, access=ALL_TEXT
    )


async def _same_check(page: Page) -> object:
    return await check(page.bid, page.requirements[0], MET, [page.held])


async def _other_check(page: Page) -> object:
    return await check(page.bid, page.requirements[0], NOT_MET, [page.held])


async def _edit(page: Page) -> object:
    return await reword(page.bid, page.requirements[0], WORDS.replace("27001", "9001"))


async def _colleague(page: Page) -> object:
    """A colleague whose page showed what this one shows."""
    entry_id = page.entries[0]
    return await compliance_service.override_compliance_entry(
        entry_id,
        uuid.uuid4(),
        shown_updated_at=page.shows[entry_id],
        access=ALL_TEXT,
        reasoning_summary="A colleague: held.",
    )


async def _join(page: Page) -> object:
    return await join(page.bid, page.requirements[0], page.requirements[1])


Writer = Callable[[Page], Awaitable[object]]
WRITERS: dict[str, Writer] = {
    "a-check-that-says-the-same": _same_check,
    "a-check-that-says-otherwise": _other_check,
    "an-edit": _edit,
    "a-colleagues-change": _colleague,
    "a-join": _join,
}


def _waits_for_the_answers(queries: list[str]) -> bool:
    return any(
        "FROM compliance_entries" in " ".join(q.split()) and "FOR UPDATE" in q for q in queries
    )


@pytest.mark.parametrize("writer", WRITERS.values(), ids=WRITERS)
async def test_the_other_writer_first(monkeypatch, writer: Writer):
    page = await _page()
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "update_compliance_entry", after=True
    )

    written, done, waiting_sql = await first_then_second(
        asyncio.create_task(writer(page)),
        reached,
        release,
        lambda: _confirm(page),
        "confirming many did not wait for the other writer",
    )

    assert not isinstance(written, BaseException), written
    assert isinstance(done, ConfirmedMany), done
    assert _waits_for_the_answers(waiting_sql), waiting_sql
    first, second, third = page.entries
    left_out = {one.compliance_entry_id: one.reason for one in done.left_out}
    if writer is _join:
        # The second went into the first while its row was waited for.
        assert left_out == {first: "changed", second: "gone"}
        assert [e.id for e in done.confirmed] == [third]
    else:
        # A colleague's change approves the answer it gives.
        assert left_out == {first: "already_confirmed" if writer is _colleague else "changed"}
        assert [e.id for e in done.confirmed] == [second, third]
    assert COMPLIANCE_CONFIRM_MANY not in [action for action, _ in await acts(first)]


@pytest.mark.parametrize("writer", WRITERS.values(), ids=WRITERS)
async def test_confirming_first(monkeypatch, writer: Writer):
    page = await _page()
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "approve_compliance_entries", after=True
    )

    done, written, waiting_sql = await first_then_second(
        asyncio.create_task(_confirm(page)),
        reached,
        release,
        lambda: writer(page),
        "the other writer did not wait for confirming many",
    )

    assert isinstance(done, ConfirmedMany), done
    assert ([e.id for e in done.confirmed], done.left_out) == (page.entries, [])
    assert _waits_for_the_answers(waiting_sql), waiting_sql
    entry = await stored(page.entries[0])
    now = (entry.status, entry.decided_by, entry.human_approved)
    if writer is _colleague:
        # They saw the answer nobody had confirmed.
        assert isinstance(written, ComplianceEntryChangedError), written
        assert now == (MET, "analysis", True)
        return
    assert not isinstance(written, BaseException), written
    expected = {
        # The same answer again, or one joined with a confirmed one, stays.
        _same_check: (MET, "analysis", True),
        _join: (MET, "analysis", True),
        # Another answer, or other words, is one nobody has confirmed.
        _other_check: (NOT_MET, "analysis", False),
        _edit: (MET, "analysis", False),
    }
    assert now == expected[writer]


async def test_the_same_list_twice_at_the_same_moment(monkeypatch):
    """The second one has its list the other way round: both take the rows by
    id, so neither can hold one the other waits for."""
    page = await _page()
    backwards = dict(reversed(page.shows.items()))
    before = await state_version(page.bid)
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "approve_compliance_entries", after=True
    )

    done, again, waiting_sql = await first_then_second(
        asyncio.create_task(_confirm(page)),
        reached,
        release,
        lambda: compliance_service.confirm_compliance_entries(
            page.bid.tender, uuid.uuid4(), backwards, access=ALL_TEXT
        ),
        "the second list did not wait for the first",
    )

    assert isinstance(done, ConfirmedMany), done
    assert isinstance(again, ConfirmedMany), again
    assert ([e.id for e in done.confirmed], done.left_out) == (page.entries, [])
    assert again.confirmed == []
    assert [(one.compliance_entry_id, one.reason) for one in again.left_out] == [
        (entry_id, "already_confirmed") for entry_id in backwards
    ]
    (waiting,) = [" ".join(q.split()) for q in waiting_sql if "FOR UPDATE" in q]
    assert "ORDER BY compliance_entries.id FOR UPDATE" in waiting
    for entry_id in page.entries:
        assert [action for action, _ in await acts(entry_id)] == [COMPLIANCE_CONFIRM_MANY]
    assert await state_version(page.bid) == before + 1
