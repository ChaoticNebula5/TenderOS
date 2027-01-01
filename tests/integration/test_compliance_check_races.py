"""PR 56: a compliance check beside the other writers of one compliance
answer. Until PR 56 every evaluation ran on the workflow queue's one worker,
one job at a time; a check runs on the operations worker, beside it.

Each test orders two transactions by row locks, never by sleeps
(_lock_waits): the first writer is stopped inside its transaction, the second
is started and seen waiting on a lock in pg_stat_activity, and the SQL it
waits with is asserted, so the test names the lock that makes the outcome
right.

- Two first answers for a requirement with no entry (change A): both read
  "no entry"; the second insert breaks the entry's one-per-requirement key,
  and the shared evaluation persists the same answer once more.
- A check and an edit of the requirement's wording.
- A check and a reanalysis job's evaluation of one entry.

Real Postgres. The model call and retrieval are replaced.
"""

import asyncio
import logging
import uuid

import pytest
from _helpers import register_org_and_tender
from _lock_waits import first_then_second, pause_once
from compliance_acts import approve
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.compliance import ComplianceEntry
from tenderos_backend.db.repositories.compliance import ComplianceRepository
from tenderos_backend.db.repositories.requirements import RequirementRepository
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    compliance_service,
    manual_analysis_service,
    operation_service,
    requirement_service,
)
from tenderos_backend.domain.services.compliance_service import (
    SufficiencyResult,
    persist_compliance_decision,
)
from tenderos_backend.domain.services.requirement_service import wording_hash
from tenderos_worker.jobs import operations as operation_jobs
from tenderos_worker.jobs.operations import run_operation

pytestmark = pytest.mark.asyncio

TEXT = "The bidder shall hold a valid ISO 27001 certificate."
CHANGED = "The bidder shall hold a valid ISO 9001 certificate."
NOT_MET = "non_compliant"
NO_EVIDENCE = "evidence_unavailable"
CLEARED_ON_REEVALUATION = "compliance_approval_cleared_on_reevaluation"
ONE_ENTRY_PER_REQUIREMENT = "compliance_entries_requirement_id_key"


async def _bid() -> dict:
    tag = uuid.uuid4().hex[:10]
    registered, tender = await register_org_and_tender(
        f"race-{tag}@example.com", f"Race {tag} Org", "Check races"
    )
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="rfp",
            filename="rfp.docx",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/octet-stream",
            file_size_bytes=10,
            tender_id=tender.id,
        )
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text=TEXT,
            normalized_text=TEXT.lower(),
            content_hash=uuid.uuid4().hex,
        )
        requirement = await uow.requirements.create(
            tender_id=tender.id,
            display_code="ELIG-001",
            requirement_text=TEXT,
            normalized_text=TEXT,
            category="eligibility",
            mandatory=True,
            source_chunk_id=chunk.id,
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
    return {
        "org": registered.organization.id,
        "user": registered.user.id,
        "tender": tender.id,
        "requirement": requirement.id,
    }


def _model_answers(monkeypatch, statuses: list[str]) -> list[str]:
    """The model call replaced: each call takes the next status, in call
    order. Retrieval finds nothing. Returns the wording each call was given,
    so its length is the number of model calls."""
    remaining = list(statuses)
    given: list[str] = []

    async def _propose(_client, _model, requirement_text, _candidates, _tender_id, **_owners):
        given.append(requirement_text)
        status = remaining.pop(0)
        return ComplianceProposal(
            status=status,
            evidence_refs=[],
            confidence=0.5,
            reasoning_summary=f"Answer {len(given)}: {status}.",
        )

    async def _no_knowledge(*_args, **_kwargs):
        return []

    monkeypatch.setattr(compliance_service, "propose_compliance", _propose)
    monkeypatch.setattr(compliance_service, "search_company_knowledge", _no_knowledge)
    monkeypatch.setattr(operation_jobs, "_build_llm_client", lambda _org: FakeLLMClient())
    return given


async def _evaluate(requirement_id: uuid.UUID) -> ComplianceEntry:
    """What the run's compliance step and the reanalysis job call."""
    return await compliance_service.evaluate_compliance_for_requirement(
        FakeLLMClient(), "fake-model", requirement_id
    )


async def _check(bid: dict) -> str:
    """The request and the worker's job; returns the operation's id."""
    requested = await manual_analysis_service.request_compliance_check(
        bid["requirement"], bid["org"], bid["user"]
    )
    await run_operation(str(requested.operation.id))
    return str(requested.operation.id)


async def _entries(requirement_id: uuid.UUID) -> list[ComplianceEntry]:
    async with get_session() as session:
        rows = await session.execute(
            select(ComplianceEntry).where(ComplianceEntry.requirement_id == requirement_id)
        )
        return list(rows.scalars().all())


async def _cleared(entry_id: uuid.UUID) -> list[AuditEvent]:
    async with get_session() as session:
        rows = await session.execute(
            select(AuditEvent).where(
                AuditEvent.target_id == entry_id, AuditEvent.action == CLEARED_ON_REEVALUATION
            )
        )
        return list(rows.scalars().all())


def _waits_on(queries: list[str], table: str) -> bool:
    """One of the waiting statements is a row lock on this table."""
    return any(f"FROM {table}" in " ".join(q.split()) and "FOR " in q for q in queries)


# --- two first answers (change A) -------------------------------------------


async def test_the_key_the_retry_names_is_the_one_in_the_catalog():
    """The retry acts on one constraint by name, and the name is the
    database's: read here from the catalog of the test database, which is
    built from the models, as migration 058's test reads the migrated one."""
    async with get_session() as session:
        names = (
            (
                await session.execute(
                    text(
                        "SELECT conname FROM pg_constraint WHERE conrelid = "
                        "'compliance_entries'::regclass AND contype = 'u'"
                    )
                )
            )
            .scalars()
            .all()
        )
    assert ONE_ENTRY_PER_REQUIREMENT in names
    assert compliance_service._ONE_ENTRY_PER_REQUIREMENT == ONE_ENTRY_PER_REQUIREMENT


async def test_two_first_answers_at_once_both_land_on_one_entry(monkeypatch, caplog):
    """The first writer has inserted the entry and not committed. The second
    read "no entry" before that and waits on the requirement's row; released,
    its own insert breaks the one-per-requirement key. Its answer is then
    persisted again as a re-evaluation of the first writer's entry: one
    entry, both answers written in order, one model call each, no error."""
    bid = await _bid()
    given = _model_answers(monkeypatch, [NOT_MET, NO_EVIDENCE])
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "create_compliance_entry", after=True
    )

    with caplog.at_level(logging.INFO, logger=compliance_service.__name__):
        first, second, waiting_sql = await first_then_second(
            asyncio.create_task(_evaluate(bid["requirement"])),
            reached,
            release,
            lambda: _evaluate(bid["requirement"]),
            "the second first answer did not wait for the first",
        )

    assert not isinstance(first, BaseException), first
    assert not isinstance(second, BaseException), second
    assert _waits_on(waiting_sql, "requirements"), waiting_sql
    # One model call each: the retry persists the answer it already has.
    assert given == [TEXT, TEXT]
    (entry,) = await _entries(bid["requirement"])
    assert first.id == second.id == entry.id
    # In order: the first writer's answer, then the second's over it.
    assert (entry.status, entry.automated_status) == (NO_EVIDENCE, NO_EVIDENCE)
    assert entry.reasoning_summary == "Answer 2: evidence_unavailable."
    assert entry.analysed_text_hash == wording_hash(TEXT)
    assert [r for r in caplog.records if "persisting this answer again" in r.getMessage()]


class _DriverError(Exception):
    """Stands in for asyncpg's error, which carries the constraint's name."""

    def __init__(self, constraint_name: str | None) -> None:
        super().__init__("driver error")
        self.constraint_name = constraint_name


def _integrity_error(constraint: str | None) -> IntegrityError:
    """An IntegrityError as db/integrity.violated_constraint reads one: the
    driver's error, with the constraint's name, as the DBAPI error's cause."""
    orig = Exception("dbapi error")
    orig.__cause__ = _DriverError(constraint)
    return IntegrityError("INSERT INTO compliance_entries ...", {}, orig)


@pytest.mark.parametrize(
    "constraint",
    ["ck_compliance_entry_status", "compliance_entries_pkey", None],
    ids=["a-check-constraint", "another-unique-key", "no-name"],
)
async def test_any_other_integrity_error_is_raised_and_not_retried(monkeypatch, constraint):
    bid = await _bid()
    given = _model_answers(monkeypatch, [NOT_MET])
    attempts: list[int] = []

    async def _persist(*_args, **_kwargs):
        attempts.append(1)
        raise _integrity_error(constraint)

    monkeypatch.setattr(compliance_service, "persist_compliance_decision", _persist)

    with pytest.raises(IntegrityError):
        await _evaluate(bid["requirement"])

    assert len(attempts) == 1
    assert len(given) == 1


async def test_a_second_failure_on_the_same_key_is_raised(monkeypatch):
    """One retry, not a loop: the entry the other writer made is found by
    the second attempt, so a second break of the key is not this race."""
    bid = await _bid()
    given = _model_answers(monkeypatch, [NOT_MET])
    attempts: list[dict] = []

    async def _persist(*_args, **kwargs):
        attempts.append(kwargs)
        raise _integrity_error(ONE_ENTRY_PER_REQUIREMENT)

    monkeypatch.setattr(compliance_service, "persist_compliance_decision", _persist)

    with pytest.raises(IntegrityError):
        await _evaluate(bid["requirement"])

    # The same answer, the same wording and the same documents read (none
    # here) both times, and one model call.
    assert len(attempts) == 2
    assert attempts[0] == attempts[1] == {"evaluated_text": TEXT, "documents_read": set()}
    assert len(given) == 1


# --- a check and an edit ------------------------------------------------------


async def test_a_checks_write_waits_for_an_edit_and_is_judged_against_the_new_wording(
    monkeypatch,
):
    """The edit has locked the entry, written the new wording and not
    committed. The check read the old wording, and its write waits on the
    entry's row. Released, it finds the entry the edit marked and the new
    wording: its answer is stored for the old wording (the hash), and the
    operation says the request was not met. Without the entry lock, or with
    the requirement read first, the write would wait elsewhere or not at
    all; the lock order is the edit's own (entry, then requirement)."""
    bid = await _bid()
    proposal = ComplianceProposal(
        status=NOT_MET, evidence_refs=[], confidence=0.5, reasoning_summary="The first analysis."
    )
    first_answer = await persist_compliance_decision(
        bid["requirement"],
        proposal,
        SufficiencyResult(status=NOT_MET, downgraded=False, reason="test"),
        [],
        evaluated_text=TEXT,
    )
    await approve(first_answer.id, bid["user"], shows=NOT_MET)
    given = _model_answers(monkeypatch, [NO_EVIDENCE])
    reached, release = pause_once(monkeypatch, RequirementRepository, "update_fields", after=True)

    edit, operation_id, waiting_sql = await first_then_second(
        asyncio.create_task(
            requirement_service.patch_requirement(
                bid["requirement"], bid["org"], uuid.uuid4(), requirement_text=CHANGED
            )
        ),
        reached,
        release,
        lambda: _check(bid),
        "the check's write did not wait for the edit",
    )

    assert not isinstance(edit, BaseException), edit
    assert not isinstance(operation_id, BaseException), operation_id
    assert _waits_on(waiting_sql, "compliance_entries"), waiting_sql
    assert given == [TEXT], "the check read the wording before the edit committed"
    (entry,) = await _entries(bid["requirement"])
    assert entry.requirement_changed_at is not None
    assert entry.human_approved is False
    assert entry.automated_status == NO_EVIDENCE
    assert entry.analysed_text_hash == wording_hash(TEXT)
    operation = await operation_service.get_operation(uuid.UUID(operation_id))
    assert (operation.status, operation.error_code) == ("failed", "REQUIREMENT_TEXT_CHANGED")


# --- a check and a reanalysis on one entry -----------------------------------


@pytest.mark.parametrize("first_writer", ["reanalysis", "check"])
async def test_a_check_and_a_reanalysis_of_one_entry_run_one_after_the_other(
    monkeypatch, first_writer
):
    """Both evaluate an approved entry and both get the same new answer. The
    first has written and not committed; the second waits on the entry's row
    and then judges its answer against the first's, so the approval is
    cleared once, whichever goes first. Reading the entry without the lock,
    the second would compare with the answer from before the first and write
    a second "approval cleared" row."""
    bid = await _bid()
    proposal = ComplianceProposal(
        status=NOT_MET, evidence_refs=[], confidence=0.5, reasoning_summary="The first analysis."
    )
    first_answer = await persist_compliance_decision(
        bid["requirement"],
        proposal,
        SufficiencyResult(status=NOT_MET, downgraded=False, reason="test"),
        [],
        evaluated_text=TEXT,
    )
    await approve(first_answer.id, bid["user"], shows=NOT_MET)
    given = _model_answers(monkeypatch, [NO_EVIDENCE, NO_EVIDENCE])
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "update_compliance_entry", after=True
    )

    def reanalysis():
        return _evaluate(bid["requirement"])

    def check():
        return _check(bid)

    start_first, start_second = (
        (reanalysis, check)
        if first_writer == "reanalysis"
        else (
            check,
            reanalysis,
        )
    )

    first, second, waiting_sql = await first_then_second(
        asyncio.create_task(start_first()),
        reached,
        release,
        start_second,
        "the second evaluation's write did not wait for the first",
    )

    assert not isinstance(first, BaseException), first
    assert not isinstance(second, BaseException), second
    assert _waits_on(waiting_sql, "compliance_entries"), waiting_sql
    assert len(given) == 2
    (entry,) = await _entries(bid["requirement"])
    assert (entry.status, entry.automated_status, entry.human_approved) == (
        NO_EVIDENCE,
        NO_EVIDENCE,
        False,
    )
    assert len(await _cleared(entry.id)) == 1
