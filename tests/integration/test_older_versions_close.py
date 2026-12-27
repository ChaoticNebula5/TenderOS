"""The older versions of a file close with it: what the routes cannot show.
(Who can open each version is tests/route/test_older_versions_close_routes.py's.)

- All or nothing: when the last write fails, no version has another kind.
- The locks: the file's own row, then its older versions from the newest to
  the oldest. A remove locks the document and then the version before it, so
  the order is the same.
- A kind change and a replace, and a kind change and a remove, of one file on
  two connections, in both orders. The second waits for the first to end and
  then answers for the file as it is by then.
- The requirements: a mark on an older version stays `replaced`, one a person
  has confirmed is not put in question again, and a version that a remove
  brings back closed is `not_a_source`.
- An older version still being read when it closes: its reading ends, its kind
  stays, and nothing prices it.

Real Postgres. Every value is fake.
"""

import asyncio
import uuid

import pytest
import review_world
from _lock_waits import first_then_second, pause_once
from document_versions import (
    chunks,
    document,
    install_parser,
    parse,
    parsed_document,
    remove,
    replace,
)
from tenderos_backend.db.repositories.audit import AuditRepository
from tenderos_backend.db.repositories.documents import DocumentRepository
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import document_service, requirement_service
from tenderos_worker.jobs import ingestion as ingestion_job

pytestmark = pytest.mark.asyncio

PRICES = "pricing_workbook"
OURS = "bidder_document"


async def _set_kind(world: dict, document_id: uuid.UUID, kind: str):
    return await document_service.set_document_kind(
        document_id, world["org"], world["actor"], kind, may_leave=lambda _kind: True
    )


async def _line(world: dict, *, kind: str = OURS, versions: int = 2) -> list[uuid.UUID]:
    """A file with this many versions, all of `kind`: a PDF, then .xlsx."""
    line = [await parsed_document(world, uuid.uuid4().hex, filename="form.pdf", kind=kind)]
    for _ in range(versions - 1):
        new, _ = await replace(world, line[-1], uuid.uuid4().hex, filename="rates.xlsx")
        line.append(new.id)
    return line


async def _kinds(line: list[uuid.UUID]) -> list[str | None]:
    rows = [await document(one) for one in line]
    return [None if row is None else row.doc_type for row in rows]


@pytest.mark.parametrize("by", ["kind change", "replace"])
async def test_a_write_that_fails_leaves_every_version_as_it_was(monkeypatch, by: str):
    world = await review_world.bid()
    install_parser(monkeypatch)
    line = await _line(world, versions=3)

    class _Failed(Exception):
        pass

    async def fails(*args, **kwargs):
        raise _Failed()

    # The audit row is the last write of both.
    with monkeypatch.context() as patched:
        patched.setattr(AuditRepository, "create", fails)
        with pytest.raises(_Failed):
            if by == "replace":
                await replace(world, line[-1], uuid.uuid4().hex, filename="rates.xlsx", kind=PRICES)
            else:
                await _set_kind(world, line[-1], PRICES)

    assert await _kinds(line) == [OURS, OURS, OURS]
    current = await document(line[-1])
    assert current is not None and current.superseded_at is None


@pytest.mark.parametrize("by", ["kind change", "replace"])
async def test_the_versions_are_locked_from_the_newest_to_the_oldest(monkeypatch, by: str):
    world = await review_world.bid()
    install_parser(monkeypatch)
    line = await _line(world, versions=4)
    locked: list[uuid.UUID] = []
    lock = DocumentRepository.get_for_update

    async def seen(self, document_id):
        if document_id not in locked:
            locked.append(document_id)
        return await lock(self, document_id)

    monkeypatch.setattr(DocumentRepository, "get_for_update", seen)
    if by == "replace":
        await replace(world, line[-1], uuid.uuid4().hex, filename="rates.xlsx", kind=PRICES)
    else:
        await _set_kind(world, line[-1], PRICES)

    assert locked == list(reversed(line))


async def test_a_replace_that_waits_for_a_kind_change_carries_the_closed_kind(monkeypatch):
    world = await review_world.bid()
    install_parser(monkeypatch)
    line = await _line(world)
    reached, release = pause_once(monkeypatch, DocumentRepository, "set_kind", after=True)

    change = asyncio.create_task(_set_kind(world, line[-1], PRICES))
    changed, replaced, _ = await first_then_second(
        change,
        reached,
        release,
        lambda: replace(world, line[-1], uuid.uuid4().hex, filename="rates.xlsx"),
        "the replace did not wait for the kind change",
    )

    assert not isinstance(changed, BaseException), changed
    assert not isinstance(replaced, BaseException), replaced
    (new, is_new) = replaced
    assert is_new and new.version == 3
    assert await _kinds([*line, new.id]) == [PRICES, PRICES, PRICES]


async def test_a_kind_change_that_waits_for_a_replace_is_refused(monkeypatch):
    world = await review_world.bid()
    install_parser(monkeypatch)
    line = await _line(world)
    reached, release = pause_once(monkeypatch, DocumentRepository, "mark_superseded", after=True)

    change = asyncio.create_task(
        replace(world, line[-1], uuid.uuid4().hex, filename="rates.xlsx", kind=PRICES)
    )
    replaced, refused, _ = await first_then_second(
        change,
        reached,
        release,
        lambda: _set_kind(world, line[-1], "annexure"),
        "the kind change did not wait for the replace",
    )

    assert not isinstance(replaced, BaseException), replaced
    (new, _) = replaced
    assert isinstance(refused, document_service.DocumentSupersededError), refused
    assert refused.current_document_id == new.id
    # The change that lost opened nothing.
    assert await _kinds([*line, new.id]) == [PRICES, PRICES, PRICES]


async def test_a_remove_that_waits_for_a_kind_change_brings_back_a_closed_version(monkeypatch):
    world = await review_world.bid()
    install_parser(monkeypatch)
    line = await _line(world)
    reached, release = pause_once(monkeypatch, DocumentRepository, "set_kind", after=True)

    change = asyncio.create_task(_set_kind(world, line[-1], PRICES))
    changed, removed, _ = await first_then_second(
        change,
        reached,
        release,
        lambda: remove(world, line[-1]),
        "the remove did not wait for the kind change",
    )

    assert not isinstance(changed, BaseException), changed
    assert removed is True
    assert await _kinds(line) == [PRICES, None]
    first = await document(line[0])
    assert first is not None and first.superseded_at is None


async def test_a_kind_change_that_waits_for_a_remove_finds_no_file(monkeypatch):
    world = await review_world.bid()
    install_parser(monkeypatch)
    line = await _line(world)
    reached, release = pause_once(monkeypatch, DocumentRepository, "remove", after=True)

    change = asyncio.create_task(remove(world, line[-1]))
    removed, changed, _ = await first_then_second(
        change,
        reached,
        release,
        lambda: _set_kind(world, line[-1], PRICES),
        "the kind change did not wait for the remove",
    )

    assert removed is True
    # 404 at the route: what was to be closed is not on the bid. The version
    # that came back is the file somebody removed this one for.
    assert changed is None
    assert await _kinds(line) == [OURS, None]


async def test_the_requirements_of_a_version_that_closes(monkeypatch):
    world = await review_world.bid()
    install_parser(monkeypatch)
    rfp = await parsed_document(world, uuid.uuid4().hex, kind="annexure")
    source = await chunks(rfp)
    left, confirmed = [
        await review_world.requirement(
            {**world, "chunk": source[name].id}, f"The bidder shall do {name}."
        )
        for name in "AB"
    ]

    async def marks() -> list[str | None]:
        rows = [await review_world.stored(one) for one in (left, confirmed)]
        return [row.source_mark_reason for row in rows]

    new, _ = await replace(world, rfp, uuid.uuid4().hex, filename="rates.xlsx")
    assert await marks() == ["replaced", "replaced"]
    await requirement_service.patch_requirement(
        confirmed, world["org"], world["actor"], action="confirm"
    )
    assert await marks() == ["replaced", None]

    await _set_kind(world, new.id, PRICES)
    assert await _kinds([rfp, new.id]) == [PRICES, PRICES]
    assert await marks() == ["replaced", None]

    assert await remove(world, new.id) is True
    assert await marks() == ["not_a_source", None]


async def test_a_version_still_being_read_closes_and_its_reading_ends(monkeypatch):
    world = await review_world.bid()
    install_parser(monkeypatch)
    created, _ = await document_service.create_document(
        tender_id=world["tender"],
        organization_id=world["org"],
        actor_user_id=world["actor"],
        filename="old rates.xlsx",
        content=uuid.uuid4().bytes,
        mime_type=None,
        doc_type=OURS,
        kind_chosen=True,
    )
    reached, release = pause_once(monkeypatch, ingestion_job, "embed_texts", after=True)
    reading = asyncio.create_task(parse(created.id))
    try:
        await asyncio.wait_for(reached.wait(), timeout=10)
        new, _ = await asyncio.wait_for(
            replace(world, created.id, uuid.uuid4().hex, filename="rates.xlsx", kind=PRICES),
            timeout=10,
        )
    finally:
        release.set()
        await asyncio.wait_for(reading, timeout=30)

    older = await document(created.id)
    assert older is not None
    assert (older.parse_status, older.doc_type) == ("parsed", PRICES)
    assert older.superseded_at is not None
    # What the pricing check goes through is the bid's current files.
    async with UnitOfWork() as uow:
        current = await uow.documents.list_for_tender(world["tender"])
    assert created.id not in {one.id for one in current}
    assert new.id in {one.id for one in current}
