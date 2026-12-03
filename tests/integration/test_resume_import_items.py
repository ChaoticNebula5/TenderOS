"""Plan item 122: a resume whose import call fails no longer disappears
from its batch.

The upload writes one pending item per resume, each naming the outbox event
that will import it, in one transaction (knowledge_service.
create_resume_import_batch). The import job (jobs/knowledge_import.py) ends
that item one way or the other, and only while it is pending under its own
event: approved or needs_review with the extracted profile, or failed with
a closed code (domain/import_failures.py) and that code's fixed message. A
person's retry (knowledge_service.retry_import_item) moves the item to a new
event, so a job it superseded can neither call the model nor write.

Real Postgres; the parse step and both model calls are replaced by a
recording stand-in (_Import), as test_resume_merge_worker.py does, so each
test chooses what every call answers and counts the paid calls. The last
test runs the real ingestion step.
"""

import io
import uuid
from types import SimpleNamespace

import docx
import pytest
from sqlalchemy import func, select, update
from tenderos_backend.agents.llm import gemini_adapter
from tenderos_backend.agents.llm.client import (
    DailyQuotaExhaustedError,
    LLMTimeoutError,
    MalformedOutputError,
    ModelNotFoundError,
    ProviderRequestRejectedError,
    RateLimitedError,
    TransientProviderError,
)
from tenderos_backend.agents.schemas.knowledge import ExtractedEmployeeProfile
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import DocumentIngestionRun
from tenderos_backend.db.models.knowledge import KnowledgeImportItem
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import import_failures
from tenderos_backend.domain.events.outbox_events import EVENT_KNOWLEDGE_DOCUMENT_UPLOADED
from tenderos_backend.domain.services import auth_service, document_service, knowledge_service
from tenderos_worker.jobs import ingestion, knowledge_import
from tenderos_worker.jobs.workflow import WORKFLOW_JOB_TIMEOUT_SECONDS

pytestmark = pytest.mark.asyncio

# Text a provider's error might carry. No part of it may reach the item.
_PROVIDER_TEXT = "provider said: the request quoted CONFIDENTIAL-PROMPT-TEXT"
_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


async def _org() -> tuple[uuid.UUID, uuid.UUID]:
    registered = await auth_service.register(
        email=f"{uuid.uuid4()}@example.com",
        password=uuid.uuid4().hex,
        organization_name="Resume Import Items Org",
        display_name="Test User",
    )
    return registered.organization.id, registered.user.id


async def _resume(org_id: uuid.UUID, user_id: uuid.UUID, filename: str = "CV.docx"):
    """A resume document with one chunk of its own, so the job's model call
    has chunks to read (the stand-in parse step writes none)."""
    label = uuid.uuid4().hex
    document, _ = await document_service.create_document(
        organization_id=org_id,
        actor_user_id=user_id,
        filename=filename,
        content=f"placeholder:{label}".encode(),
        mime_type=_DOCX,
        side="company",
        doc_type="resume",
    )
    async with UnitOfWork() as uow:
        await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text=f"Resume {label}",
            normalized_text=f"resume {label}",
            content_hash=uuid.uuid4().hex,
        )
        await uow.commit()
    return document


def _profile(name: str = "Avery Quill", email: str | None = None) -> ExtractedEmployeeProfile:
    return ExtractedEmployeeProfile(name=name, email=email, confidence=0.9)


class _Import:
    """Stands in for the parse step and both model calls. `outcomes` holds,
    per document, what each profile call answers in turn (a profile, or an
    exception to raise); `calls` records every profile call's document and
    `parses` every parse, so a test counts the paid calls. `during_call`
    runs inside the profile call, before it answers.

    Plan item 123a: the job's retry waits are recorded in `waits`, not
    slept. WORKED_ON raises each of `worked_on_failures` in turn, then
    `worked_on_error` every time if set, else answers; `worked_on_calls`
    counts its calls."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.outcomes: dict[uuid.UUID, list] = {}
        self.calls: list[uuid.UUID] = []
        self.parses: list[str] = []
        self.parse_failures: set[str] = set()
        self.during_call = None
        self.worked_on_error: BaseException | None = None
        self.worked_on_failures: list[BaseException] = []
        self.worked_on_calls = 0
        self.waits: list[float] = []
        monkeypatch.setattr(
            knowledge_import, "_build_llm_client", lambda _organization_id: SimpleNamespace()
        )
        monkeypatch.setattr(knowledge_import, "parse_and_embed_document", self._parse)
        monkeypatch.setattr(knowledge_import, "extract_employee_profile", self._profile)
        monkeypatch.setattr(knowledge_import, "extract_worked_on", self._worked_on)
        monkeypatch.setattr(knowledge_import, "_sleep", self._wait)

    async def _wait(self, seconds: float) -> None:
        self.waits.append(seconds)

    async def _parse(self, document_id: str) -> None:
        self.parses.append(document_id)
        if document_id in self.parse_failures:
            self.parse_failures.discard(document_id)
            raise ValueError(f"cannot read the file: {_PROVIDER_TEXT}")

    async def _profile(self, client, model, chunks, organization_id):
        document_id = chunks[0].document_id
        self.calls.append(document_id)
        if self.during_call is not None:
            await self.during_call(document_id)
        outcome = self.outcomes[document_id].pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome

    async def _worked_on(self, client, model, chunks, candidates, organization_id):
        self.worked_on_calls += 1
        if self.worked_on_failures:
            raise self.worked_on_failures.pop(0)
        if self.worked_on_error is not None:
            raise self.worked_on_error
        return []


@pytest.fixture
def model(monkeypatch) -> _Import:
    return _Import(monkeypatch)


async def _upload(org_id: uuid.UUID, user_id: uuid.UUID, documents) -> uuid.UUID:
    progress = await knowledge_service.create_resume_import_batch(
        org_id, user_id, [(d.id, d.filename) for d in documents]
    )
    return progress.id


async def _item(batch_id: uuid.UUID, document) -> KnowledgeImportItem:
    async with UnitOfWork() as uow:
        item = await uow.knowledge.get_import_item_by_source_ref(
            batch_id, knowledge_service.resume_source_ref(document.id, document.filename)
        )
    assert item is not None
    return item


async def _run(batch_id: uuid.UUID, document, event_id: uuid.UUID | None = None) -> None:
    """The dispatcher's call for this resume's current event (or `event_id`)."""
    if event_id is None:
        event_id = (await _item(batch_id, document)).import_event_id
    await knowledge_import.process_knowledge_document_import(
        str(document.id), str(batch_id), str(event_id) if event_id is not None else None
    )


async def _set_item(item_id: uuid.UUID, **values) -> None:
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(KnowledgeImportItem).where(KnowledgeImportItem.id == item_id).values(**values)
        )
        await uow.commit()


async def _employee(org_id: uuid.UUID, name: str, email: str | None = None) -> uuid.UUID:
    async with UnitOfWork() as uow:
        knowledge_item, _employee = await uow.knowledge.create_employee(
            organization_id=org_id,
            name=name,
            content_fingerprint=uuid.uuid4().hex,
            title=name,
            email=email,
        )
        await uow.commit()
        return knowledge_item.id


async def _employee_count(org_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        return len(await uow.knowledge.list_knowledge_items_for_org(org_id, item_type="employee"))


# --- the upload --------------------------------------------------------------


async def test_the_upload_writes_one_pending_item_and_its_event_per_resume():
    """The batch's total is the resumes uploaded from its first read, and
    each item names the event that will import it. The same file twice
    under the same name is one item and one event."""
    org_id, user_id = await _org()
    documents = [await _resume(org_id, user_id, f"cv{i}.docx") for i in range(4)]

    progress = await knowledge_service.create_resume_import_batch(
        org_id, user_id, [(d.id, d.filename) for d in [*documents, documents[0]]]
    )

    assert (progress.status, progress.total_items, progress.completed_items) == (
        "processing",
        4,
        0,
    )
    assert progress.failed_items == 0
    async with UnitOfWork() as uow:
        items = await uow.knowledge.list_import_items_for_batch(progress.id)
        events = (
            (
                await uow.session.execute(
                    select(OutboxEvent).where(
                        OutboxEvent.event_type == EVENT_KNOWLEDGE_DOCUMENT_UPLOADED,
                        OutboxEvent.payload["batch_id"].astext == str(progress.id),
                    )
                )
            )
            .scalars()
            .all()
        )
    assert len(items) == 4 and len(events) == 4
    by_event = {e.id: e for e in events}
    for item in items:
        assert item.status == "pending"
        assert item.extracted_payload == {}
        event = by_event[item.import_event_id]
        assert event.payload == {
            "document_id": str(item.source_document_id),
            "batch_id": str(progress.id),
        }
        document = next(d for d in documents if d.id == item.source_document_id)
        assert item.source_ref == knowledge_service.resume_source_ref(
            document.id, document.filename
        )


# --- the job's success path --------------------------------------------------


@pytest.mark.parametrize("branch", ["new", "merge", "review"])
async def test_the_import_writes_the_profile_onto_the_item_made_at_upload(model, branch):
    """Each resolution branch writes the profile into extracted_payload of
    the item the upload made (before, only the insert wrote it, and an item
    found pending kept {})."""
    org_id, user_id = await _org()
    if branch == "merge":
        existing = await _employee(org_id, "Avery Quill", "avery@example.test")
    elif branch == "review":
        existing = await _employee(org_id, "Avery Quill")
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    profile = _profile(email="avery@example.test")
    model.outcomes[document.id] = [profile]

    await _run(batch_id, document)

    item = await _item(batch_id, document)
    assert item.extracted_payload == profile.model_dump()
    assert item.status == ("needs_review" if branch == "review" else "approved")
    if branch == "new":
        assert item.target_knowledge_item_id is not None
    else:
        assert item.target_knowledge_item_id == existing
    assert (item.error_code, model.calls) == (None, [document.id])


# --- the job's failures ------------------------------------------------------


@pytest.mark.parametrize(
    ("raised", "code"),
    [
        (TransientProviderError(_PROVIDER_TEXT), import_failures.PROVIDER_UNAVAILABLE),
        (LLMTimeoutError(_PROVIDER_TEXT), import_failures.PROVIDER_TIMEOUT),
        (RateLimitedError(_PROVIDER_TEXT, 3.0), import_failures.RATE_LIMITED),
        (DailyQuotaExhaustedError(_PROVIDER_TEXT, None), import_failures.DAILY_QUOTA),
        (MalformedOutputError(_PROVIDER_TEXT), import_failures.UNREADABLE_ANSWER),
        (ProviderRequestRejectedError(400, "INVALID_ARGUMENT"), import_failures.PROVIDER_REJECTED),
        (ModelNotFoundError(_PROVIDER_TEXT), import_failures.PROVIDER_REJECTED),
        (None, import_failures.DOCUMENT_UNREADABLE),
    ],
    ids=lambda value: value if isinstance(value, str) else type(value).__name__,
)
async def test_a_failure_ends_the_item_with_its_code_and_fixed_message(model, raised, code):
    """A model or file failure ends the item failed with its code and the
    code's own sentence, never the exception's text, and the job returns
    normally (the item, the trace row and the log hold it).

    Plan item 123a: a transient code's failure is retried in the job first,
    so it is scripted for all 3 attempts (it was scripted once) and made 3
    calls with waits of 60 and 120 s; any other failure makes one call and
    no wait."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    attempts = 3 if code in import_failures.TRANSIENT_CODES else 1
    if raised is None:
        model.parse_failures.add(str(document.id))
    else:
        model.outcomes[document.id] = [raised] * attempts

    await _run(batch_id, document)

    item = await _item(batch_id, document)
    assert (item.status, item.error_code) == ("failed", code)
    assert item.error_message == import_failures.MESSAGES[code]
    assert "CONFIDENTIAL" not in item.error_message
    assert model.calls == ([] if raised is None else [document.id] * attempts)
    assert model.waits == ([60.0, 120.0] if attempts == 3 else [])


async def test_one_failed_resume_of_four_is_counted_and_named(model):
    """The run's case (batch aec6eb10): one of four resumes timed out. The
    batch read Done, 3 of 3, 0 failed; now it reads 4 in all, 3 completed
    and 1 failed (the screen's Done with failures), and the failed item is
    there to see."""
    org_id, user_id = await _org()
    documents = [await _resume(org_id, user_id, f"cv{i}.docx") for i in range(4)]
    batch_id = await _upload(org_id, user_id, documents)
    for i, document in enumerate(documents):
        # Plan item 123a: the timeout for every attempt the job now makes.
        model.outcomes[document.id] = (
            [LLMTimeoutError(_PROVIDER_TEXT)] * 3 if i == 2 else [_profile(f"Person {i}")]
        )
        await _run(batch_id, document)

    batch = await knowledge_service.get_import_batch(batch_id)
    assert batch is not None
    assert (batch.status, batch.total_items, batch.completed_items, batch.failed_items) == (
        "completed",
        4,
        3,
        1,
    )
    assert (await _item(batch_id, documents[2])).error_code == import_failures.PROVIDER_TIMEOUT


async def test_every_resume_failing_reads_failed(model):
    """Before, a batch whose every resume failed had no items and read
    Queued for good."""
    org_id, user_id = await _org()
    documents = [await _resume(org_id, user_id, f"cv{i}.docx") for i in range(2)]
    batch_id = await _upload(org_id, user_id, documents)
    for document in documents:
        # Plan item 123a: the failure for every attempt the job now makes.
        model.outcomes[document.id] = [TransientProviderError(_PROVIDER_TEXT)] * 3
        await _run(batch_id, document)

    batch = await knowledge_service.get_import_batch(batch_id)
    assert batch is not None
    assert (batch.status, batch.total_items, batch.failed_items) == ("failed", 2, 2)


async def test_an_unexpected_error_ends_the_item_as_job_error_and_is_raised(model):
    """Anything that is not a model or file failure is JOB_ERROR, and the
    job raises it again so RQ files the traceback (Q3 a)."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.outcomes[document.id] = [RuntimeError(_PROVIDER_TEXT)]

    with pytest.raises(RuntimeError):
        await _run(batch_id, document)

    item = await _item(batch_id, document)
    assert (item.status, item.error_code) == ("failed", import_failures.JOB_ERROR)
    assert item.error_message == import_failures.MESSAGES[import_failures.JOB_ERROR]


async def test_a_failure_after_the_import_leaves_the_item_imported(model):
    """WORKED_ON's call fails after the resume imported: the imported item
    stays approved. Plan item 128: the failure is recorded on the item's
    project links instead (test_project_link_failures.py has the rest)."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.outcomes[document.id] = [_profile()]
    model.worked_on_error = TransientProviderError(_PROVIDER_TEXT)

    await _run(batch_id, document)

    item = await _item(batch_id, document)
    assert (item.status, item.error_code, item.error_message) == ("approved", None, None)
    assert (item.project_links_status, item.project_links_error_code) == (
        "failed",
        import_failures.PROVIDER_UNAVAILABLE,
    )


# --- the guard: no paid call for an item already ended or superseded ---------


@pytest.mark.parametrize("status", ["approved", "needs_review", "failed", "rejected"])
async def test_a_job_whose_item_has_ended_makes_no_model_call(model, status):
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    item = await _item(batch_id, document)
    await _set_item(item.id, status=status)

    await _run(batch_id, document)

    assert (model.calls, model.parses) == ([], [])
    assert (await _item(batch_id, document)).status == status


async def test_a_superseded_job_makes_no_model_call(model):
    """The item is pending under another event (a person retried it after
    the reaper gave up on this job): the old job stops at its guard."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    old_event = (await _item(batch_id, document)).import_event_id
    new_event = uuid.uuid4()
    await _set_item((await _item(batch_id, document)).id, import_event_id=new_event)

    await _run(batch_id, document, event_id=old_event)

    assert (model.calls, model.parses) == ([], [])
    item = await _item(batch_id, document)
    assert (item.status, item.import_event_id) == ("pending", new_event)


@pytest.mark.parametrize("answer", ["profile", "failure"])
async def test_a_superseded_job_past_its_guard_cannot_overwrite_the_item(model, answer):
    """The old job is inside its model call when the reaper fails its item
    and a person retries it (a new event). Whatever the old call then
    answers, the old job writes nothing: the item stays pending under the
    retry's event, with no payload. The retry's job then imports it, onto
    the same employee the superseded job made (its fingerprint is this
    resume's document), so no duplicate."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    first = await _item(batch_id, document)
    retried: dict[str, uuid.UUID] = {}

    async def reaper_then_retry(_document_id):
        async with UnitOfWork() as uow:
            await uow.knowledge.finish_import_item(
                first.id,
                first.import_event_id,
                status="failed",
                error_code=import_failures.WORKER_LOST,
                error_message=import_failures.MESSAGES[import_failures.WORKER_LOST],
            )
            await uow.commit()
        item = await knowledge_service.retry_import_item(first.id, org_id, user_id)
        retried["event"] = item.import_event_id
        model.during_call = None

    model.during_call = reaper_then_retry
    model.outcomes[document.id] = [
        _profile() if answer == "profile" else TransientProviderError(_PROVIDER_TEXT),
        _profile(),
    ]

    await _run(batch_id, document, event_id=first.import_event_id)

    item = await _item(batch_id, document)
    assert (item.status, item.import_event_id) == ("pending", retried["event"])
    assert (item.extracted_payload, item.target_knowledge_item_id, item.error_code) == (
        {},
        None,
        None,
    )

    await _run(batch_id, document)

    item = await _item(batch_id, document)
    assert item.status == "approved"
    assert await _employee_count(org_id) == 1


# --- older events and the other caller ---------------------------------------


@pytest.mark.parametrize("event", ["its own", "none"])
async def test_an_event_from_before_the_upload_wrote_items_still_imports(model, event):
    """An event written before migration 048 has no item: the job writes it,
    pending under its own event (or none, for a job enqueued before this
    change), and imports it."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch = await knowledge_service.create_import_batch(org_id, "bulk_resumes", None, user_id)
    event_id = uuid.uuid4() if event == "its own" else None
    model.outcomes[document.id] = [_profile()]

    await knowledge_import.process_knowledge_document_import(
        str(document.id), str(batch.id), str(event_id) if event_id else None
    )

    item = await _item(batch.id, document)
    assert (item.status, item.import_event_id) == ("approved", event_id)
    assert item.extracted_payload == _profile().model_dump()


async def test_a_replaced_resume_has_its_pending_item_and_event_from_the_start(model):
    org_id, user_id = await _org()
    employee_id = await _employee(org_id, "Avery Quill")
    buf = io.BytesIO()
    doc = docx.Document()
    doc.add_paragraph(f"Avery Quill {uuid.uuid4().hex}")
    doc.save(buf)

    await knowledge_service.replace_employee_resume(
        employee_id, org_id, user_id, "avery.docx", buf.getvalue(), _DOCX
    )

    async with UnitOfWork() as uow:
        (batch,) = await uow.knowledge.list_import_batches_for_org(org_id)
        (item,) = await uow.knowledge.list_import_items_for_batch(batch.id)
        event = await uow.session.get(OutboxEvent, item.import_event_id)
        document = await uow.documents.get(item.source_document_id)
    assert batch.import_type == "bulk_resumes"
    assert item.status == "pending"
    assert event is not None and event.payload["batch_id"] == str(batch.id)
    assert document is not None
    assert item.source_ref == knowledge_service.resume_source_ref(document.id, document.filename)


# --- capability statements (Q4 a) --------------------------------------------


@pytest.mark.parametrize(
    ("raised", "code"),
    [
        (TransientProviderError(_PROVIDER_TEXT), import_failures.PROVIDER_UNAVAILABLE),
        (RuntimeError(_PROVIDER_TEXT), import_failures.JOB_ERROR),
    ],
    ids=["model", "unexpected"],
)
async def test_a_failed_capability_statement_reads_failed_and_is_not_called_again(
    monkeypatch, raised, code
):
    """Before, it had no items and no completed_at and read Queued for
    good. Now one whole-file item carries the code's message, the batch
    reads Failed, and a later delivery makes no second model call."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id, "capabilities.docx")
    batch = await knowledge_service.create_import_batch(org_id, "manual", document.id, user_id)
    calls: list[int] = []

    async def no_parse(_document_id):
        return None

    async def failing_extract(client, model, chunks, organization_id):
        calls.append(1)
        raise raised

    async def no_wait(_seconds):
        return None

    monkeypatch.setattr(knowledge_import, "parse_and_embed_document", no_parse)
    monkeypatch.setattr(knowledge_import, "extract_capability_statement", failing_extract)
    monkeypatch.setattr(knowledge_import, "_build_llm_client", lambda _o: SimpleNamespace())
    monkeypatch.setattr(knowledge_import, "_sleep", no_wait)

    for _delivery in range(2):
        if code == import_failures.JOB_ERROR and not calls:
            with pytest.raises(RuntimeError):
                await knowledge_import.process_knowledge_document_import(
                    str(document.id), str(batch.id)
                )
        else:
            await knowledge_import.process_knowledge_document_import(
                str(document.id), str(batch.id)
            )

    progress = await knowledge_service.get_import_batch(batch.id)
    assert progress is not None
    assert (progress.status, progress.total_items, progress.failed_items) == ("failed", 1, 1)
    async with UnitOfWork() as uow:
        (item,) = await uow.knowledge.list_import_items_for_batch(batch.id)
    assert (item.error_code, item.error_message) == (code, import_failures.MESSAGES[code])
    # Plan item 123a: the model failure is a transient code, retried in the
    # job (3 calls on the first delivery; it was 1); the second delivery
    # still makes none.
    assert calls == ([1, 1, 1] if code in import_failures.TRANSIENT_CODES else [1])


# --- the retry, end to end ----------------------------------------------------


async def test_a_retried_resume_imports_and_no_imported_resume_is_called_again(model):
    """Of four resumes one fails; a person retries it and its new job
    imports it. Every old job delivered again stops at its guard. In all,
    one model call per resume and one for the retry: nothing imported is
    ever called again."""
    org_id, user_id = await _org()
    documents = [await _resume(org_id, user_id, f"cv{i}.docx") for i in range(4)]
    batch_id = await _upload(org_id, user_id, documents)
    old_events = {}
    for i, document in enumerate(documents):
        # Plan item 123a: the job retries a timeout itself now, so it fails
        # all three of its attempts before a person's retry imports it.
        model.outcomes[document.id] = (
            [LLMTimeoutError(_PROVIDER_TEXT)] * 3 + [_profile("Person 1")]
            if i == 1
            else [_profile(f"Person {i}")]
        )
        old_events[document.id] = (await _item(batch_id, document)).import_event_id
        await _run(batch_id, document)
    failed = await _item(batch_id, documents[1])
    assert failed.status == "failed"

    retried = await knowledge_service.retry_import_item(failed.id, org_id, user_id)
    assert retried.import_event_id != failed.import_event_id
    await _run(batch_id, documents[1])
    for document in documents:
        await _run(batch_id, document, event_id=old_events[document.id])

    assert sorted(model.calls) == sorted([d.id for d in documents] + [documents[1].id] * 3)
    batch = await knowledge_service.get_import_batch(batch_id)
    assert batch is not None
    assert (batch.status, batch.completed_items, batch.failed_items) == ("completed", 4, 0)
    async with UnitOfWork() as uow:
        audit = (
            (
                await uow.session.execute(
                    select(AuditEvent).where(
                        AuditEvent.action == "knowledge_import_item_retry",
                        AuditEvent.target_id == failed.id,
                    )
                )
            )
            .scalars()
            .all()
        )
    assert len(audit) == 1


async def test_a_retry_after_an_unreadable_file_parses_it_again(model):
    """Addition 2: a retry after DOCUMENT_UNREADABLE runs the parse again
    (the next test shows the real ingestion step does not skip a failed
    run)."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.parse_failures.add(str(document.id))
    model.outcomes[document.id] = [_profile()]
    await _run(batch_id, document)
    failed = await _item(batch_id, document)
    assert failed.error_code == import_failures.DOCUMENT_UNREADABLE

    await knowledge_service.retry_import_item(failed.id, org_id, user_id)
    await _run(batch_id, document)

    assert model.parses == [str(document.id), str(document.id)]
    assert (await _item(batch_id, document)).status == "approved"


async def test_ingestion_parses_a_failed_document_again_and_skips_a_parsed_one(monkeypatch):
    """Addition 2, on the real ingestion step: a document whose run failed
    is parsed again (its run is not "completed"); once it has parsed, a
    later call skips it."""
    org_id, user_id = await _org()
    buf = io.BytesIO()
    doc = docx.Document()
    doc.add_paragraph(f"Avery Quill, surveyor. {uuid.uuid4().hex}")
    doc.save(buf)
    document, _ = await document_service.create_document(
        organization_id=org_id,
        actor_user_id=user_id,
        filename="avery.docx",
        content=buf.getvalue(),
        mime_type=_DOCX,
        side="company",
        doc_type="resume",
    )
    real_extract = ingestion._extract_blocks
    reads: list[int] = []

    def fails_once(filename, content):
        reads.append(1)
        if len(reads) == 1:
            raise ValueError("the file could not be read")
        return real_extract(filename, content)

    monkeypatch.setattr(ingestion, "_extract_blocks", fails_once)

    with pytest.raises(ValueError):
        await ingestion.parse_and_embed_document(str(document.id))
    await ingestion.parse_and_embed_document(str(document.id))
    await ingestion.parse_and_embed_document(str(document.id))

    assert len(reads) == 2
    async with UnitOfWork() as uow:
        runs = (
            await uow.session.execute(
                select(DocumentIngestionRun.status, func.count())
                .where(DocumentIngestionRun.document_id == document.id)
                .group_by(DocumentIngestionRun.status)
            )
        ).all()
        stored = await uow.documents.get(document.id)
        chunks = await uow.documents.list_chunks_for_document(document.id)
    assert [tuple(r) for r in runs] == [("completed", 1)]
    assert stored is not None and stored.parse_status == "parsed"
    assert chunks


# --- plan item 123a: the job's own retries -----------------------------------


@pytest.mark.parametrize(
    "transient",
    [
        TransientProviderError(_PROVIDER_TEXT),
        LLMTimeoutError(_PROVIDER_TEXT),
        RateLimitedError(_PROVIDER_TEXT, 0.0),
    ],
    ids=lambda e: type(e).__name__,
)
async def test_a_transient_failure_then_an_answer_imports_the_resume(model, transient):
    """Q5 a: the run's case, one slow or refused call and then an answer,
    now imports within the job: 2 calls, one wait of 60 s (a 429's 0 s ask
    floored), and no failure written."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.outcomes[document.id] = [transient, _profile()]

    await _run(batch_id, document)

    item = await _item(batch_id, document)
    assert (item.status, item.error_code) == ("approved", None)
    assert model.calls == [document.id, document.id]
    assert model.waits == [60.0]


@pytest.mark.parametrize(
    ("asked", "waits", "calls", "status"),
    [(90.0, [90.0], 2, "approved"), (300.0, [], 1, "failed")],
    ids=["asked 90 s", "asked 300 s"],
)
async def test_a_429s_own_wait_is_taken_up_to_120_s(model, asked, waits, calls, status):
    """A longer ask than the schedule's is waited as asked; one over 120 s
    fails the item at once as RATE_LIMITED rather than hold the workflow
    worker."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.outcomes[document.id] = [RateLimitedError(_PROVIDER_TEXT, asked), _profile()]

    await _run(batch_id, document)

    item = await _item(batch_id, document)
    assert item.status == status
    if status == "failed":
        assert item.error_code == import_failures.RATE_LIMITED
    assert (model.waits, len(model.calls)) == (waits, calls)


async def test_an_item_retried_by_a_person_during_the_wait_gets_no_further_call(model, monkeypatch):
    """The guard is read again before each attempt: the reaper failed the
    item and a person retried it (a new event) while this job waited, so
    this job stops, writes nothing, and the retry's own job imports it."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    first = await _item(batch_id, document)
    model.outcomes[document.id] = [TransientProviderError(_PROVIDER_TEXT), _profile()]

    async def reaper_then_retry_during_the_wait(seconds: float) -> None:
        model.waits.append(seconds)
        async with UnitOfWork() as uow:
            await uow.knowledge.finish_import_item(
                first.id,
                first.import_event_id,
                status="failed",
                error_code=import_failures.WORKER_LOST,
                error_message=import_failures.MESSAGES[import_failures.WORKER_LOST],
            )
            await uow.commit()
        await knowledge_service.retry_import_item(first.id, org_id, user_id)

    monkeypatch.setattr(knowledge_import, "_sleep", reaper_then_retry_during_the_wait)

    await _run(batch_id, document, event_id=first.import_event_id)

    assert model.calls == [document.id]
    item = await _item(batch_id, document)
    assert item.status == "pending"
    assert item.import_event_id != first.import_event_id
    assert (item.error_code, item.extracted_payload) == (None, {})


async def test_no_retry_is_taken_that_would_end_past_the_jobs_deadline(model, monkeypatch):
    """A retry is taken only if the job, after the wait and one more call,
    still ends 60 s before RQ's job timeout. With a 250 s timeout, the first
    wait (60 s) and a call (180 s) would end at 240 s, past 190 s."""
    monkeypatch.setattr(knowledge_import, "_JOB_TIMEOUT_SECONDS", 250)
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.outcomes[document.id] = [LLMTimeoutError(_PROVIDER_TEXT), _profile()]

    await _run(batch_id, document)

    item = await _item(batch_id, document)
    assert (item.status, item.error_code) == ("failed", import_failures.PROVIDER_TIMEOUT)
    assert (model.calls, model.waits) == ([document.id], [])


async def test_the_job_deadline_is_the_rq_job_timeout_and_the_adapters_call_deadline():
    """The two numbers the deadline check reads are the ones it is about."""
    assert knowledge_import._JOB_TIMEOUT_SECONDS == WORKFLOW_JOB_TIMEOUT_SECONDS
    assert knowledge_import._ONE_CALL_SECONDS == gemini_adapter._CALL_DEADLINE_SECONDS


async def test_worked_on_alone_is_retried_after_the_resume_imported(model):
    """Q6 a: WORKED_ON's call is retried on its own; the profile is not
    asked again and the import is not repeated."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.outcomes[document.id] = [_profile()]
    model.worked_on_failures = [TransientProviderError(_PROVIDER_TEXT)]

    await _run(batch_id, document)

    item = await _item(batch_id, document)
    assert item.status == "approved"
    assert model.calls == [document.id], "the profile asked once"
    assert (model.worked_on_calls, model.waits) == (2, [60.0])


async def test_a_merge_approvals_worked_on_is_retried_the_same_way(model):
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.outcomes[document.id] = [_profile()]
    await _run(batch_id, document)
    item = await _item(batch_id, document)
    assert item.status == "approved" and model.worked_on_calls == 1
    model.worked_on_failures = [LLMTimeoutError(_PROVIDER_TEXT)]

    await knowledge_import.process_resume_merge_approved(str(item.id))

    assert (model.worked_on_calls, model.waits) == (3, [60.0])


async def test_a_capability_statement_is_retried_and_completes(monkeypatch):
    """Its extraction and its DEMONSTRATES call each fail once and are
    retried in the job; the batch completes with its project and
    capability."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id, "capabilities.docx")
    batch = await knowledge_service.create_import_batch(org_id, "manual", document.id, user_id)
    calls = {"extract": 0, "demonstrates": 0}
    waits: list[float] = []

    async def no_parse(_document_id):
        return None

    async def extract_fails_once(client, model, chunks, organization_id):
        calls["extract"] += 1
        if calls["extract"] == 1:
            raise TransientProviderError(_PROVIDER_TEXT)
        chunk = chunks[0]
        return SimpleNamespace(
            past_projects=[
                knowledge_service.ResolvedPastProject(
                    name="Harbour Bridge retrofit",
                    client="Port Authority",
                    year="2022",
                    description="Seismic retrofit of a harbour bridge.",
                    source_ref="p1",
                    chunk_id=chunk.id,
                    document_id=document.id,
                )
            ],
            capabilities=[
                knowledge_service.ResolvedCapability(
                    name="Seismic retrofit",
                    description="Structural assessment and seismic retrofit.",
                    source_ref="c1",
                    chunk_id=chunk.id,
                    document_id=document.id,
                )
            ],
        )

    async def demonstrates_fails_once(*args, **kwargs):
        calls["demonstrates"] += 1
        if calls["demonstrates"] == 1:
            raise LLMTimeoutError(_PROVIDER_TEXT)
        return []

    async def record_wait(seconds: float) -> None:
        waits.append(seconds)

    monkeypatch.setattr(knowledge_import, "parse_and_embed_document", no_parse)
    monkeypatch.setattr(knowledge_import, "extract_capability_statement", extract_fails_once)
    monkeypatch.setattr(knowledge_import, "extract_demonstrates", demonstrates_fails_once)
    monkeypatch.setattr(knowledge_import, "_build_llm_client", lambda _o: SimpleNamespace())
    monkeypatch.setattr(knowledge_import, "_sleep", record_wait)

    await knowledge_import.process_knowledge_document_import(str(document.id), str(batch.id))

    async with UnitOfWork() as uow:
        stored = await uow.knowledge.get_import_batch(batch.id)
        items = await uow.knowledge.list_import_items_for_batch(batch.id)
    assert stored is not None and stored.completed_at is not None
    assert len(items) == 2, "the project's and the capability's items"
    assert (calls, waits) == ({"extract": 2, "demonstrates": 2}, [60.0, 60.0])
