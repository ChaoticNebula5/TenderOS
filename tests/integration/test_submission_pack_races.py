"""PR 61 (B11): a submission pack request against the bid's document writes,
on two connections at once, the build's snapshot, and the build against
what lands while it runs.

The rule being run (D3): the request takes the bid's requirement-set lock in
the transaction that creates its operation; a kind change, a replace and a
remove take the same lock, then refuse while a submission_pack operation is
queued or running (409 SUBMISSION_PACK_BUILDING). The build then reads the
bid in one REPEATABLE READ READ ONLY snapshot, after the request committed.

Each order is run, not argued:

- The write holds the lock first (held just after its check passed, nothing
  committed). The request inserts its operation, then waits on the lock
  (seen in pg_stat_activity as an advisory-lock wait); the write commits;
  the request then commits; the snapshot, taken after, sees the write.
- The request holds the lock first (held just after its history row,
  nothing committed). The write waits on the lock; the request commits; the
  write then sees the operation and is refused, writing nothing.
- Two requests at once: one operation, one history row, and both answer it.

And the snapshot itself:

- Its transaction reports repeatable read and read only, refuses a write,
  and leaves no setting behind on the pooled connection it used.
- Its snapshot is taken at its first statement, not when the unit of work
  opens: a commit between the two is seen, a commit after its first read
  is not.

And the build (build step 2), each order run:

- A sign-off approved after the build read the bid: the pack says not
  signed off, and GET says a pack built now would differ. Approved before
  the build: signed off.
- A compliance override committing while the build's snapshot is open: the
  pack is the bid as the snapshot read it, every file alike (READ COMMITTED
  would give the override to the statements after it), and GET says out of
  date.
- A build whose lease lapsed and was reaped while it uploaded: a second
  build publishes; the first's publish is refused under its claim token, its
  object deleted, and the row is the second's.
- A download in flight while a new pack replaces the old one and deletes
  its object: what the test stack's S3 (VersityGW) sends is recorded.
- GET's view, held between its read of the pack row and its read of the
  bid while an edit commits: both reads are one snapshot, so the edit is
  not seen until the next GET.

Every value is fake.
"""

import asyncio
import contextlib
import hashlib
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable

import pack_world
import pytest
import review_world
from document_versions import document, install_parser, parsed_document, pdf, remove, replace
from pack_world import PDF, sheet_rows
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.submission_pack import PACK_NOT_SIGNED_OFF, PACK_SIGNED_OFF
from tenderos_backend.db.repositories.audit import AuditRepository
from tenderos_backend.db.session import get_session
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    document_service,
    operation_service,
    requirement_service,
    submission_pack_service,
)
from tenderos_backend.domain.services.submission_pack_service import (
    ACTION_SUBMISSION_PACK_REQUEST,
    read_pack_documents,
)
from tenderos_backend.submission_pack import names, words
from tenderos_worker.jobs.operations import run_operation

pytestmark = pytest.mark.asyncio

WAIT_SECONDS = 10.0
POLL_SECONDS = 0.05

# A session of this database waiting on an advisory lock (the set lock is
# pg_advisory_xact_lock), or on another transaction (a second insert into
# the active-operation index waits on the first's uncommitted row).
_WAITING_ON = (
    "SELECT count(*) FROM pg_stat_activity "
    "WHERE datname = current_database() AND wait_event_type = 'Lock' "
    "AND wait_event = :event"
)


async def _someone_waits_on(event: str, task: asyncio.Task) -> bool:
    """Polls until a session of this database waits on a lock of `event`'s
    kind, or `task` ends, or the time runs out. Ordered by the lock, not by
    a sleep: the poll's interval only paces the reads."""
    deadline = asyncio.get_running_loop().time() + WAIT_SECONDS
    while asyncio.get_running_loop().time() < deadline and not task.done():
        async with get_session() as session:
            waiting = await session.scalar(text(_WAITING_ON), {"event": event})
        if waiting:
            return True
        await asyncio.sleep(POLL_SECONDS)
    return False


async def _settled(*tasks: asyncio.Task) -> None:
    """End every task the test started, whatever a failed assertion left
    it in, so none holds a connection when the test ends."""
    for task in tasks:
        if not task.done():
            task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


@contextlib.asynccontextmanager
async def _write_held_after_its_check(
    monkeypatch,
) -> AsyncIterator[tuple[asyncio.Event, asyncio.Event]]:
    """The next document write is held just after _refuse_while_in_use
    passed: the set lock held, nothing committed. Yields (checked, release)."""
    checked, release = asyncio.Event(), asyncio.Event()
    original = document_service._refuse_while_in_use

    async def check_then_hold(*args, **kwargs):
        await original(*args, **kwargs)
        checked.set()
        await release.wait()

    monkeypatch.setattr(document_service, "_refuse_while_in_use", check_then_hold)
    try:
        yield checked, release
    finally:
        release.set()


@contextlib.asynccontextmanager
async def _request_held_after_its_row(
    monkeypatch,
) -> AsyncIterator[tuple[asyncio.Event, asyncio.Event]]:
    """The next pack request is held just after it writes its history row:
    its operation inserted, the set lock taken, nothing committed. Yields
    (recorded, release)."""
    recorded, release = asyncio.Event(), asyncio.Event()
    original = AuditRepository.create

    async def create_then_hold(self, *args, **kwargs):
        row = await original(self, *args, **kwargs)
        if kwargs.get("action") == ACTION_SUBMISSION_PACK_REQUEST and not recorded.is_set():
            recorded.set()
            await release.wait()
        return row

    monkeypatch.setattr(AuditRepository, "create", create_then_hold)
    try:
        yield recorded, release
    finally:
        release.set()


def _request(world: dict) -> Awaitable:
    return submission_pack_service.request_submission_pack(
        world["tender"], world["org"], world["actor"]
    )


async def _set_kind(world: dict, document_id: uuid.UUID, kind: str):
    return await document_service.set_document_kind(
        document_id, world["org"], world["actor"], kind, may_leave=lambda _kind: True
    )


async def _builds(world: dict) -> list[AsyncOperation]:
    async with get_session() as session:
        result = await session.execute(
            select(AsyncOperation).where(
                AsyncOperation.tender_id == world["tender"],
                AsyncOperation.kind == "submission_pack",
            )
        )
        return list(result.scalars().all())


async def _request_rows(world: dict) -> int:
    async with get_session() as session:
        return int(
            await session.scalar(
                select(func.count())
                .select_from(AuditEvent)
                .where(
                    AuditEvent.tender_id == world["tender"],
                    AuditEvent.action == ACTION_SUBMISSION_PACK_REQUEST,
                )
            )
            or 0
        )


async def _end_builds(world: dict) -> None:
    async with UnitOfWork() as uow:
        for build in await _builds(world):
            if build.status in ("queued", "running"):
                assert await uow.operations.fail_undispatched(build.id) is True
        await uow.commit()


# The three writes, each as (start it, what the snapshot must then show).
# `start` returns the write's coroutine for a document of the bid; `seen`
# reads the snapshot's list and says whether the write is in it.
Write = tuple[
    Callable[[dict, uuid.UUID], Awaitable],
    Callable[[dict, uuid.UUID, list], bool],
]


def _removed_is_seen(world, document_id, listed) -> bool:
    return document_id not in {d.id for d in listed}


def _replaced_is_seen(world, document_id, listed) -> bool:
    versions = {d.id: d.version for d in listed}
    return document_id not in versions and 2 in versions.values()


def _rekinded_is_seen(world, document_id, listed) -> bool:
    return {d.id: d.doc_type for d in listed}.get(document_id) == "clarification"


WRITES: dict[str, Write] = {
    "remove": (lambda world, d: remove(world, d), _removed_is_seen),
    "replace": (lambda world, d: replace(world, d, uuid.uuid4().hex), _replaced_is_seen),
    "kind change": (lambda world, d: _set_kind(world, d, "clarification"), _rekinded_is_seen),
}


@pytest.mark.parametrize("name", list(WRITES))
async def test_a_write_holding_the_lock_delays_the_request_and_the_snapshot_sees_it(
    monkeypatch, name
):
    start, seen = WRITES[name]
    world = await review_world.bid()
    install_parser(monkeypatch)
    target = await parsed_document(world, uuid.uuid4().hex, kind="annexure")

    async with _write_held_after_its_check(monkeypatch) as (checked, release):
        write = asyncio.create_task(start(world, target))
        request: asyncio.Task | None = None
        try:
            await asyncio.wait_for(checked.wait(), timeout=WAIT_SECONDS)
            request = asyncio.create_task(_request(world))

            # The request has inserted its operation and waits on the set
            # lock the write holds; it has committed nothing.
            assert await _someone_waits_on("advisory", request), "the request did not wait"
            assert not request.done()

            release.set()
            await asyncio.wait_for(write, timeout=WAIT_SECONDS)
            requested = await asyncio.wait_for(request, timeout=WAIT_SECONDS)
        finally:
            await _settled(write, *([request] if request else []))

    assert requested.created is True
    assert requested.operation.status == "queued"
    # The snapshot, taken after the request committed, sees the write.
    listed = await read_pack_documents(world["tender"])
    assert seen(world, target, listed), (name, listed)
    await _end_builds(world)


@pytest.mark.parametrize("name", list(WRITES))
async def test_a_request_holding_the_lock_makes_the_write_wait_then_refuses_it(monkeypatch, name):
    start, _seen = WRITES[name]
    world = await review_world.bid()
    install_parser(monkeypatch)
    target = await parsed_document(world, uuid.uuid4().hex, kind="annexure")
    before = await document(target)
    assert before is not None

    async with _request_held_after_its_row(monkeypatch) as (recorded, release):
        request = asyncio.create_task(_request(world))
        write: asyncio.Task | None = None
        try:
            await asyncio.wait_for(recorded.wait(), timeout=WAIT_SECONDS)
            write = asyncio.create_task(start(world, target))

            # The write waits on the set lock before its check runs.
            assert await _someone_waits_on("advisory", write), "the write did not wait"
            assert not write.done()

            release.set()
            requested = await asyncio.wait_for(request, timeout=WAIT_SECONDS)
            with pytest.raises(document_service.SubmissionPackBuildingError):
                await asyncio.wait_for(write, timeout=WAIT_SECONDS)
        finally:
            await _settled(request, *([write] if write else []))

    assert requested.created is True
    # Nothing written: the same row, its kind, current, and no new version.
    after = await document(target)
    assert after is not None
    assert (after.doc_type, after.superseded_at) == (before.doc_type, before.superseded_at)
    listed = await read_pack_documents(world["tender"])
    assert target in {d.id for d in listed}
    assert all(d.version == 1 for d in listed)

    # Once the build ends, the same write goes through.
    await _end_builds(world)
    await start(world, target)


async def test_two_requests_at_once_make_one_build_and_one_history_row(monkeypatch):
    world = await review_world.bid()

    async with _request_held_after_its_row(monkeypatch) as (recorded, release):
        first = asyncio.create_task(_request(world))
        second: asyncio.Task | None = None
        try:
            await asyncio.wait_for(recorded.wait(), timeout=WAIT_SECONDS)
            second = asyncio.create_task(_request(world))
            # The second's insert meets the first's uncommitted row in the
            # active-operation index and waits on its transaction.
            assert await _someone_waits_on("transactionid", second), "the second did not wait"

            release.set()
            one = await asyncio.wait_for(first, timeout=WAIT_SECONDS)
            two = await asyncio.wait_for(second, timeout=WAIT_SECONDS)
        finally:
            await _settled(first, *([second] if second else []))

    assert (one.created, two.created) == (True, False)
    assert one.operation.id == two.operation.id
    assert [b.id for b in await _builds(world)] == [one.operation.id]
    assert await _request_rows(world) == 1
    await _end_builds(world)


async def _settings_of(uow: UnitOfWork) -> tuple[str, str, int]:
    isolation = await uow.session.scalar(text("SHOW transaction_isolation"))
    read_only = await uow.session.scalar(text("SHOW transaction_read_only"))
    pid = await uow.session.scalar(text("SELECT pg_backend_pid()"))
    return str(isolation), str(read_only), int(pid)


async def test_the_snapshot_is_repeatable_read_read_only_and_leaves_nothing_behind():
    world = await review_world.bid()

    async with UnitOfWork(snapshot=True) as uow:
        isolation, read_only, snapshot_pid = await _settings_of(uow)
        assert (isolation, read_only) == ("repeatable read", "on")
        # A write in it is refused by the database itself.
        with pytest.raises(DBAPIError, match="read-only transaction"):
            await uow.session.execute(
                text("UPDATE tenders SET name = name WHERE id = :id"), {"id": world["tender"]}
            )

    # Every pooled connection, the snapshot's own among them, is back to
    # the default: hold several plain units of work open at once so the
    # pool hands out each idle connection.
    seen: dict[int, tuple[str, str]] = {}
    async with contextlib.AsyncExitStack() as stack:
        for _ in range(5):
            plain = await stack.enter_async_context(UnitOfWork())
            isolation, read_only, pid = await _settings_of(plain)
            seen[pid] = (isolation, read_only)
    assert set(seen.values()) == {("read committed", "off")}, seen
    print(  # noqa: T201 - the probe's outcome, read with -rP
        f"snapshot connection reused by a plain unit of work: {snapshot_pid in seen}"
    )


async def test_the_snapshot_is_taken_at_its_first_statement(monkeypatch):
    world = await review_world.bid()
    install_parser(monkeypatch)
    first = await parsed_document(world, uuid.uuid4().hex, kind="annexure")

    async with UnitOfWork(snapshot=True) as uow:
        # Opened, no statement yet. A document committed now is seen: the
        # snapshot starts with the first statement, not with the BEGIN.
        second = await parsed_document(world, uuid.uuid4().hex, kind="annexure")
        listed = {d.id for d in await uow.documents.list_for_tender(world["tender"])}
        assert {first, second} <= listed

        # After that first read, a commit is not seen, however often it reads.
        third = await parsed_document(world, uuid.uuid4().hex, kind="annexure")
        for _ in range(2):
            again = {d.id for d in await uow.documents.list_for_tender(world["tender"])}
            assert third not in again
            assert again == listed

    # A new snapshot sees it.
    assert third in {d.id for d in await read_pack_documents(world["tender"])}


# ----------------------------------------------------------------------
# The build against what lands while it runs (build step 2)
# ----------------------------------------------------------------------


@contextlib.asynccontextmanager
async def _build_held_after_its_read(
    monkeypatch,
) -> AsyncIterator[tuple[asyncio.Event, asyncio.Event]]:
    """The next build is held just after its snapshot read ended (its
    transaction closed, nothing built yet). Later reads (a sign-off's basis,
    GET's view) pass straight through. Yields (read, release)."""
    read, release = asyncio.Event(), asyncio.Event()
    original = submission_pack_service.read_snapshot

    async def read_then_hold(tender_id):
        inputs = await original(tender_id)
        if not read.is_set():
            read.set()
            await release.wait()
        return inputs

    monkeypatch.setattr(submission_pack_service, "read_snapshot", read_then_hold)
    try:
        yield read, release
    finally:
        release.set()


@contextlib.asynccontextmanager
async def _snapshot_held_after_its_first_statement(
    monkeypatch,
) -> AsyncIterator[tuple[asyncio.Event, asyncio.Event]]:
    """The next build's snapshot is held open just after its first
    statement (the moment a REPEATABLE READ snapshot is taken), before the
    reader reads anything of the bid. Yields (taken, release)."""
    taken, release = asyncio.Event(), asyncio.Event()
    original = submission_pack_service.read_inputs

    async def take_then_hold(uow, tender_id):
        await uow.session.execute(text("SELECT 1"))
        if not taken.is_set():
            taken.set()
            await release.wait()
        return await original(uow, tender_id)

    monkeypatch.setattr(submission_pack_service, "read_inputs", take_then_hold)
    try:
        yield taken, release
    finally:
        release.set()


@contextlib.asynccontextmanager
async def _build_held_after_its_upload(
    monkeypatch,
) -> AsyncIterator[tuple[asyncio.Event, asyncio.Event]]:
    """The next build is held just after its zip is uploaded, before it
    publishes. Yields (uploaded, release)."""
    uploaded, release = asyncio.Event(), asyncio.Event()
    original = storage.put_file

    async def put_then_hold(key, fileobj, content_type=None):
        await original(key, fileobj, content_type)
        if not uploaded.is_set():
            uploaded.set()
            await release.wait()

    monkeypatch.setattr(storage, "put_file", put_then_hold)
    try:
        yield uploaded, release
    finally:
        release.set()


@contextlib.asynccontextmanager
async def _view_held_before_it_reads_the_bid(
    monkeypatch,
) -> AsyncIterator[tuple[asyncio.Event, asyncio.Event]]:
    """GET's view held after it read the pack row, before it reads the bid:
    no statement of the bid's issued yet (unlike the build's hold above,
    which issues one to take its snapshot). Yields (held, release)."""
    held, release = asyncio.Event(), asyncio.Event()
    original = submission_pack_service.read_inputs

    async def hold_then_read(uow, tender_id):
        if not held.is_set():
            held.set()
            await release.wait()
        return await original(uow, tender_id)

    monkeypatch.setattr(submission_pack_service, "read_inputs", hold_then_read)
    try:
        yield held, release
    finally:
        release.set()


async def test_the_view_reads_the_pack_and_the_bid_in_one_snapshot(monkeypatch):
    """GET's view compares the pack row with the bid as it is now. Both are
    read in one snapshot: an edit committing between the two reads is not
    seen, so the answer is the one true at one moment."""
    world = await pack_world.pack_world()
    assert (await pack_world.build(world)).status == "succeeded"

    async with _view_held_before_it_reads_the_bid(monkeypatch) as (held, release):
        viewing = asyncio.create_task(submission_pack_service.get_pack_view(world["tender"]))
        try:
            await asyncio.wait_for(held.wait(), timeout=WAIT_SECONDS)
            async with get_session() as session:
                await session.execute(
                    text(
                        "UPDATE proposal_sections SET content = content || ' Edited.' WHERE id = :id"
                    ),
                    {"id": world["section"]},
                )
                await session.commit()
            release.set()
            view = await asyncio.wait_for(viewing, timeout=WAIT_SECONDS)
        finally:
            await _settled(viewing)

    assert view is not None and view.up_to_date is True, "the bid as of the pack row's read"
    # Read again: the edit shows.
    view = await submission_pack_service.get_pack_view(world["tender"])
    assert view is not None and view.up_to_date is False


async def test_build_against_a_sign_off_decision(monkeypatch):
    world = await pack_world.pack_world()

    # The approval commits after the build read the bid.
    async with _build_held_after_its_read(monkeypatch) as (read, release):
        building = asyncio.create_task(pack_world.build(world))
        try:
            await asyncio.wait_for(read.wait(), timeout=WAIT_SECONDS)
            gate_id = await pack_world.sign_off(world)
            release.set()
            ended = await asyncio.wait_for(building, timeout=WAIT_SECONDS)
        finally:
            await _settled(building)

    assert ended.status == "succeeded", ended.error_code
    row = await pack_world.pack_row(world)
    assert row is not None
    assert (row.state, row.sign_off_gate_id) == (PACK_NOT_SIGNED_OFF, None)
    view = await submission_pack_service.get_pack_view(world["tender"])
    assert view is not None and view.up_to_date is False

    # The other order: the approval committed before the build was asked for.
    assert (await pack_world.build(world)).status == "succeeded"
    row = await pack_world.pack_row(world)
    assert row is not None
    assert (row.state, row.sign_off_gate_id) == (PACK_SIGNED_OFF, gate_id)
    view = await submission_pack_service.get_pack_view(world["tender"])
    assert view is not None and view.up_to_date is True


async def test_build_against_a_compliance_override(monkeypatch):
    world = await pack_world.pack_world()
    before = await submission_pack_service.pack_basis_now(world["tender"])

    async with _snapshot_held_after_its_first_statement(monkeypatch) as (taken, release):
        building = asyncio.create_task(pack_world.build(world))
        try:
            await asyncio.wait_for(taken.wait(), timeout=WAIT_SECONDS)
            # On another connection, the snapshot's transaction still open: a
            # reviewer marks the requirement not met.
            async with UnitOfWork() as uow:
                await uow.compliance.update_compliance_entry(
                    world["entry"], status="non_compliant", decided_by="reviewer"
                )
                await uow.commit()
            release.set()
            ended = await asyncio.wait_for(building, timeout=WAIT_SECONDS)
        finally:
            await _settled(building)

    assert ended.status == "succeeded", ended.error_code
    row = await pack_world.pack_row(world)
    assert row is not None
    assert row.basis == before, "the pack is the bid as its snapshot read it"
    pack = await pack_world.pack_zip(world)
    (tec,) = [r for r in sheet_rows(pack, names.COMPLIANCE, "Compliance")[1:] if r[0] == "TEC-001"]
    assert (tec[4], tec[6]) == (words.COMPLIANCE["fully_compliant"], "TenderOS")
    # The deviations sheet agrees with the statement: nothing is not met.
    assert sheet_rows(pack, names.COMPLIANCE, "Deviations")[1][0] == words.NO_DEVIATIONS
    view = await submission_pack_service.get_pack_view(world["tender"])
    assert view is not None and view.up_to_date is False


async def test_a_reaped_build_cannot_publish(monkeypatch):
    world = await pack_world.pack_world()

    async with _build_held_after_its_upload(monkeypatch) as (uploaded, release):
        first = await _request(world)
        first_run = asyncio.create_task(run_operation(str(first.operation.id)))
        try:
            await asyncio.wait_for(uploaded.wait(), timeout=WAIT_SECONDS)
            # Its lease lapses (its worker stopped past it) and the reaper
            # fails it, as the dispatcher's loop does.
            async with get_session() as session:
                await session.execute(
                    text(
                        "UPDATE async_operations SET locked_until = now() - interval '1 second' "
                        "WHERE id = :id"
                    ),
                    {"id": first.operation.id},
                )
                await session.commit()
            assert first.operation.id in await operation_service.reap_lapsed_operations(100)

            second = await pack_world.build(world)
            assert second.status == "succeeded", second.error_code

            release.set()
            await asyncio.wait_for(first_run, timeout=WAIT_SECONDS)
        finally:
            await _settled(first_run)

    reaped = await operation_service.get_operation(first.operation.id)
    assert reaped is not None and (reaped.status, reaped.error_code) == ("failed", "WORKER_LOST")
    row = await pack_world.pack_row(world)
    assert row is not None and row.operation_id == second.id
    first_key = submission_pack_service.pack_storage_key(world["tender"], first.operation.id)
    assert not await pack_world.object_exists(first_key), "the refused build's object is deleted"
    assert await pack_world.object_exists(row.storage_key)
    async with get_session() as session:
        built = await session.scalar(
            select(func.count())
            .select_from(AuditEvent)
            .where(
                AuditEvent.tender_id == world["tender"],
                AuditEvent.action == submission_pack_service.ACTION_SUBMISSION_PACK_BUILT,
            )
        )
    assert built == 1


async def test_download_while_the_pack_is_replaced():
    world = await pack_world.pack_world()
    # A pack of many 64 KiB pieces: the item matched to a 2 MB file.
    large = await pack_world.upload(
        world, "large_annex.pdf", pdf("x" * 2_000_000), PDF, "bidder_document"
    )
    await requirement_service.patch_submission_item(
        world["item"], world["org"], world["actor"], "present", large
    )
    assert (await pack_world.build(world)).status == "succeeded"
    old = await pack_world.pack_row(world)
    assert old is not None

    opened = await submission_pack_service.open_pack_file(
        world["tender"], world["org"], world["actor"]
    )
    pieces = opened.file.pieces()
    received = [await anext(pieces)]

    # A new pack is published and the old object deleted, mid-download.
    assert (await pack_world.build(world)).status == "succeeded"
    new = await pack_world.pack_row(world)
    assert new is not None and new.storage_key != old.storage_key
    assert not await pack_world.object_exists(old.storage_key)

    outcome = "whole"
    try:
        async for piece in pieces:
            received.append(piece)
    except Exception as exc:  # noqa: BLE001 - the outcome is what is recorded
        outcome = f"ended with {type(exc).__name__}"
    body = b"".join(received)
    print(  # noqa: T201 - the probe's outcome, read with -rP
        f"download while replaced: {outcome}, {len(body)} of {old.file_size_bytes} bytes, "
        f"{len(received)} pieces"
    )
    # VersityGW, the test stack's S3, keeps serving a deleted object to a
    # reader that opened it (KNOWN_LIMITATIONS): the old pack, whole.
    # Another S3 server may end the read short instead.
    assert outcome == "whole"
    assert len(body) == old.file_size_bytes
    assert hashlib.sha256(body).hexdigest() == old.sha256
