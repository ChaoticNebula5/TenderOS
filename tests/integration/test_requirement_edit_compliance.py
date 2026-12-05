"""Plan item 127 (user decisions 2026-11-29): an edit, merge or split that
changes what a requirement says reopens the compliance decision made for the
old words.

- Q1 a: the approval is cleared, the entry is marked
  (requirement_changed_at), and readiness blocks on it
  (compliance_decision_predates_edit) until a person approves or overrides
  it. No model call.
- Q2 a: every entry of a changed requirement, approved or not.
- Q3 as changed after the review: NFKC, casefold, curly quotes straight,
  whitespace collapsed, one full stop at the very end removed; every other
  character counts, punctuation included (the rule's own cases are in
  tests/unit/test_requirement_text_change.py).
- Q4 a: the verdict reset follows the same rule.
- Q5 a: a category or mandatory change alone reopens nothing.
- Q7 a: only approve or override clears the mark, never a re-evaluation.
- Q9 a: a merge judges the kept entry against the words of the original it
  was decided for.
- User review 2026-11-29: an evaluation's write compares the words it was
  given with the requirement's words then, and marks its entry, new or
  existing, when they differ (an edit that committed while it ran).

Real Postgres. Decisions are written with persist_compliance_decision, as
the compliance tests do; non_compliant is used so blocker 2 does not read
the entry. On these mandatory requirements it also adds plan item 131's
mandatory_requirement_not_met, which no test here reads. Readiness is
evaluated on an unprojected graph and only this item's two categories are
read.
"""

import asyncio
import uuid
from datetime import UTC, date, datetime

import pytest
from _lock_waits import first_then_second, pause_once
from requirement_text import wording
from sqlalchemy import select, text
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.core.ist import end_of_day_ist
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.compliance import ComplianceEntry
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.requirement import Requirement
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.repositories.compliance import ComplianceRepository
from tenderos_backend.db.repositories.requirements import RequirementRepository
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    compliance_service,
    proposal_service,
    readiness_service,
    requirement_service,
)
from tenderos_backend.domain.services.compliance_service import (
    SufficiencyResult,
    approve_compliance_entry,
    override_compliance_entry,
    persist_compliance_decision,
)

pytestmark = pytest.mark.asyncio

TEXT = "The bidder shall have a turnover of at least 50% of the bid value."
CHANGED = "The bidder shall have a turnover of at least 40% of the bid value."
OTHER = "The bidder shall be registered for VAT."
CLEARED = requirement_service.COMPLIANCE_APPROVAL_CLEARED_ON_REQUIREMENT_EDIT
PREDATES = readiness_service.COMPLIANCE_DECISION_PREDATES_EDIT
REOPENED = readiness_service.REOPENED_COMPLIANCE_DECISION


async def _bid() -> dict:
    """An organization, a tender and one chunk every requirement here cites."""
    async with get_session() as session:
        org = Organization(name=f"Text edit {uuid.uuid4().hex[:8]} Org")
        session.add(org)
        await session.flush()
        tender = Tender(
            organization_id=org.id,
            name="Text edit",
            submission_due_at=end_of_day_ist(date(2026, 12, 1)),
        )
        session.add(tender)
        await session.commit()
        org_id, tender_id = org.id, tender.id
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="rfp",
            filename="rfp.docx",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/octet-stream",
            file_size_bytes=10,
            tender_id=tender_id,
        )
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text=TEXT,
            normalized_text=TEXT.lower(),
            content_hash=uuid.uuid4().hex,
        )
        await uow.commit()
    return {"org": org_id, "tender": tender_id, "chunk": chunk.id}


async def _requirement(
    bid: dict, code: str, wording: str = TEXT, *, verified: bool = False
) -> uuid.UUID:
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
        if verified:
            await uow.requirements.update_fields(
                requirement.id, verified=True, verification_checked_at=datetime.now(UTC)
            )
        await uow.commit()
        return requirement.id


async def _evaluate(
    requirement_id: uuid.UUID, status: str = "non_compliant", *, evaluated_text: str | None = None
) -> ComplianceEntry:
    proposal = ComplianceProposal(
        status=status, evidence_refs=[], confidence=0.5, reasoning_summary="The analysis."
    )
    sufficiency = SufficiencyResult(status=status, downgraded=False, reason="test")
    return await persist_compliance_decision(
        requirement_id, proposal, sufficiency, [], evaluated_text=evaluated_text
    )


async def _decided(
    bid: dict,
    code: str,
    wording: str = TEXT,
    *,
    approved: bool = True,
    reviewer: bool = False,
    verified: bool = False,
) -> tuple[uuid.UUID, uuid.UUID]:
    """A requirement and its entry: the analysis's non_compliant answer,
    approved as it is, or overridden by a reviewer (an override approves),
    or left unapproved."""
    requirement_id = await _requirement(bid, code, wording, verified=verified)
    entry = await _evaluate(requirement_id)
    if reviewer:
        await override_compliance_entry(
            entry.id, uuid.uuid4(), status="non_compliant", reasoning_summary="Reviewer."
        )
    elif approved:
        await approve_compliance_entry(entry.id, uuid.uuid4(), shown_status="non_compliant")
    return requirement_id, entry.id


async def _edit(bid: dict, requirement_id: uuid.UUID, **fields):
    return await requirement_service.patch_requirement(
        requirement_id, bid["org"], uuid.uuid4(), **fields
    )


async def _entry(entry_id: uuid.UUID) -> ComplianceEntry:
    async with get_session() as session:
        return (
            await session.execute(select(ComplianceEntry).where(ComplianceEntry.id == entry_id))
        ).scalar_one()


async def _requirement_row(requirement_id: uuid.UUID) -> Requirement:
    async with get_session() as session:
        return (
            await session.execute(select(Requirement).where(Requirement.id == requirement_id))
        ).scalar_one()


async def _cleared_events(entry_id: uuid.UUID) -> list[AuditEvent]:
    async with get_session() as session:
        rows = await session.execute(
            select(AuditEvent)
            .where(AuditEvent.target_id == entry_id, AuditEvent.action == CLEARED)
            .order_by(AuditEvent.created_at)
        )
        return list(rows.scalars().all())


async def _version(tender_id: uuid.UUID) -> int:
    async with get_session() as session:
        return (
            await session.execute(
                text("SELECT state_version FROM tenders WHERE id = :id"), {"id": tender_id}
            )
        ).scalar_one()


async def _readiness(tender_id: uuid.UUID) -> tuple[list[dict], list[dict], dict]:
    """This item's blockers, item 121's, and the report's counts."""
    result = await readiness_service.evaluate_readiness(tender_id)
    mine = [b for b in result.blockers if b["category"] == PREDATES]
    reopened = [b for b in result.blockers if b["category"] == REOPENED]
    return mine, reopened, result.counts


def _marked(row: ComplianceEntry) -> bool:
    return row.requirement_changed_at is not None


# --- an edit ---------------------------------------------------------------


async def test_an_edit_of_an_approved_analysis_decisions_words_reopens_it_until_approved_again():
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001")
    version = await _version(bid["tender"])

    await _edit(bid, requirement_id, requirement_text=CHANGED)

    row = await _entry(entry_id)
    assert (row.status, row.decided_by, row.human_approved) == ("non_compliant", "analysis", False)
    assert _marked(row)
    # The requirement was never verified, so only the cleared approval moves
    # the graph's Compliance node.
    assert await _version(bid["tender"]) == version + 1
    (event,) = await _cleared_events(entry_id)
    assert (event.actor_type, event.actor_id) == ("system", "requirement_edit")
    assert event.before == {
        "status": "non_compliant",
        "decided_by": "analysis",
        "human_approved": True,
    }
    assert event.after == {
        "status": "non_compliant",
        "decided_by": "analysis",
        "human_approved": False,
    }
    mine, reopened, counts = await _readiness(bid["tender"])
    assert [b["target_id"] for b in mine] == [str(entry_id)]
    # PR 55: the code is a label; the facts are the answer's status and when
    # the wording changed. PR 56 (D6): and whether TenderOS has analysed the
    # new wording. It has not: the answer here was written by hand with no
    # wording, and nothing has checked the requirement since the edit.
    assert mine[0]["labels"] == {"requirement_code": "ELIG-001"}
    assert mine[0]["facts"] == {
        "analysed_for_new_wording": False,
        "requirement_changed_at": row.requirement_changed_at.isoformat(),
        "status": "non_compliant",
    }
    assert reopened == []
    assert counts["compliance_decisions_predating_edit"] == 1

    await approve_compliance_entry(entry_id, uuid.uuid4(), shown_status="non_compliant")

    row = await _entry(entry_id)
    assert row.human_approved is True
    assert not _marked(row)
    mine, _, counts = await _readiness(bid["tender"])
    assert mine == []
    assert counts["compliance_decisions_predating_edit"] == 0


async def test_an_edit_of_a_reviewers_decision_gives_one_blocker_and_an_override_clears_it():
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001", reviewer=True)

    await _edit(bid, requirement_id, requirement_text=CHANGED)

    row = await _entry(entry_id)
    assert (row.decided_by, row.human_approved) == ("reviewer", False)
    assert _marked(row)
    mine, reopened, counts = await _readiness(bid["tender"])
    assert len(mine) == 1
    assert reopened == [], "one blocker, this reason's, not item 121's as well"
    assert counts["compliance_decisions_reopened"] == 0

    await override_compliance_entry(entry_id, uuid.uuid4(), status="non_compliant")

    row = await _entry(entry_id)
    assert row.human_approved is True
    assert not _marked(row)
    mine, reopened, _ = await _readiness(bid["tender"])
    assert (mine, reopened) == ([], [])


async def test_an_unapproved_analysis_decision_is_marked_and_blocks():
    """Q2 a: unapproved, it blocked nothing before (item 121's finding). No
    bump: nothing the graph carries changed."""
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001", approved=False)
    version = await _version(bid["tender"])

    await _edit(bid, requirement_id, requirement_text=CHANGED)

    row = await _entry(entry_id)
    assert row.human_approved is False
    assert _marked(row)
    (event,) = await _cleared_events(entry_id)
    assert event.before["human_approved"] is False
    assert await _version(bid["tender"]) == version
    mine, _, _ = await _readiness(bid["tender"])
    assert len(mine) == 1


SYMBOLS = "Turnover ≥ 50% of the bid value, with delivery in < 30 days."


@pytest.mark.parametrize(
    "after",
    [
        pytest.param(
            "Turnover ≤ 50% of the bid value, with delivery in < 30 days.",
            id="greater-or-equal-to-less-or-equal",
        ),
        pytest.param(
            "Turnover ≥ 50% of the bid value, with delivery in > 30 days.",
            id="less-than-to-greater-than",
        ),
        pytest.param(
            "Turnover ≥ 50 of the bid value, with delivery in < 30 days.",
            id="percent-removed",
        ),
        pytest.param(SYMBOLS.replace(",", ""), id="a-comma-removed"),
        pytest.param(SYMBOLS.replace("bid value", '"bid value"'), id="quotes-added"),
        pytest.param(SYMBOLS.replace("Turnover", "Turnover:"), id="a-colon-added"),
        pytest.param(SYMBOLS.removesuffix(".") + "?", id="a-full-stop-to-a-question-mark"),
    ],
)
async def test_a_changed_symbol_or_mark_reopens_the_decision_and_resets_the_verdict(after):
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001", SYMBOLS, verified=True)

    await _edit(bid, requirement_id, requirement_text=after)

    row = await _entry(entry_id)
    assert (row.human_approved, _marked(row)) == (False, True)
    assert (await _requirement_row(requirement_id)).verified is False


@pytest.mark.parametrize(
    "after",
    [
        pytest.param(SYMBOLS.removesuffix("."), id="the-final-full-stop-removed"),
        pytest.param(SYMBOLS.upper(), id="capitals"),
        pytest.param(SYMBOLS.replace(" ", "  ").replace(", ", ",\n"), id="extra-spaces"),
    ],
)
async def test_a_final_full_stop_capitals_or_spacing_alone_leave_the_decision_and_the_verdict(
    after,
):
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001", SYMBOLS, verified=True)

    updated = await _edit(bid, requirement_id, requirement_text=after)

    assert updated.requirement_text == after, "the text is still written as given"
    row = await _entry(entry_id)
    assert (row.human_approved, _marked(row)) == (True, False)
    assert await _cleared_events(entry_id) == []
    assert (await _requirement_row(requirement_id)).verified is True


@pytest.mark.parametrize(
    "fields",
    [
        pytest.param({"category": "technical"}, id="category-only"),
        pytest.param({"mandatory": False}, id="mandatory-only"),
        pytest.param({"requirement_text": TEXT}, id="the-same-text-again"),
        pytest.param({"action": "confirm"}, id="a-confirm"),
    ],
)
async def test_an_edit_that_keeps_the_words_leaves_the_entry(fields):
    """Q5 a: neither flag changes the words the decision answers."""
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001")

    await _edit(bid, requirement_id, **fields)

    row = await _entry(entry_id)
    assert (row.human_approved, _marked(row)) == (True, False)
    assert await _cleared_events(entry_id) == []


async def test_a_requirement_with_no_entry_is_edited_as_before():
    bid = await _bid()
    requirement_id = await _requirement(bid, "ELIG-001")

    updated = await _edit(bid, requirement_id, requirement_text=CHANGED)

    assert updated.requirement_text == CHANGED
    mine, _, _ = await _readiness(bid["tender"])
    assert mine == []


async def test_a_reevaluation_after_the_edit_leaves_the_mark_and_the_blocker():
    """Q7 a: the analysis answering again, the same or differently, is not a
    person's judgement of the new words (and may have been made for the old
    ones)."""
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001")
    await _edit(bid, requirement_id, requirement_text=CHANGED)

    await _evaluate(requirement_id, "non_compliant")
    assert _marked(await _entry(entry_id))
    await _evaluate(requirement_id, "clarification_required")

    row = await _entry(entry_id)
    assert row.status == "clarification_required"
    assert _marked(row)
    mine, _, _ = await _readiness(bid["tender"])
    assert len(mine) == 1


async def test_a_reopened_entry_is_no_longer_offered_to_drafting():
    bid = await _bid()
    requirement_id, _entry_id = await _decided(bid, "ELIG-001")

    async def _facts() -> list[uuid.UUID]:
        async with UnitOfWork() as uow:
            facts = await proposal_service._facts_from_compliance(
                uow, bid["tender"], frozenset({"eligibility"})
            )
        return [f.requirement_id for f in facts if f.kind == "requirement"]

    assert await _facts() == [requirement_id]
    await _edit(bid, requirement_id, requirement_text=CHANGED)
    assert await _facts() == []


# --- merge and split --------------------------------------------------------


async def _merge(bid: dict, ids: list[uuid.UUID], merged_text: str):
    return await requirement_service.merge_requirements(
        ids, merged_text, "eligibility", True, bid["org"], uuid.uuid4()
    )


async def test_a_merge_reopens_an_entry_kept_from_the_second_original_though_the_survivors_text_stays():
    """Q9 a: the kept entry was decided for the second original's words;
    the merged text is the survivor's, which that decision never judged."""
    bid = await _bid()
    survivor = await _requirement(bid, "ELIG-001", OTHER)
    second, entry_id = await _decided(bid, "ELIG-002", TEXT)

    await _merge(bid, [survivor, second], OTHER)

    row = await _entry(entry_id)
    assert row.requirement_id == survivor
    assert (row.human_approved, _marked(row)) == (False, True)
    (event,) = await _cleared_events(entry_id)
    assert event.actor_id == "requirement_merge"


async def test_a_merge_keeping_the_survivors_own_entry_with_its_text_unchanged_leaves_it():
    bid = await _bid()
    survivor, entry_id = await _decided(bid, "ELIG-001", TEXT)
    second = await _requirement(bid, "ELIG-002", OTHER)

    await _merge(bid, [survivor, second], TEXT)

    row = await _entry(entry_id)
    assert (row.human_approved, _marked(row)) == (True, False)
    assert await _cleared_events(entry_id) == []


async def test_a_merge_changing_the_survivors_words_reopens_its_own_entry():
    bid = await _bid()
    survivor, entry_id = await _decided(bid, "ELIG-001", TEXT)
    second = await _requirement(bid, "ELIG-002", OTHER)

    await _merge(bid, [survivor, second], f"{TEXT} {OTHER}")

    row = await _entry(entry_id)
    assert (row.human_approved, _marked(row)) == (False, True)


async def _split(bid: dict, requirement_id: uuid.UUID, first: str):
    return await requirement_service.split_requirement(
        requirement_id,
        [{"requirement_text": first}, {"requirement_text": OTHER}],
        bid["org"],
        uuid.uuid4(),
        expected_text=await wording(requirement_id),
    )


async def test_a_split_whose_first_part_changes_the_words_reopens_its_entry():
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001")

    await _split(bid, requirement_id, CHANGED)

    row = await _entry(entry_id)
    assert (row.human_approved, _marked(row)) == (False, True)
    (event,) = await _cleared_events(entry_id)
    assert event.actor_id == "requirement_split"


async def test_a_split_whose_first_part_keeps_the_words_leaves_its_entry():
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001")

    await _split(bid, requirement_id, TEXT)

    row = await _entry(entry_id)
    assert (row.human_approved, _marked(row)) == (True, False)


# --- order under concurrent writers -----------------------------------------


async def test_an_approval_committing_before_the_edit_is_cleared_by_it(monkeypatch):
    """The approve holds the entry's lock; the edit waits for it, then reads
    the approval and clears it."""
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001", approved=False)
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "get_compliance_entry_for_update", after=True
    )

    approval, edit, _ = await first_then_second(
        asyncio.create_task(
            approve_compliance_entry(entry_id, uuid.uuid4(), shown_status="non_compliant")
        ),
        reached,
        release,
        lambda: _edit(bid, requirement_id, requirement_text=CHANGED),
        "the edit did not wait for the approval",
    )

    assert not isinstance(approval, BaseException), approval
    assert not isinstance(edit, BaseException), edit
    row = await _entry(entry_id)
    assert (row.human_approved, _marked(row)) == (False, True)
    (event,) = await _cleared_events(entry_id)
    assert event.before["human_approved"] is True


async def test_an_approval_committing_after_the_edit_is_of_the_new_words_and_clears_the_mark(
    monkeypatch,
):
    """The edit holds the entry's lock (taken first, before the
    requirement); the approve waits for it, then approves the decision for
    the new words."""
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001", approved=False)
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "lock_compliance_entries_by_requirements", after=True
    )

    edit, approval, _ = await first_then_second(
        asyncio.create_task(_edit(bid, requirement_id, requirement_text=CHANGED)),
        reached,
        release,
        lambda: approve_compliance_entry(entry_id, uuid.uuid4(), shown_status="non_compliant"),
        "the approval did not wait for the edit",
    )

    assert not isinstance(edit, BaseException), edit
    assert not isinstance(approval, BaseException), approval
    row = await _entry(entry_id)
    assert (row.human_approved, _marked(row)) == (True, False)


async def test_an_edit_and_a_merge_of_the_same_requirement_run_one_after_the_other(monkeypatch):
    """Lock order: the edit takes the entry, then the requirement, as a
    merge does. The edit is held with both; the merge waits on the entry,
    then runs once the edit commits. Locking the requirement first, the edit
    would hold it while the merge held the entry, and each would wait on the
    other (Postgres ends one with a deadlock error)."""
    bid = await _bid()
    survivor = await _requirement(bid, "ELIG-001", OTHER)
    second, entry_id = await _decided(bid, "ELIG-002", TEXT)
    reached, release = pause_once(monkeypatch, RequirementRepository, "get_for_update", after=True)

    edit, merge, _ = await first_then_second(
        asyncio.create_task(_edit(bid, second, requirement_text=CHANGED)),
        reached,
        release,
        lambda: _merge(bid, [survivor, second], OTHER),
        "the merge did not wait for the edit",
    )

    assert not isinstance(edit, BaseException), edit
    assert not isinstance(merge, BaseException), merge
    row = await _entry(entry_id)
    assert row.requirement_id == survivor
    assert (row.human_approved, _marked(row)) == (False, True)


# --- an answer written after the edit (user review 2026-11-29) --------------


def _model_meanwhile(monkeypatch, during) -> list[str]:
    """The evaluation's model call replaced: it runs `during`, writes that
    commit after the evaluation read the requirement's text and before it
    writes its answer, then answers non_compliant. Retrieval finds nothing.
    Returns the texts the model was given."""
    given: list[str] = []

    async def _propose(_client, _model, requirement_text, _candidates, _tender_id, **_kwargs):
        given.append(requirement_text)
        await during()
        return ComplianceProposal(
            status="non_compliant",
            evidence_refs=[],
            confidence=0.5,
            reasoning_summary="For the words the model was given.",
        )

    async def _no_knowledge(*_args, **_kwargs):
        return []

    monkeypatch.setattr(compliance_service, "propose_compliance", _propose)
    monkeypatch.setattr(compliance_service, "search_company_knowledge", _no_knowledge)
    return given


async def _evaluate_as_the_node_does(requirement_id: uuid.UUID) -> ComplianceEntry:
    return await compliance_service.evaluate_compliance_for_requirement(
        FakeLLMClient(), "fake-model", requirement_id
    )


async def test_a_first_answer_for_the_old_words_is_marked_when_an_edit_committed_while_it_ran(
    monkeypatch,
):
    """The edit found no entry to mark: the evaluation had not written one.
    Its write compares the words the model was given with the requirement's."""
    bid = await _bid()
    requirement_id = await _requirement(bid, "ELIG-001")
    given = _model_meanwhile(
        monkeypatch, lambda: _edit(bid, requirement_id, requirement_text=CHANGED)
    )

    entry = await _evaluate_as_the_node_does(requirement_id)

    assert given == [TEXT]
    row = await _entry(entry.id)
    assert (row.status, row.decided_by, row.human_approved) == ("non_compliant", "analysis", False)
    assert _marked(row)
    (event,) = await _cleared_events(entry.id)
    assert (event.actor_type, event.actor_id) == ("system", "compliance_evaluation")
    assert event.before["human_approved"] is False
    mine, _, counts = await _readiness(bid["tender"])
    assert [b["target_id"] for b in mine] == [str(entry.id)]
    assert counts["compliance_decisions_predating_edit"] == 1


async def test_an_answer_for_the_old_words_reopens_an_entry_approved_again_after_the_edit(
    monkeypatch,
):
    """The edit marked the entry and a person approved it for the new words;
    the evaluation that read the old ones then writes its answer. The same
    status, so item 121's rule keeps the approval; this one clears it."""
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001")
    version_before_answer: list[int] = []

    async def _edit_then_approve() -> None:
        await _edit(bid, requirement_id, requirement_text=CHANGED)
        await approve_compliance_entry(entry_id, uuid.uuid4(), shown_status="non_compliant")
        version_before_answer.append(await _version(bid["tender"]))

    given = _model_meanwhile(monkeypatch, _edit_then_approve)

    await _evaluate_as_the_node_does(requirement_id)

    assert given == [TEXT]
    row = await _entry(entry_id)
    assert (row.status, row.human_approved) == ("non_compliant", False)
    assert _marked(row)
    events = await _cleared_events(entry_id)
    assert [(e.actor_id, e.before["human_approved"]) for e in events] == [
        ("requirement_edit", True),
        ("compliance_evaluation", True),
    ]
    # The cleared approval moves the graph's Compliance node.
    assert await _version(bid["tender"]) == version_before_answer[0] + 1
    mine, _, _ = await _readiness(bid["tender"])
    assert len(mine) == 1


async def test_an_answer_whose_words_differ_only_by_a_final_full_stop_is_not_marked(monkeypatch):
    """The rule an edit uses: the final full stop removed while the model ran
    is no change of what the requirement says."""
    bid = await _bid()
    requirement_id = await _requirement(bid, "ELIG-001")
    _model_meanwhile(
        monkeypatch, lambda: _edit(bid, requirement_id, requirement_text=TEXT.removesuffix("."))
    )

    entry = await _evaluate_as_the_node_does(requirement_id)

    assert not _marked(await _entry(entry.id))
    assert await _cleared_events(entry.id) == []


async def test_an_entry_the_edit_marked_is_left_as_it_is_by_an_answer_for_the_old_words(
    monkeypatch,
):
    """Still marked and unapproved: nothing to add, so no second audit row
    and the edit's time stays."""
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001")
    marked_at: list[datetime] = []

    async def _edit_meanwhile() -> None:
        await _edit(bid, requirement_id, requirement_text=CHANGED)
        marked_at.append((await _entry(entry_id)).requirement_changed_at)

    _model_meanwhile(monkeypatch, _edit_meanwhile)

    await _evaluate_as_the_node_does(requirement_id)

    row = await _entry(entry_id)
    assert row.requirement_changed_at == marked_at[0]
    assert [e.actor_id for e in await _cleared_events(entry_id)] == ["requirement_edit"]


async def test_an_answer_written_while_an_edit_holds_the_requirement_compares_the_new_words(
    monkeypatch,
):
    """The edit has written the new words and not committed; the
    evaluation's write waits on the requirement's lock, then compares with
    them. Read without the lock, it would see the old words, find no change,
    and leave its answer for them unmarked, with no entry for the edit."""
    bid = await _bid()
    requirement_id = await _requirement(bid, "ELIG-001")
    reached, release = pause_once(monkeypatch, RequirementRepository, "update_fields", after=True)

    edit, answer, _ = await first_then_second(
        asyncio.create_task(_edit(bid, requirement_id, requirement_text=CHANGED)),
        reached,
        release,
        lambda: _evaluate(requirement_id, evaluated_text=TEXT),
        "the answer's write did not wait for the edit",
    )

    assert not isinstance(edit, BaseException), edit
    assert not isinstance(answer, BaseException), answer
    row = await _entry(answer.id)
    assert (row.human_approved, _marked(row)) == (False, True)


async def test_an_edit_and_an_answers_write_for_the_same_requirement_run_one_after_the_other(
    monkeypatch,
):
    """Lock order: the write takes the entry, then the requirement, as the
    edit does. The edit is held with the entry; the write waits on it, then
    finds the entry marked and the words changed. Locking the requirement
    first, the write would hold it while the edit held the entry, and each
    would wait on the other."""
    bid = await _bid()
    requirement_id, entry_id = await _decided(bid, "ELIG-001")
    reached, release = pause_once(
        monkeypatch, ComplianceRepository, "lock_compliance_entries_by_requirements", after=True
    )

    edit, answer, _ = await first_then_second(
        asyncio.create_task(_edit(bid, requirement_id, requirement_text=CHANGED)),
        reached,
        release,
        lambda: _evaluate(requirement_id, evaluated_text=TEXT),
        "the answer's write did not wait for the edit",
    )

    assert not isinstance(edit, BaseException), edit
    assert not isinstance(answer, BaseException), answer
    row = await _entry(entry_id)
    assert (row.human_approved, _marked(row)) == (False, True)
    assert [e.actor_id for e in await _cleared_events(entry_id)] == ["requirement_edit"]
