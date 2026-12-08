"""PR 57b: a replace or a remove that meets another writer, on two
connections at once.

- A replace against the extraction node's freeze. The node takes the
  bid's requirement-set lock before it records the documents it will read,
  and replace takes the same lock before it asks which documents are being
  read. The node is held inside that transaction (just after it records its
  list, lock held, nothing committed); a replace started then must wait,
  and once the freeze commits it must see the document frozen and refuse
  (DocumentBeingReadError). Without the node's lock the replace would read
  the bid before the freeze commits, find nothing being read, and replace a
  document the extraction then reads.
- A re-parse against the same freeze: the parse job's reconcile takes the
  same lock, waits, then finds the document frozen and writes nothing.
- A remove against a citation written between the count and the delete.
  The count finds nothing; another connection then commits a citation of
  one of the document's chunks; the delete meets it (the foreign key is NO
  ACTION since migration 060) and the remove answers the recount
  (DocumentInUseError, naming the citation), never a database error.
- Two replaces of one document: one makes version 2; the other waits on
  the locks, then finds the document superseded and is refused, naming the
  version that won. One successor, never two (uq_document_successor is the
  last word; its own test is the migration test's).
- A replace of a pricing workbook against a resolve of a finding on it.
  The replace holds the document's row and takes the bid's row last; the
  resolve holds the bid's row and then writes its note as a chunk of the
  workbook, an insert that takes a key-share lock on the document's row.
  With FOR UPDATE on the document each waited on the other and Postgres
  aborted one (a 500). The document's lock is FOR NO KEY UPDATE, which
  lets the insert through: the replace is held just after it locks the
  document, the resolve must finish while it is held, and the replace then
  sets the resolve's new link invalid with the others.

Every value is fake. The node runs on no model: the extraction itself is
held, then stopped. The pricing check's explanations are scripted.
"""

import asyncio
import contextlib
import io
import uuid
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
import review_world
from document_versions import (
    chunks,
    document,
    drafts,
    install_parser,
    parse,
    parsed_document,
    remove,
    replace,
)
from openpyxl import Workbook
from sqlalchemy import func, select
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.commercial import FindingExplanation
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.commercial import PricingFinding
from tenderos_backend.db.models.compliance import EvidenceLink
from tenderos_backend.db.models.document import Document, DocumentIngestionRun
from tenderos_backend.db.repositories.workflow import WorkflowRepository
from tenderos_backend.db.session import get_session
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.ingestion_failures import BEING_READ
from tenderos_backend.domain.services import commercial_service, document_service
from tenderos_backend.orchestration.nodes import requirement_extraction

pytestmark = pytest.mark.asyncio

# Long enough for a replace that is not held to finish several times over.
NOT_HELD = 1.0
# Far longer than a resolve takes when nothing holds it (well under a second).
UNHELD_RESOLVE = 10.0

WORKBOOK = (
    Path(__file__).resolve().parent.parent.parent
    / "data"
    / "synthetic"
    / "tender_a"
    / "pricing_schedule_1.xlsx"
)
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
# data/synthetic/tender_a's first workbook alone gives four findings.
FINDINGS = 4


class _Stopped(Exception):
    """The held extraction, stopped once the test is done with it."""


def _state(run_id: uuid.UUID, world: dict) -> dict:
    return {
        "tender_id": str(world["tender"]),
        "organization_id": str(world["org"]),
        "workflow_run_id": str(run_id),
    }


@contextlib.asynccontextmanager
async def _extraction_held_in_its_freeze(monkeypatch, world: dict) -> AsyncIterator[asyncio.Event]:
    """The extraction node on a new run of the bid, started and held just
    after it records the documents it will read: the set lock held, nothing
    committed. Setting the event this yields lets the freeze commit; the
    extraction itself then waits (its task stays "running") until the block
    ends, and is stopped.

    Whatever the block asserts, the node is released and awaited on the way
    out. A failed assertion then fails its test at once; a held task left
    behind would keep a transaction open and hang the session's cleanup."""
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=world["tender"], prompt_bundle_version="test", model_config={}
        )
        await uow.commit()
    recorded = asyncio.Event()
    release = asyncio.Event()
    finish = asyncio.Event()
    record = WorkflowRepository.record_task_documents

    async def record_then_hold(self, task_id, document_ids):
        await record(self, task_id, document_ids)
        recorded.set()
        await release.wait()

    async def held_extraction(*args, **kwargs):
        await finish.wait()
        raise _Stopped()

    monkeypatch.setattr(WorkflowRepository, "record_task_documents", record_then_hold)
    monkeypatch.setattr(requirement_extraction, "_build_llm_client", lambda _org: object())
    monkeypatch.setattr(requirement_extraction, "extract_requirements", held_extraction)
    node = asyncio.create_task(
        requirement_extraction.requirement_extraction_node(_state(run.id, world))
    )
    try:
        await asyncio.wait_for(recorded.wait(), timeout=10)
        yield release
    finally:
        release.set()
        finish.set()
        (ended,) = await asyncio.wait_for(asyncio.gather(node, return_exceptions=True), timeout=30)
    assert isinstance(ended, _Stopped), ended


async def _settled(task: asyncio.Task) -> None:
    """End a task the test started, whatever state a failed assertion left
    it in, so it holds no connection when the test ends."""
    if not task.done():
        task.cancel()
    await asyncio.gather(task, return_exceptions=True)


async def test_a_replace_waits_for_the_extractions_freeze_then_refuses(monkeypatch):
    world = await review_world.bid()
    install_parser(monkeypatch)
    rfp = await parsed_document(world, uuid.uuid4().hex)

    async with _extraction_held_in_its_freeze(monkeypatch, world) as release:
        # The freeze holds the set lock and has committed nothing.
        change = asyncio.create_task(replace(world, rfp, uuid.uuid4().hex))
        try:
            done, _ = await asyncio.wait({change}, timeout=NOT_HELD)
            assert not done, "the replace did not wait for the extraction's freeze"

            release.set()
            with pytest.raises(document_service.DocumentBeingReadError):
                await asyncio.wait_for(change, timeout=10)
        finally:
            await _settled(change)
    assert (await document(rfp)).superseded_at is None


async def test_a_reparse_waits_for_the_extractions_freeze_then_writes_nothing(monkeypatch):
    """The parse job's reconcile takes the same lock as the freeze: a
    processing delivered while the node is freezing its list waits, then
    finds the document on the list and writes nothing (its run is failed
    with BEING_READ). Without the reconcile's lock it would retire F under
    the extraction's feet."""
    world = await review_world.bid()
    parser = install_parser(monkeypatch)
    rfp = await parsed_document(world, uuid.uuid4().hex)
    before = await chunks(rfp)

    async with _extraction_held_in_its_freeze(monkeypatch, world) as release:
        parser["drafts"] = drafts("ABCDE")
        job = asyncio.create_task(parse(rfp))
        try:
            done, _ = await asyncio.wait({job}, timeout=NOT_HELD)
            assert not done, "the reconcile did not wait for the extraction's freeze"

            release.set()
            await asyncio.wait_for(job, timeout=10)
        finally:
            await _settled(job)
    async with get_session() as session:
        (status, code) = (
            await session.execute(
                select(DocumentIngestionRun.status, DocumentIngestionRun.error_code).where(
                    DocumentIngestionRun.document_id == rfp
                )
            )
        ).one()
    assert (status, code) == ("failed", BEING_READ)
    after = await chunks(rfp)
    assert {n: (c.id, c.retired_at) for n, c in after.items()} == {
        n: (c.id, c.retired_at) for n, c in before.items()
    }


async def test_a_citation_written_between_the_count_and_the_delete_is_answered(monkeypatch):
    world = await review_world.bid()
    install_parser(monkeypatch)
    rfp = await parsed_document(world, uuid.uuid4().hex)
    cited = (await chunks(rfp))["C"].id
    requirement_id = await review_world.requirement(world)
    count = document_service.document_usage
    counted: list[dict] = []

    async def count_then_cite(session, document_id):
        found = await count(session, document_id)
        counted.append(found)
        if len(counted) == 1:
            # Another connection, committed before the delete. Once only:
            # the remove's recount after the refused delete comes here too.
            async with UnitOfWork() as uow:
                assert await uow.requirements.add_citation(requirement_id, cited) is True
                await uow.commit()
        return found

    monkeypatch.setattr(document_service, "document_usage", count_then_cite)

    with pytest.raises(document_service.DocumentInUseError) as refused:
        await remove(world, rfp)

    assert counted[0] == {}, "the first count found nothing"
    assert len(counted) == 2, "the refused delete is answered with a recount"
    assert refused.value.used_by == {"requirement_citation": 1}
    kept = await document(rfp)
    assert kept is not None
    assert set(await chunks(rfp)) == set("ABCDEF")
    # The file goes only after the delete commits: a refused delete keeps it.
    assert await storage.get(kept.storage_key)


async def test_two_replaces_of_one_document_make_one_version(monkeypatch):
    world = await review_world.bid()
    install_parser(monkeypatch)
    rfp = await parsed_document(world, uuid.uuid4().hex)

    results = await asyncio.gather(
        replace(world, rfp, uuid.uuid4().hex),
        replace(world, rfp, uuid.uuid4().hex),
        return_exceptions=True,
    )

    made = [r for r in results if not isinstance(r, BaseException)]
    refused = [r for r in results if isinstance(r, BaseException)]
    assert len(made) == 1 and len(refused) == 1, results
    (new, is_new) = made[0]
    assert is_new and new.version == 2 and new.supersedes_document_id == rfp
    assert isinstance(refused[0], document_service.DocumentSupersededError)
    assert refused[0].current_document_id == new.id
    async with get_session() as session:
        successors = await session.scalar(
            select(func.count()).select_from(Document).where(Document.supersedes_document_id == rfp)
        )
    assert successors == 1


def _corrected_workbook() -> bytes:
    """A small workbook with bytes of its own, as the corrected file."""
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Schedule"
    sheet.append(["Item", "Unit Cost", "Quantity", "Line Total", "Currency"])
    sheet.append([f"Supervision {uuid.uuid4().hex}", 10, 2, "=B2*C2", "INR"])
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


async def _validated_workbook(world: dict) -> tuple[uuid.UUID, uuid.UUID]:
    """A pricing workbook on the bid, checked, and one of its findings that
    names a sheet of it and is not resolved: (document id, finding id)."""
    document, _ = await document_service.create_document(
        tender_id=world["tender"],
        organization_id=world["org"],
        actor_user_id=world["actor"],
        filename=WORKBOOK.name,
        content=WORKBOOK.read_bytes(),
        mime_type=XLSX,
    )
    explainer = FakeLLMClient()
    explainer.script(
        "commercial_explanation",
        FindingExplanation,
        [
            FindingExplanation(severity="major", explanation="A pricing check found this.")
            for _ in range(FINDINGS)
        ],
    )
    found = await commercial_service.evaluate_commercial_for_tender(
        explainer, "fake-model", world["tender"]
    )
    assert len(found) == FINDINGS
    finding = next(f for f in found if f.pricing_document_id is not None and not f.resolved)
    return document.id, finding.id


async def test_a_resolve_finishes_while_a_replace_holds_its_workbook(monkeypatch):
    world = await review_world.bid()
    workbook, finding_id = await _validated_workbook(world)
    locked = asyncio.Event()
    release = asyncio.Event()
    put = storage.put

    async def held_put(key, data, content_type=None):
        # The replace stores its file just after it locks the document's
        # row: every check has passed and nothing is written yet.
        locked.set()
        await release.wait()
        await put(key, data, content_type=content_type)

    monkeypatch.setattr(storage, "put", held_put)
    change = asyncio.create_task(
        document_service.replace_document(
            workbook,
            world["org"],
            world["actor"],
            filename=WORKBOOK.name,
            content=_corrected_workbook(),
            mime_type=XLSX,
            kind=None,
            may_leave=lambda _kind: True,
        )
    )
    resolve: asyncio.Task | None = None
    try:
        await asyncio.wait_for(locked.wait(), timeout=10)
        resolve = asyncio.create_task(
            commercial_service.resolve_pricing_finding(finding_id, world["actor"])
        )
        done, _ = await asyncio.wait({resolve}, timeout=UNHELD_RESOLVE)
        assert done, "the resolve waited for the replace's lock on the document's row"
        assert resolve.result().resolved is True
        assert not change.done(), "the replace is still held"

        release.set()
        replaced = await asyncio.wait_for(change, timeout=10)
    finally:
        release.set()
        # Under FOR UPDATE the two are now in a deadlock; Postgres ends one
        # after its deadlock timeout. Give both that long before cancelling
        # whatever is left, so nothing outlives the test.
        started = {change} if resolve is None else {change, resolve}
        await asyncio.wait(started, timeout=15)
        for task in started:
            await _settled(task)

    assert replaced is not None
    (new, is_new) = replaced
    assert is_new and new.version == 2 and new.supersedes_document_id == workbook
    fingerprint = commercial_service.pricing_finding_evidence_fingerprint(finding_id)
    async with get_session() as session:
        finding = await session.get(PricingFinding, finding_id)
        (link,) = (
            (
                await session.execute(
                    select(EvidenceLink).where(
                        EvidenceLink.tender_id == world["tender"],
                        EvidenceLink.content_fingerprint == fingerprint,
                    )
                )
            )
            .scalars()
            .all()
        )
        (audit,) = (
            (
                await session.execute(
                    select(AuditEvent).where(
                        AuditEvent.action == "document_replace", AuditEvent.target_id == new.id
                    )
                )
            )
            .scalars()
            .all()
        )
    assert finding is not None and finding.resolved is True
    # The resolve wrote the link valid; the replace, which took the bid's
    # row after it, set it invalid with the old version's others.
    assert (link.validity_status, link.verified) == ("invalid", False)
    assert audit.event_metadata["links_set_invalid"] == 1
