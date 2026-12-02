"""Plan item 128: a resume's WORKED_ON call failing after its import no
longer leaves the employee's project links missing with no sign.

The call that links an imported resume's employee to the organization's
past projects ends a state on the resume's import item
(knowledge_import_items.project_links_*): pending, written with the item's
approval under the event whose job makes the call, then linked, or failed
with an import_failures code. The item itself stays approved, and its batch
counts it as imported. A person's "Retry linking projects"
(knowledge_service.retry_project_links) moves failed links to pending under
a new ResumeMergeApproved event, whose job makes the WORKED_ON call alone.

Real Postgres. The parse step and both model calls are replaced by a
recording stand-in (_Import, test_resume_import_items.py's, copied as this
codebase does for tests), so each test chooses what every call answers and
counts the paid calls. The retry's end-to-end test uses a strict
FakeLLMClient instead, so a profile call nobody scripted fails it.
Every fixture value is fake.
"""

import asyncio
import logging
import uuid
from types import SimpleNamespace

import pytest
from _lock_waits import first_then_second, pause_once
from sqlalchemy import func, select, update
from tenderos_backend.agents.knowledge.relationships import WorkedOnCandidate
from tenderos_backend.agents.llm.client import MalformedOutputError, TransientProviderError
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.knowledge import (
    ExtractedEmployeeProfile,
    ExtractedProjectMention,
    ExtractedRelationshipCandidate,
    RelationshipExtractionOutput,
)
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.knowledge import KnowledgeImportItem, KnowledgeRelationship
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.repositories.knowledge import KnowledgeRepository
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import import_failures
from tenderos_backend.domain.events.outbox_events import EVENT_RESUME_MERGE_APPROVED
from tenderos_backend.domain.services import auth_service, document_service, knowledge_service
from tenderos_worker import outbox_dispatcher
from tenderos_worker.jobs import knowledge_import

pytestmark = pytest.mark.asyncio

_PROVIDER_TEXT = "provider said: the request quoted CONFIDENTIAL-PROMPT-TEXT"
_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_PROJECT = "Harbor Bridge Retrofit"


async def _org() -> tuple[uuid.UUID, uuid.UUID]:
    registered = await auth_service.register(
        email=f"{uuid.uuid4()}@example.com",
        password=uuid.uuid4().hex,
        organization_name="Project Link Failures Org",
        display_name="Test User",
    )
    return registered.organization.id, registered.user.id


async def _resume(org_id: uuid.UUID, user_id: uuid.UUID, filename: str = "CV.docx"):
    """A resume document with one chunk of its own (the stand-in parse step
    writes none)."""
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
            chunk_text=f"Resume {label}. Worked on the {_PROJECT}.",
            normalized_text=f"resume {label}",
            content_hash=uuid.uuid4().hex,
        )
        await uow.commit()
    return document


async def _project(org_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        knowledge_item, _project_row = await uow.knowledge.create_past_project(
            organization_id=org_id,
            title=_PROJECT,
            content_fingerprint=uuid.uuid4().hex,
            client_name="Port Authority",
        )
        await uow.commit()
        return knowledge_item.id


def _profile(name: str = "Avery Quill") -> ExtractedEmployeeProfile:
    return ExtractedEmployeeProfile(
        name=name,
        confidence=0.9,
        project_mentions=[ExtractedProjectMention(name=_PROJECT, client="Port Authority")],
    )


class _Import:
    """Stands in for the parse step and both model calls. `profiles` holds,
    per document, what each profile call answers in turn; `profile_calls`
    counts them. WORKED_ON raises each of `worked_on_failures` in turn, then
    answers `worked_on_answer` (built from the call's candidates by
    `answer_with`); `worked_on_calls` counts its calls. The job's retry
    waits are recorded in `waits`, not slept."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.profiles: dict[uuid.UUID, list] = {}
        self.profile_calls = 0
        self.worked_on_failures: list[BaseException] = []
        self.worked_on_calls = 0
        self.answer_with = None
        self.during_profile = None
        self.during_worked_on = None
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
        return None

    async def _profile(self, client, model, chunks, organization_id):
        self.profile_calls += 1
        if self.during_profile is not None:
            await self.during_profile()
        outcome = self.profiles[chunks[0].document_id].pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome

    async def _worked_on(self, client, model, chunks, candidates, organization_id):
        self.worked_on_calls += 1
        if self.during_worked_on is not None:
            during, self.during_worked_on = self.during_worked_on, None
            await during()
        if self.worked_on_failures:
            raise self.worked_on_failures.pop(0)
        return self.answer_with(candidates) if self.answer_with is not None else []


@pytest.fixture
def model(monkeypatch) -> _Import:
    return _Import(monkeypatch)


async def _upload(org_id, user_id, documents) -> uuid.UUID:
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


async def _reload(item_id: uuid.UUID) -> KnowledgeImportItem:
    async with UnitOfWork() as uow:
        item = await uow.knowledge.get_import_item(item_id)
    assert item is not None
    return item


async def _run(batch_id: uuid.UUID, document, event_id: uuid.UUID | None = None) -> None:
    """The dispatcher's call for this resume's current import event."""
    if event_id is None:
        event_id = (await _item(batch_id, document)).import_event_id
    await knowledge_import.process_knowledge_document_import(
        str(document.id), str(batch_id), str(event_id) if event_id is not None else None
    )


async def _run_event(event_id: uuid.UUID) -> None:
    """The job the dispatcher enqueues for this outbox event, run here with
    the arguments the dispatcher gives it (its route, its job)."""
    async with UnitOfWork() as uow:
        event = await uow.session.get(OutboxEvent, event_id)
    assert event is not None
    route = outbox_dispatcher._ROUTES[(event.aggregate_type, event.event_type)]
    _queue, job, args, _job_id = route(event)
    await job(*args)


async def _links(item_id: uuid.UUID) -> tuple:
    item = await _reload(item_id)
    return (item.project_links_status, item.project_links_error_code, item.project_links_event_id)


async def _worked_on_rows(employee_id: uuid.UUID) -> list[KnowledgeRelationship]:
    async with UnitOfWork() as uow:
        result = await uow.session.execute(
            select(KnowledgeRelationship).where(
                KnowledgeRelationship.source_knowledge_item_id == employee_id,
                KnowledgeRelationship.relationship_type == "WORKED_ON",
            )
        )
        return list(result.scalars().all())


async def _merge_events(item_id: uuid.UUID) -> list[OutboxEvent]:
    async with UnitOfWork() as uow:
        result = await uow.session.execute(
            select(OutboxEvent)
            .where(
                OutboxEvent.aggregate_id == item_id,
                OutboxEvent.event_type == EVENT_RESUME_MERGE_APPROVED,
            )
            .order_by(OutboxEvent.created_at)
        )
        return list(result.scalars().all())


def _one_link(candidates) -> list[WorkedOnCandidate]:
    return [WorkedOnCandidate(project=candidates[0], llm_confidence=0.95, llm_reasoning="Named.")]


async def _imported_with_failed_links(model: _Import, org_id, user_id):
    """A resume imported as a new employee whose WORKED_ON call failed
    (an unreadable answer: one call, no retry). Returns (batch id, document,
    item)."""
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.profiles[document.id] = [_profile()]
    model.worked_on_failures = [MalformedOutputError(_PROVIDER_TEXT)]
    await _run(batch_id, document)
    item = await _item(batch_id, document)
    assert (item.status, item.project_links_status) == ("approved", "failed")
    return batch_id, document, item


# --- a new import --------------------------------------------------------------


async def test_a_worked_on_model_failure_after_its_retries_fails_the_links_only(model, caplog):
    """Design test 1: the item stays approved and its batch counts it as
    imported; the links read failed with the code, no relationship is
    written, the job returns normally, and the WARNING names the code and
    the class, never the provider's text, and no longer says the item was
    left as it was."""
    org_id, user_id = await _org()
    await _project(org_id)
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.profiles[document.id] = [_profile()]
    model.worked_on_failures = [TransientProviderError(_PROVIDER_TEXT)] * 3

    with caplog.at_level(logging.WARNING, logger=knowledge_import.logger.name):
        await _run(batch_id, document)

    item = await _item(batch_id, document)
    assert (item.status, item.error_code, item.error_message) == ("approved", None, None)
    assert (item.project_links_status, item.project_links_error_code) == (
        "failed",
        import_failures.PROVIDER_UNAVAILABLE,
    )
    assert item.project_links_event_id == item.import_event_id
    assert (model.worked_on_calls, model.waits) == (3, [60.0, 120.0])
    assert item.target_knowledge_item_id is not None
    assert await _worked_on_rows(item.target_knowledge_item_id) == []
    batch = await knowledge_service.get_import_batch(batch_id)
    assert batch is not None
    assert (batch.status, batch.total_items, batch.completed_items, batch.failed_items) == (
        "completed",
        1,
        1,
        0,
    )
    messages = [r.getMessage() for r in caplog.records]
    expected = (
        f"resume import for {document.filename}: project links failed: PROVIDER_UNAVAILABLE "
        f"(TransientProviderError); item {item.id}"
    )
    assert expected in messages
    assert not any("left as it was" in m for m in messages)
    assert not any("CONFIDENTIAL" in m for m in messages)


async def test_a_relationship_write_raising_fails_the_links_as_job_error_and_is_raised(
    model, monkeypatch
):
    """Design test 2: anything that is not a model failure is JOB_ERROR,
    recorded on the links, and raised again so RQ files its traceback. The
    item stays approved."""
    org_id, user_id = await _org()
    await _project(org_id)
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.profiles[document.id] = [_profile()]
    model.answer_with = _one_link

    async def broken_write(*args, **kwargs):
        raise RuntimeError("fake database error in the relationship write")

    monkeypatch.setattr(knowledge_import, "import_worked_on_relationship", broken_write)

    with pytest.raises(RuntimeError, match="relationship write"):
        await _run(batch_id, document)

    item = await _item(batch_id, document)
    assert item.status == "approved"
    assert (item.project_links_status, item.project_links_error_code) == (
        "failed",
        import_failures.JOB_ERROR,
    )


@pytest.mark.parametrize("projects", [1, 0])
async def test_a_worked_on_answer_links_the_projects(model, projects):
    """Design test 3: the links read linked under the import's event, with
    no code; also with no candidate projects (the fake provider's empty
    answer)."""
    org_id, user_id = await _org()
    if projects:
        await _project(org_id)
        model.answer_with = _one_link
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.profiles[document.id] = [_profile()]

    await _run(batch_id, document)

    item = await _item(batch_id, document)
    assert item.status == "approved"
    assert (item.project_links_status, item.project_links_error_code) == ("linked", None)
    assert item.project_links_event_id == item.import_event_id
    assert item.project_links_updated_at is not None
    assert item.target_knowledge_item_id is not None
    assert len(await _worked_on_rows(item.target_knowledge_item_id)) == projects


@pytest.mark.parametrize("ending", ["needs_review", "rejected"])
async def test_an_item_that_ends_in_review_or_rejected_has_no_links_state(model, ending):
    """Design test 4: only an item that settles into an employee gets a
    links state; one in review (a name-only match) makes no WORKED_ON call,
    and rejecting it writes none either."""
    org_id, user_id = await _org()
    async with UnitOfWork() as uow:
        await uow.knowledge.create_employee(
            organization_id=org_id,
            name="Avery Quill",
            content_fingerprint=uuid.uuid4().hex,
            title="Avery Quill",
        )
        await uow.commit()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.profiles[document.id] = [_profile()]

    await _run(batch_id, document)
    item = await _item(batch_id, document)
    assert item.status == "needs_review"
    if ending == "rejected":
        await knowledge_service.reject_import_item(item.id, org_id, user_id, "Not this person")

    assert await _links(item.id) == (None, None, None)
    assert model.worked_on_calls == 0


async def test_a_superseded_import_makes_no_worked_on_call_and_leaves_the_retrys_links(model):
    """Design test 5: the old job is inside its profile call when its item
    is failed, retried and imported by the retry's job (links linked under
    the retry's event). The old job's import then writes nothing, and it
    makes no WORKED_ON call of its own: one call in all, the retry's."""
    org_id, user_id = await _org()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    first = await _item(batch_id, document)
    model.profiles[document.id] = [_profile(), _profile()]

    async def retried_and_imported_meanwhile() -> None:
        model.during_profile = None
        async with UnitOfWork() as uow:
            await uow.knowledge.finish_import_item(
                first.id,
                first.import_event_id,
                status="failed",
                error_code=import_failures.WORKER_LOST,
                error_message=import_failures.MESSAGES[import_failures.WORKER_LOST],
            )
            await uow.commit()
        retried = await knowledge_service.retry_import_item(first.id, org_id, user_id)
        await _run(batch_id, document, event_id=retried.import_event_id)

    model.during_profile = retried_and_imported_meanwhile

    await _run(batch_id, document, event_id=first.import_event_id)

    item = await _item(batch_id, document)
    assert item.status == "approved" and item.import_event_id != first.import_event_id
    assert await _links(item.id) == ("linked", None, item.import_event_id)
    assert model.worked_on_calls == 1


# --- a merge approval, and import as a new person ------------------------------


async def _in_review(model: _Import, org_id, user_id) -> tuple[KnowledgeImportItem, uuid.UUID]:
    """A resume item in review naming an existing employee (a name-only
    match), and that employee's id."""
    async with UnitOfWork() as uow:
        knowledge_item, _employee = await uow.knowledge.create_employee(
            organization_id=org_id,
            name="Avery Quill",
            content_fingerprint=uuid.uuid4().hex,
            title="Avery Quill",
        )
        await uow.commit()
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    model.profiles[document.id] = [_profile()]
    await _run(batch_id, document)
    item = await _item(batch_id, document)
    assert item.status == "needs_review"
    return item, knowledge_item.id


async def _approve(item: KnowledgeImportItem, org_id, user_id, decision: str) -> None:
    if decision == "merge":
        async with UnitOfWork() as uow:
            employee = await uow.knowledge.get_employee(item.target_knowledge_item_id)
        assert employee is not None
        await knowledge_service.approve_import_item(
            item.id,
            org_id,
            user_id,
            target_fingerprint=knowledge_service.resume_target_fingerprint(employee),
        )
    else:
        candidates = await knowledge_service.list_resume_candidates(item.batch_id)
        await knowledge_service.import_item_as_new_employee(
            item.id, org_id, user_id, candidates[item.id].fingerprint
        )


@pytest.mark.parametrize("decision", ["merge", "new"])
@pytest.mark.parametrize("answer", ["links", "failure"])
async def test_an_approval_writes_pending_under_its_event_and_the_job_ends_it(
    model, decision, answer
):
    """Design tests 6 and 7: the merge approval, and import as a new
    person, write pending under the ResumeMergeApproved event they create,
    in the same transaction; that event's job ends it linked, or failed with
    its code."""
    org_id, user_id = await _org()
    await _project(org_id)
    item, _employee = await _in_review(model, org_id, user_id)
    assert await _links(item.id) == (None, None, None)

    await _approve(item, org_id, user_id, decision)

    (event,) = await _merge_events(item.id)
    approved = await _reload(item.id)
    assert approved.status == "approved"
    assert await _links(item.id) == ("pending", None, event.id)
    assert approved.project_links_updated_at is not None

    if answer == "links":
        model.answer_with = _one_link
    else:
        model.worked_on_failures = [MalformedOutputError(_PROVIDER_TEXT)]
    await _run_event(event.id)

    if answer == "links":
        assert await _links(item.id) == ("linked", None, event.id)
        assert approved.target_knowledge_item_id is not None
        assert len(await _worked_on_rows(approved.target_knowledge_item_id)) == 1
    else:
        assert await _links(item.id) == ("failed", import_failures.UNREADABLE_ANSWER, event.id)
    assert (await _reload(item.id)).status == "approved"


# --- the retry -----------------------------------------------------------------


async def test_a_retry_makes_the_worked_on_call_alone_and_links_the_projects(monkeypatch):
    """Design test 8, with a strict FakeLLMClient: the retry writes one new
    ResumeMergeApproved event with a fresh key, the links pending under it
    and one audit row. The event's job (run through the dispatcher's own
    route for it) makes the WORKED_ON call only: no second profile call is
    scripted, so one would fail the test. It writes the relationship and
    ends the links linked."""
    org_id, user_id = await _org()
    project_id = await _project(org_id)
    document = await _resume(org_id, user_id)
    batch_id = await _upload(org_id, user_id, [document])
    fake = FakeLLMClient()
    fake.script("resume_extraction", ExtractedEmployeeProfile, [_profile()])
    fake.script_malformed("worked_on_extraction", RelationshipExtractionOutput)
    fake.script_malformed("worked_on_extraction", RelationshipExtractionOutput)
    monkeypatch.setattr(knowledge_import, "_build_llm_client", lambda _organization_id: fake)

    async def no_parse(_document_id: str) -> None:
        return None

    monkeypatch.setattr(knowledge_import, "parse_and_embed_document", no_parse)
    await _run(batch_id, document)
    item = await _item(batch_id, document)
    assert (item.project_links_status, item.project_links_error_code) == (
        "failed",
        import_failures.UNREADABLE_ANSWER,
    )

    retried = await knowledge_service.retry_project_links(item.id, org_id, user_id)

    (event,) = await _merge_events(item.id)
    assert event.idempotency_key.startswith(f"resume_merge_approved:{item.id}:")
    assert (retried.project_links_status, retried.project_links_error_code) == ("pending", None)
    assert retried.project_links_event_id == event.id
    assert retried.status == "approved"
    async with UnitOfWork() as uow:
        audits = (
            (
                await uow.session.execute(
                    select(AuditEvent).where(
                        AuditEvent.action == "knowledge_import_item_project_links_retry",
                        AuditEvent.target_id == item.id,
                    )
                )
            )
            .scalars()
            .all()
        )
    assert len(audits) == 1
    assert audits[0].before == {
        "project_links_status": "failed",
        "project_links_error_code": import_failures.UNREADABLE_ANSWER,
    }
    assert audits[0].after == {
        "project_links_status": "pending",
        "project_links_event_id": str(event.id),
    }

    fake.script(
        "worked_on_extraction",
        RelationshipExtractionOutput,
        [
            RelationshipExtractionOutput(
                relationships=[
                    ExtractedRelationshipCandidate(
                        target_ref="project_1", confidence=0.95, reasoning="Named."
                    )
                ]
            )
        ],
    )
    await _run_event(event.id)

    assert await _links(item.id) == ("linked", None, event.id)
    assert item.target_knowledge_item_id is not None
    (relationship,) = await _worked_on_rows(item.target_knowledge_item_id)
    assert (relationship.target_knowledge_item_id, relationship.verified) == (project_id, True)
    assert [c["agent_name"] for c in fake.calls] == [
        "resume_extraction",
        "worked_on_extraction",
        "worked_on_extraction",
        "worked_on_extraction",
    ]


async def test_two_retries_at_once_write_one_event_and_refuse_the_second(model, monkeypatch):
    """Design test 10: the first retry stops after moving the links to
    pending, holding the item's row lock; the second waits on that lock,
    then reads pending and is refused. One event, one audit row."""
    org_id, user_id = await _org()
    _batch_id, _document, item = await _imported_with_failed_links(model, org_id, user_id)
    reached, release = pause_once(
        monkeypatch, KnowledgeRepository, "requeue_failed_project_links", after=True
    )
    first = asyncio.create_task(knowledge_service.retry_project_links(item.id, org_id, user_id))

    one, two, waiting = await first_then_second(
        first,
        reached,
        release,
        lambda: knowledge_service.retry_project_links(item.id, org_id, user_id),
        "the second retry never waited on the item's row lock",
    )

    assert isinstance(one, KnowledgeImportItem) and one.project_links_status == "pending"
    assert isinstance(two, knowledge_service.ProjectLinksNotFailedError)
    assert two.status == "pending"
    assert any("knowledge_import_items" in q for q in waiting)
    events = await _merge_events(item.id)
    assert len(events) == 1
    assert (await _reload(item.id)).project_links_event_id == events[0].id
    async with UnitOfWork() as uow:
        count = (
            await uow.session.execute(
                select(func.count())
                .select_from(AuditEvent)
                .where(
                    AuditEvent.action == "knowledge_import_item_project_links_retry",
                    AuditEvent.target_id == item.id,
                )
            )
        ).scalar_one()
    assert count == 1


# --- the job's guard -----------------------------------------------------------


async def test_a_redelivery_after_the_links_are_linked_makes_no_call(model):
    """Design test 11, first case."""
    org_id, user_id = await _org()
    item, _employee = await _in_review(model, org_id, user_id)
    await _approve(item, org_id, user_id, "merge")
    (event,) = await _merge_events(item.id)
    await _run_event(event.id)
    assert (await _links(item.id))[0] == "linked"
    calls = model.worked_on_calls

    await _run_event(event.id)

    assert model.worked_on_calls == calls
    assert await _links(item.id) == ("linked", None, event.id)


async def test_the_old_event_after_a_retry_makes_no_call_and_leaves_the_new_state(model):
    """Design test 11, second case: the approval's job is redelivered after
    a person retried the failed links: it stops at its guard, and the links
    stay pending under the retry's event (the old job's end write could not
    have matched them anyway)."""
    org_id, user_id = await _org()
    item, _employee = await _in_review(model, org_id, user_id)
    await _approve(item, org_id, user_id, "merge")
    (approval_event,) = await _merge_events(item.id)
    model.worked_on_failures = [MalformedOutputError(_PROVIDER_TEXT)]
    await _run_event(approval_event.id)
    await knowledge_service.retry_project_links(item.id, org_id, user_id)
    retry_event = (await _merge_events(item.id))[-1]
    calls = model.worked_on_calls

    await _run_event(approval_event.id)

    assert model.worked_on_calls == calls
    assert await _links(item.id) == ("pending", None, retry_event.id)


@pytest.mark.parametrize("answer", ["links", "failure"])
async def test_a_job_past_its_guard_cannot_overwrite_a_retry(model, answer):
    """The approval's job is inside its WORKED_ON call when the reaper ends
    its links (WORKER_LOST) and a person retries them. Whatever the old call
    then answers, its end write names the approval's event and matches
    nothing: the links stay pending under the retry's event."""
    org_id, user_id = await _org()
    await _project(org_id)
    item, _employee = await _in_review(model, org_id, user_id)
    await _approve(item, org_id, user_id, "merge")
    (approval_event,) = await _merge_events(item.id)

    async def reaped_and_retried_meanwhile() -> None:
        async with UnitOfWork() as uow:
            assert await uow.knowledge.end_project_links(
                item.id, approval_event.id, "failed", import_failures.WORKER_LOST
            )
            await uow.commit()
        await knowledge_service.retry_project_links(item.id, org_id, user_id)

    model.during_worked_on = reaped_and_retried_meanwhile
    if answer == "links":
        model.answer_with = _one_link
    else:
        model.worked_on_failures = [MalformedOutputError(_PROVIDER_TEXT)]

    await _run_event(approval_event.id)

    retry_event = (await _merge_events(item.id))[-1]
    assert retry_event.id != approval_event.id
    assert await _links(item.id) == ("pending", None, retry_event.id)


async def test_a_job_from_before_051_runs_as_before_and_writes_no_state(model):
    """Design test 11, third case: a job enqueued before this change has no
    event id; its item's links (none, approved before 051) are not touched,
    and the call is made as before."""
    org_id, user_id = await _org()
    item, _employee = await _in_review(model, org_id, user_id)
    await _approve(item, org_id, user_id, "merge")
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(KnowledgeImportItem)
            .where(KnowledgeImportItem.id == item.id)
            .values(
                project_links_status=None,
                project_links_event_id=None,
                project_links_updated_at=None,
            )
        )
        await uow.commit()

    await knowledge_import.process_resume_merge_approved(str(item.id))

    assert model.worked_on_calls == 1
    assert await _links(item.id) == (None, None, None)
