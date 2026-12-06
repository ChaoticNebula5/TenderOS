"""PR 56: checking one requirement's compliance again, as an operation.

A person asks (manual_analysis_service.request_compliance_check), the worker
runs it (jobs/operations.run_operation, kind compliance_check). The handler
has no rule of its own: it calls the evaluation the run's compliance step
calls, so every transition below is the existing write's
(compliance_service.persist_compliance_decision), reached through the real
request and the real handler. The numbered tests are the rows of the design's
table of transitions.

What is new and tested here:
- the model call is recorded under the operation (agent_traces.operation_id);
- the entry records which wording its answer is for (analysed_text_hash, D6),
  on every write, whether or not anything else changes;
- two endings of the handler's own: REQUIREMENT_GONE and
  REQUIREMENT_TEXT_CHANGED.

Real Postgres. The model call and retrieval are replaced (retrieval finds
nothing; the stand-in answers a scripted status), except in the trace test,
which runs the real call against FakeLLMClient. non_compliant and
evidence_unavailable are the two statuses used: the sufficiency rule leaves
both as they are with no evidence. Readiness is evaluated on an unprojected
graph and only the categories named are read.
"""

import uuid

import pytest
from _helpers import register_org_and_tender
from sqlalchemy import select, text
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.db.models.agent_trace import AgentTrace
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.compliance import ComplianceEntry
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    compliance_service,
    manual_analysis_service,
    operation_service,
    readiness_service,
    requirement_service,
)
from tenderos_backend.domain.services.compliance_service import (
    SufficiencyResult,
    approve_compliance_entry,
    override_compliance_entry,
    persist_compliance_decision,
)
from tenderos_backend.domain.services.requirement_service import wording_hash
from tenderos_worker.jobs import operations as operation_jobs
from tenderos_worker.jobs.operations import run_operation

pytestmark = pytest.mark.asyncio

TEXT = "The bidder shall have a turnover of at least 50% of the bid value."
CHANGED = "The bidder shall have a turnover of at least 40% of the bid value."
CHANGED_AGAIN = "The bidder shall have a turnover of at least 30% of the bid value."
NOT_MET = "non_compliant"
NO_EVIDENCE = "evidence_unavailable"
CLARIFY = "clarification_required"
CLEARED_ON_REEVALUATION = "compliance_approval_cleared_on_reevaluation"
CLEARED_ON_EDIT = requirement_service.COMPLIANCE_APPROVAL_CLEARED_ON_REQUIREMENT_EDIT
PREDATES = readiness_service.COMPLIANCE_DECISION_PREDATES_EDIT
REOPENED = readiness_service.REOPENED_COMPLIANCE_DECISION
UNRESOLVED = readiness_service.UNRESOLVED_MANDATORY_REQUIREMENT


async def _bid() -> dict:
    """An organization with one member, a tender and one chunk every
    requirement here cites."""
    tag = uuid.uuid4().hex[:10]
    registered, tender = await register_org_and_tender(
        f"check-{tag}@example.com", f"Check {tag} Org", "Check again"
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
        await uow.commit()
    return {
        "org": registered.organization.id,
        "user": registered.user.id,
        "tender": tender.id,
        "chunk": chunk.id,
    }


async def _requirement(bid: dict, code: str = "ELIG-001", wording: str = TEXT) -> uuid.UUID:
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.create(
            tender_id=bid["tender"],
            display_code=code,
            requirement_text=wording,
            normalized_text=" ".join(wording.split()),
            category="eligibility",
            mandatory=True,
            source_chunk_id=bid["chunk"],
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return requirement.id


async def _answered(
    requirement_id: uuid.UUID, status: str = NOT_MET, *, wording: str | None = TEXT
) -> ComplianceEntry:
    """An earlier answer of the analysis, written as the evaluation writes
    it (with the wording it was for, unless `wording` is None)."""
    proposal = ComplianceProposal(
        status=status, evidence_refs=[], confidence=0.5, reasoning_summary="The first analysis."
    )
    sufficiency = SufficiencyResult(status=status, downgraded=False, reason="test")
    return await persist_compliance_decision(
        requirement_id, proposal, sufficiency, [], evaluated_text=wording
    )


def _model_answers(monkeypatch, status: str, during=None) -> list[dict]:
    """The evaluation's model call replaced: it runs `during` (writes that
    commit after the evaluation read the wording and before it writes its
    answer), then answers `status`. Retrieval finds nothing. Returns what
    each call was given."""
    calls: list[dict] = []

    async def _propose(_client, _model, requirement_text, _candidates, _tender_id, **owners):
        calls.append({"text": requirement_text, **owners})
        if during is not None:
            await during()
        return ComplianceProposal(
            status=status, evidence_refs=[], confidence=0.5, reasoning_summary="The check."
        )

    async def _no_knowledge(*_args, **_kwargs):
        return []

    monkeypatch.setattr(compliance_service, "propose_compliance", _propose)
    monkeypatch.setattr(compliance_service, "search_company_knowledge", _no_knowledge)
    monkeypatch.setattr(operation_jobs, "_build_llm_client", lambda _org: FakeLLMClient())
    return calls


async def _check(bid: dict, requirement_id: uuid.UUID) -> AsyncOperation:
    """The request, then the worker's job for it. Returns the operation as
    it ended."""
    requested = await manual_analysis_service.request_compliance_check(
        requirement_id, bid["org"], bid["user"]
    )
    assert requested.created is True
    assert requested.operation.target_id == requirement_id
    await run_operation(str(requested.operation.id))
    operation = await operation_service.get_operation(requested.operation.id)
    assert operation is not None
    return operation


async def _entry(requirement_id: uuid.UUID) -> ComplianceEntry | None:
    async with get_session() as session:
        return (
            await session.execute(
                select(ComplianceEntry).where(ComplianceEntry.requirement_id == requirement_id)
            )
        ).scalar_one_or_none()


async def _audit_actions(entry_id: uuid.UUID) -> list[tuple[str, str]]:
    """(action, actor_id) of every audit row about this entry, oldest first."""
    async with get_session() as session:
        rows = await session.execute(
            select(AuditEvent)
            .where(AuditEvent.target_id == entry_id)
            .order_by(AuditEvent.created_at, AuditEvent.id)
        )
        return [(row.action, row.actor_id) for row in rows.scalars().all()]


async def _version(tender_id: uuid.UUID) -> int:
    async with get_session() as session:
        return (
            await session.execute(
                text("SELECT state_version FROM tenders WHERE id = :id"), {"id": tender_id}
            )
        ).scalar_one()


async def _blockers(tender_id: uuid.UUID, category: str) -> list[dict]:
    result = await readiness_service.evaluate_readiness(tender_id)
    return [b for b in result.blockers if b["category"] == category]


async def _edit(bid: dict, requirement_id: uuid.UUID, wording: str) -> None:
    await requirement_service.patch_requirement(
        requirement_id, bid["org"], uuid.uuid4(), requirement_text=wording
    )


async def _flag(entry: ComplianceEntry) -> bool:
    """analysis_for_current_wording as the compliance routes serve it."""
    return (await compliance_service.analysis_for_current_wording([entry]))[entry.id]


# --- the ten transitions -----------------------------------------------------


async def test_1_a_requirement_with_no_answer_gets_its_first_one(monkeypatch):
    bid = await _bid()
    requirement_id = await _requirement(bid)
    before = await readiness_service.evaluate_readiness(bid["tender"])
    assert before.counts["requirements_not_checked"] == 1
    assert [b["reason"] for b in before.blockers if b["category"] == UNRESOLVED] == ["not_checked"]
    calls = _model_answers(monkeypatch, NOT_MET)

    operation = await _check(bid, requirement_id)

    assert (operation.status, operation.error_code) == ("succeeded", None)
    # The wording was read by the job, and the call names the operation as
    # its one owner.
    assert [c["text"] for c in calls] == [TEXT]
    assert calls[0]["operation_id"] == operation.id
    assert calls[0]["workflow_run_id"] is None and calls[0]["reanalysis_claim_id"] is None
    entry = await _entry(requirement_id)
    assert entry is not None
    assert (entry.status, entry.decided_by, entry.human_approved) == (NOT_MET, "analysis", False)
    assert entry.analysed_text_hash == wording_hash(TEXT)
    assert await _audit_actions(entry.id) == [], "a first answer writes no audit row"
    after = await readiness_service.evaluate_readiness(bid["tender"])
    assert after.counts["requirements_not_checked"] == 0
    assert [b for b in after.blockers if b["category"] == UNRESOLVED] == []


@pytest.mark.parametrize("approved", [False, True], ids=["2-not-approved", "4-approved"])
async def test_2_and_4_the_same_answer_changes_nothing(monkeypatch, approved):
    bid = await _bid()
    requirement_id = await _requirement(bid)
    first = await _answered(requirement_id, NOT_MET)
    if approved:
        await approve_compliance_entry(first.id, bid["user"], shown_status=NOT_MET)
    version = await _version(bid["tender"])
    audit = await _audit_actions(first.id)
    _model_answers(monkeypatch, NOT_MET)

    operation = await _check(bid, requirement_id)

    assert operation.status == "succeeded"
    entry = await _entry(requirement_id)
    assert (entry.status, entry.decided_by, entry.human_approved) == (NOT_MET, "analysis", approved)
    assert await _audit_actions(first.id) == audit
    assert await _version(bid["tender"]) == version


async def test_3_a_different_answer_replaces_an_unapproved_one(monkeypatch):
    bid = await _bid()
    requirement_id = await _requirement(bid)
    first = await _answered(requirement_id, NOT_MET)
    version = await _version(bid["tender"])
    _model_answers(monkeypatch, NO_EVIDENCE)

    operation = await _check(bid, requirement_id)

    assert operation.status == "succeeded"
    entry = await _entry(requirement_id)
    assert (entry.status, entry.automated_status) == (NO_EVIDENCE, NO_EVIDENCE)
    assert entry.reasoning_summary == "The check."
    assert entry.human_approved is False
    assert await _audit_actions(first.id) == []
    assert await _version(bid["tender"]) == version + 1


async def test_5_a_different_answer_clears_an_approval_of_the_analysis(monkeypatch):
    bid = await _bid()
    requirement_id = await _requirement(bid)
    first = await _answered(requirement_id, NOT_MET)
    await approve_compliance_entry(first.id, bid["user"], shown_status=NOT_MET)
    _model_answers(monkeypatch, NO_EVIDENCE)

    operation = await _check(bid, requirement_id)

    assert operation.status == "succeeded"
    entry = await _entry(requirement_id)
    assert (entry.status, entry.decided_by, entry.human_approved) == (
        NO_EVIDENCE,
        "analysis",
        False,
    )
    assert (CLEARED_ON_REEVALUATION, "compliance_reevaluation") in await _audit_actions(first.id)
    # No blocker of its own: the entry is the analysis's and awaits approval.
    assert await _blockers(bid["tender"], REOPENED) == []


async def test_6_the_analysis_repeating_itself_leaves_an_override_alone(monkeypatch):
    bid = await _bid()
    requirement_id = await _requirement(bid)
    first = await _answered(requirement_id, NOT_MET)
    await override_compliance_entry(
        first.id, bid["user"], status=NO_EVIDENCE, reasoning_summary="The reviewer's reason."
    )
    version = await _version(bid["tender"])
    audit = await _audit_actions(first.id)
    _model_answers(monkeypatch, NOT_MET)

    operation = await _check(bid, requirement_id)

    assert operation.status == "succeeded"
    entry = await _entry(requirement_id)
    assert (entry.status, entry.decided_by, entry.human_approved) == (NO_EVIDENCE, "reviewer", True)
    assert entry.reasoning_summary == "The reviewer's reason."
    assert entry.automated_status == NOT_MET
    assert await _audit_actions(first.id) == audit
    assert await _version(bid["tender"]) == version
    assert await _blockers(bid["tender"], REOPENED) == []


async def test_7_and_8_a_new_answer_reopens_an_override_once(monkeypatch):
    bid = await _bid()
    requirement_id = await _requirement(bid)
    first = await _answered(requirement_id, NOT_MET)
    await override_compliance_entry(
        first.id, bid["user"], status=NO_EVIDENCE, reasoning_summary="The reviewer's reason."
    )
    _model_answers(monkeypatch, CLARIFY)

    # Row 7: the analysis now says something other than it said before.
    operation = await _check(bid, requirement_id)

    assert operation.status == "succeeded"
    entry = await _entry(requirement_id)
    assert (entry.status, entry.decided_by, entry.human_approved) == (
        NO_EVIDENCE,
        "reviewer",
        False,
    )
    assert entry.reasoning_summary == "The reviewer's reason."
    assert entry.automated_status == CLARIFY
    cleared = [a for a in await _audit_actions(first.id) if a[0] == CLEARED_ON_REEVALUATION]
    assert cleared == [(CLEARED_ON_REEVALUATION, "compliance_reevaluation")]
    (blocker,) = await _blockers(bid["tender"], REOPENED)
    assert blocker["facts"]["automated_status"] == CLARIFY

    # Row 8: already reopened; the analysis's columns take the next answer,
    # the reviewer's stay, and no second row is written.
    _model_answers(monkeypatch, NOT_MET)
    operation = await _check(bid, requirement_id)

    assert operation.status == "succeeded"
    entry = await _entry(requirement_id)
    assert (entry.status, entry.human_approved) == (NO_EVIDENCE, False)
    assert entry.automated_status == NOT_MET
    cleared = [a for a in await _audit_actions(first.id) if a[0] == CLEARED_ON_REEVALUATION]
    assert len(cleared) == 1
    (blocker,) = await _blockers(bid["tender"], REOPENED)
    assert blocker["facts"]["automated_status"] == NOT_MET


async def test_9_a_check_of_new_wording_keeps_the_mark_and_says_it_was_analysed(monkeypatch):
    """The R-09 flow with a changed answer: edit, then check. Only a person
    clears the mark; the check records that the new wording was analysed."""
    bid = await _bid()
    requirement_id = await _requirement(bid)
    first = await _answered(requirement_id, NOT_MET)
    await approve_compliance_entry(first.id, bid["user"], shown_status=NOT_MET)
    await _edit(bid, requirement_id, CHANGED)
    marked = await _entry(requirement_id)
    assert marked.requirement_changed_at is not None
    assert await _flag(marked) is False
    (blocker,) = await _blockers(bid["tender"], PREDATES)
    assert blocker["facts"]["analysed_for_new_wording"] is False
    calls = _model_answers(monkeypatch, NO_EVIDENCE)

    operation = await _check(bid, requirement_id)

    assert (operation.status, operation.error_code) == ("succeeded", None)
    assert [c["text"] for c in calls] == [CHANGED]
    entry = await _entry(requirement_id)
    assert entry.status == NO_EVIDENCE
    assert entry.requirement_changed_at == marked.requirement_changed_at, "the mark stays"
    assert entry.human_approved is False
    assert entry.analysed_text_hash == wording_hash(CHANGED)
    assert await _flag(entry) is True
    (blocker,) = await _blockers(bid["tender"], PREDATES)
    assert blocker["facts"]["analysed_for_new_wording"] is True

    # A person's approval is what clears it.
    await approve_compliance_entry(entry.id, bid["user"], shown_status=NO_EVIDENCE)
    assert await _blockers(bid["tender"], PREDATES) == []


@pytest.mark.parametrize("decided_by", ["analysis", "reviewer"])
async def test_9_the_same_answer_for_new_wording_still_records_the_new_wording(
    monkeypatch, decided_by
):
    """The main R-09 flow: the wording is edited, the check runs, and the
    analysis gives the status it gave before (rows 2, 4 and 6 on a marked
    entry). Nothing else about the entry changes, and the write must still
    record the new wording's hash: otherwise the entry keeps reading "not
    analysed for the new wording", the blocker keeps telling the person to
    analyse again, and the operation ends REQUIREMENT_TEXT_CHANGED although
    it did exactly what was asked."""
    bid = await _bid()
    requirement_id = await _requirement(bid)
    first = await _answered(requirement_id, NOT_MET)
    assert first.analysed_text_hash == wording_hash(TEXT)
    if decided_by == "reviewer":
        await override_compliance_entry(
            first.id, bid["user"], status=NO_EVIDENCE, reasoning_summary="The reviewer's reason."
        )
    else:
        await approve_compliance_entry(first.id, bid["user"], shown_status=NOT_MET)
    await _edit(bid, requirement_id, CHANGED)
    marked = await _entry(requirement_id)
    assert marked.analysed_text_hash == wording_hash(TEXT)
    assert await _flag(marked) is False
    (before,) = await _blockers(bid["tender"], PREDATES)
    assert before["facts"]["analysed_for_new_wording"] is False
    version = await _version(bid["tender"])
    audit = await _audit_actions(first.id)
    # The analysis's own answer as before: its status does not move.
    _model_answers(monkeypatch, NOT_MET)

    operation = await _check(bid, requirement_id)

    assert (operation.status, operation.error_code) == ("succeeded", None)
    entry = await _entry(requirement_id)
    assert entry.automated_status == NOT_MET
    assert entry.status == marked.status
    assert entry.requirement_changed_at == marked.requirement_changed_at
    assert entry.analysed_text_hash == wording_hash(CHANGED)
    assert await _flag(entry) is True
    (after,) = await _blockers(bid["tender"], PREDATES)
    assert after["facts"]["analysed_for_new_wording"] is True
    assert after["target_id"] == before["target_id"]
    # Which wording an answer is for is no material change: nothing new to
    # audit, and the bid's state version stays (no graph node carries it,
    # and readiness is computed afresh on every generate).
    assert await _audit_actions(first.id) == audit
    assert await _version(bid["tender"]) == version


async def test_10_wording_changed_while_the_check_ran_marks_the_answer_and_fails_the_request(
    monkeypatch,
):
    bid = await _bid()
    requirement_id = await _requirement(bid)
    first = await _answered(requirement_id, NOT_MET)
    await approve_compliance_entry(first.id, bid["user"], shown_status=NOT_MET)
    calls = _model_answers(
        monkeypatch, NOT_MET, during=lambda: _edit_and_approve(bid, requirement_id, first.id)
    )

    operation = await _check(bid, requirement_id)

    # The model answered the old words.
    assert [c["text"] for c in calls] == [TEXT]
    assert (operation.status, operation.error_code) == ("failed", "REQUIREMENT_TEXT_CHANGED")
    assert operation.error_message == "The wording changed while this ran. Analyse it again."
    # The answer is kept, marked by the write itself, and its approval (given
    # for the new words, before this answer landed) is cleared.
    entry = await _entry(requirement_id)
    assert entry.requirement_changed_at is not None
    assert entry.human_approved is False
    assert (CLEARED_ON_EDIT, "compliance_evaluation") in await _audit_actions(first.id)
    # The hash is of the wording that was evaluated, not of the wording the
    # requirement has now.
    assert entry.analysed_text_hash == wording_hash(TEXT)
    assert entry.analysed_text_hash != wording_hash(CHANGED)
    assert await _flag(entry) is False
    (blocker,) = await _blockers(bid["tender"], PREDATES)
    assert blocker["facts"]["analysed_for_new_wording"] is False


async def _edit_and_approve(bid: dict, requirement_id: uuid.UUID, entry_id: uuid.UUID) -> None:
    """An edit, then a person's approval for the new words: the entry is
    unmarked again when the check's answer for the old words arrives."""
    await _edit(bid, requirement_id, CHANGED)
    await approve_compliance_entry(entry_id, bid["user"], shown_status=NOT_MET)


# --- D6 beyond the table -----------------------------------------------------


async def test_a_second_edit_while_a_marked_entry_is_checked_fails_the_request(monkeypatch):
    """The case PR 43's rule cannot show: the entry was marked before and is
    marked after, so only the hash says the answer is for words the
    requirement no longer has."""
    bid = await _bid()
    requirement_id = await _requirement(bid)
    await _answered(requirement_id, NOT_MET)
    await _edit(bid, requirement_id, CHANGED)
    calls = _model_answers(
        monkeypatch, NO_EVIDENCE, during=lambda: _edit(bid, requirement_id, CHANGED_AGAIN)
    )

    operation = await _check(bid, requirement_id)

    assert [c["text"] for c in calls] == [CHANGED]
    assert (operation.status, operation.error_code) == ("failed", "REQUIREMENT_TEXT_CHANGED")
    entry = await _entry(requirement_id)
    assert entry.requirement_changed_at is not None
    assert entry.analysed_text_hash == wording_hash(CHANGED)
    assert await _flag(entry) is False

    # Asked again with the wording at rest, it is met.
    _model_answers(monkeypatch, NO_EVIDENCE)
    operation = await _check(bid, requirement_id)
    assert operation.status == "succeeded"
    assert await _flag(await _entry(requirement_id)) is True


async def test_an_edit_that_only_changes_spacing_or_a_final_full_stop_fails_nothing(monkeypatch):
    """The hash is of the form the "did the wording change" rule compares,
    so the two can never disagree."""
    bid = await _bid()
    requirement_id = await _requirement(bid)
    respaced = "  " + TEXT.removesuffix(".").replace(" ", "  ").upper()
    _model_answers(monkeypatch, NOT_MET, during=lambda: _edit(bid, requirement_id, respaced))

    operation = await _check(bid, requirement_id)

    assert operation.status == "succeeded"
    entry = await _entry(requirement_id)
    assert entry.requirement_changed_at is None
    assert entry.analysed_text_hash == wording_hash(respaced) == wording_hash(TEXT)


async def test_a_write_given_no_wording_leaves_no_older_hash_beside_its_answer():
    """A caller that wrote the decision itself passes no text. The hash is
    then null, never the one an earlier answer left: an older hash beside a
    newer answer would say the new answer was for the old wording's text."""
    bid = await _bid()
    requirement_id = await _requirement(bid)
    first = await _answered(requirement_id, NOT_MET)
    assert first.analysed_text_hash == wording_hash(TEXT)

    await _answered(requirement_id, NO_EVIDENCE, wording=None)

    entry = await _entry(requirement_id)
    assert entry.status == NO_EVIDENCE
    assert entry.analysed_text_hash is None
    # Unmarked, it still reads as current; marked, with no hash, it does not.
    assert await _flag(entry) is True
    await _edit(bid, requirement_id, CHANGED)
    assert await _flag(await _entry(requirement_id)) is False


async def test_an_answer_from_before_the_hash_existed_reads_as_not_analysed_once_marked():
    bid = await _bid()
    requirement_id = await _requirement(bid)
    first = await _answered(requirement_id, NOT_MET)
    async with get_session() as session:
        await session.execute(
            text("UPDATE compliance_entries SET analysed_text_hash = NULL WHERE id = :id"),
            {"id": first.id},
        )
        await session.commit()
    await _edit(bid, requirement_id, CHANGED)

    assert await _flag(await _entry(requirement_id)) is False
    (blocker,) = await _blockers(bid["tender"], PREDATES)
    assert blocker["facts"]["analysed_for_new_wording"] is False


# --- the handler's own endings ----------------------------------------------


async def test_a_requirement_merged_away_while_its_check_ran_ends_requirement_gone(monkeypatch):
    bid = await _bid()
    kept = await _requirement(bid, "ELIG-001")
    merged_away = await _requirement(bid, "ELIG-002", CHANGED)

    async def _merge() -> None:
        await requirement_service.merge_requirements(
            [kept, merged_away], TEXT, "eligibility", True, bid["org"], uuid.uuid4()
        )

    _model_answers(monkeypatch, NOT_MET, during=_merge)

    operation = await _check(bid, merged_away)

    assert (operation.status, operation.error_code) == ("failed", "REQUIREMENT_GONE")
    assert operation.error_message == (
        "This requirement no longer exists. It was merged into another requirement."
    )
    assert await _entry(merged_away) is None
    assert await _entry(kept) is None, "nothing was written for the survivor either"


async def test_a_requirement_gone_before_the_job_starts_ends_requirement_gone(monkeypatch):
    bid = await _bid()
    kept = await _requirement(bid, "ELIG-001")
    merged_away = await _requirement(bid, "ELIG-002", CHANGED)
    calls = _model_answers(monkeypatch, NOT_MET)
    requested = await manual_analysis_service.request_compliance_check(
        merged_away, bid["org"], bid["user"]
    )
    await requirement_service.merge_requirements(
        [kept, merged_away], TEXT, "eligibility", True, bid["org"], uuid.uuid4()
    )

    await run_operation(str(requested.operation.id))

    operation = await operation_service.get_operation(requested.operation.id)
    assert (operation.status, operation.error_code) == ("failed", "REQUIREMENT_GONE")
    assert calls == [], "no model call for a requirement that is gone"


async def test_a_requirement_set_aside_while_its_check_ran_still_gets_its_answer(monkeypatch):
    """Nothing reads a set-aside requirement's answer, and a restore brings
    it back with that entry, so the check did what was asked."""
    bid = await _bid()
    requirement_id = await _requirement(bid)

    async def _set_aside() -> None:
        await requirement_service.patch_requirement(
            requirement_id, bid["org"], uuid.uuid4(), action="reject"
        )

    _model_answers(monkeypatch, NOT_MET, during=_set_aside)

    operation = await _check(bid, requirement_id)

    assert (operation.status, operation.error_code) == ("succeeded", None)
    entry = await _entry(requirement_id)
    assert entry is not None and entry.status == NOT_MET


async def test_an_unexpected_error_in_the_check_is_an_internal_error_with_a_traceback(
    monkeypatch, caplog
):
    bid = await _bid()
    requirement_id = await _requirement(bid)

    async def _broken() -> None:
        raise RuntimeError("the secret detail")

    _model_answers(monkeypatch, NOT_MET, during=_broken)

    with caplog.at_level("WARNING", logger="tenderos_worker.jobs.operations"):
        operation = await _check(bid, requirement_id)

    assert (operation.status, operation.error_code) == ("failed", "INTERNAL_ERROR")
    assert "secret" not in (operation.error_message or "")
    (record,) = [r for r in caplog.records if "failed: INTERNAL_ERROR" in r.getMessage()]
    assert record.exc_info is not None


async def test_a_named_ending_is_logged_in_one_line_without_a_traceback(monkeypatch, caplog):
    bid = await _bid()
    requirement_id = await _requirement(bid)
    _model_answers(monkeypatch, NOT_MET, during=lambda: _edit(bid, requirement_id, CHANGED))

    with caplog.at_level("WARNING", logger="tenderos_worker.jobs.operations"):
        operation = await _check(bid, requirement_id)

    assert operation.error_code == "REQUIREMENT_TEXT_CHANGED"
    (record,) = [r for r in caplog.records if "REQUIREMENT_TEXT_CHANGED" in r.getMessage()]
    assert record.levelname == "WARNING"
    assert record.exc_info is None


# --- the call's owner --------------------------------------------------------


async def test_the_checks_model_call_is_recorded_under_its_operation(monkeypatch):
    """The real call (FakeLLMClient): one trace row, owned by the operation
    and by nothing else, so cost per check is reportable."""
    bid = await _bid()
    requirement_id = await _requirement(bid)
    client = FakeLLMClient()
    client.script(
        "compliance_proposal",
        ComplianceProposal,
        [
            ComplianceProposal(
                status=NOT_MET, evidence_refs=[], confidence=0.5, reasoning_summary="The check."
            )
        ],
    )

    async def _no_knowledge(*_args, **_kwargs):
        return []

    monkeypatch.setattr(compliance_service, "search_company_knowledge", _no_knowledge)
    monkeypatch.setattr(operation_jobs, "_build_llm_client", lambda _org: client)

    operation = await _check(bid, requirement_id)

    assert operation.status == "succeeded"
    assert len(client.calls) == 1
    async with get_session() as session:
        traces = list(
            (await session.execute(select(AgentTrace).where(AgentTrace.tender_id == bid["tender"])))
            .scalars()
            .all()
        )
    (trace,) = traces
    assert trace.agent_name == "compliance_proposal"
    assert trace.operation_id == operation.id
    assert trace.workflow_run_id is None
    assert trace.reanalysis_claim_id is None
    assert trace.status == "completed"


# --- the request's history row ------------------------------------------------


async def test_the_request_writes_one_history_row_with_the_operation(monkeypatch):
    bid = await _bid()
    requirement_id = await _requirement(bid)

    first = await manual_analysis_service.request_compliance_check(
        requirement_id, bid["org"], bid["user"]
    )
    again = await manual_analysis_service.request_compliance_check(
        requirement_id, bid["org"], bid["user"]
    )

    assert (first.created, again.created) == (True, False)
    assert again.operation.id == first.operation.id
    async with get_session() as session:
        rows = list(
            (
                await session.execute(
                    select(AuditEvent).where(
                        AuditEvent.tender_id == bid["tender"],
                        AuditEvent.action == "compliance_check_request",
                    )
                )
            )
            .scalars()
            .all()
        )
    (row,) = rows
    assert (row.actor_type, row.actor_id) == ("user", str(bid["user"]))
    assert (row.target_type, row.target_id) == ("requirement", requirement_id)
    assert row.event_metadata == {"operation_id": str(first.operation.id)}
