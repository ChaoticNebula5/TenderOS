"""Plan item 131 (user decisions 2026-11-29): a mandatory requirement whose
compliance decision is non_compliant is a readiness blocker
(mandatory_requirement_not_met), which the final gate's waiver can override.

- Q1 a: its own category and count, beside blocker 1, never in its place.
- Q2 a: partially_compliant does not block; blocker 2 asks it for evidence.
- Q3 a: an approved non_compliant decision still blocks until waived.
- Q4 a: a marked or reopened entry keeps its own blocker beside this one.

Real Postgres. Decisions are written with persist_compliance_decision, as the
compliance tests do. Readiness is evaluated on an unprojected graph, so only
the categories each test names are read.
"""

import uuid
from datetime import date

import pytest
from readiness_facts import facts_only, sentences
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.core.ist import end_of_day_ist
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import readiness_service, requirement_service
from tenderos_backend.domain.services.compliance_service import (
    SufficiencyResult,
    approve_compliance_entry,
    override_compliance_entry,
    persist_compliance_decision,
)

pytestmark = pytest.mark.asyncio

TEXT = "The bidder shall hold a valid ISO 27001 certificate."
CHANGED = "The bidder shall hold a valid ISO 9001 certificate."
NOT_MET = readiness_service.MANDATORY_REQUIREMENT_NOT_MET
UNRESOLVED = readiness_service.UNRESOLVED_MANDATORY_REQUIREMENT
NO_EVIDENCE = readiness_service.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE
PREDATES = readiness_service.COMPLIANCE_DECISION_PREDATES_EDIT
COUNT = "mandatory_requirements_not_met"


def _message(code: str) -> str:
    """The sentence a person reads (PR 55: built from the stored facts when
    the API answers; the status is said as Not met, the redesign's word)."""
    return (
        f"{code} is mandatory and marked Not met. If that is wrong, change it on the "
        "Compliance page. To submit without meeting it, sign off with a waiver and give "
        "the reason."
    )


async def _bid() -> dict:
    """An organization, a tender and one chunk every requirement here cites."""
    async with get_session() as session:
        org = Organization(name=f"Not met {uuid.uuid4().hex[:8]} Org")
        session.add(org)
        await session.flush()
        tender = Tender(
            organization_id=org.id,
            name="Not met",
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


async def _requirement(bid: dict, code: str, *, mandatory: bool = True) -> uuid.UUID:
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.create(
            tender_id=bid["tender"],
            display_code=code,
            requirement_text=TEXT,
            normalized_text=TEXT,
            category="eligibility",
            mandatory=mandatory,
            source_chunk_id=bid["chunk"],
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return requirement.id


async def _evaluate(requirement_id: uuid.UUID, status: str) -> uuid.UUID:
    proposal = ComplianceProposal(
        status=status, evidence_refs=[], confidence=0.5, reasoning_summary="The analysis."
    )
    sufficiency = SufficiencyResult(status=status, downgraded=False, reason="test")
    entry = await persist_compliance_decision(requirement_id, proposal, sufficiency, [])
    return entry.id


async def _valid_evidence(bid: dict, entry_id: uuid.UUID) -> None:
    """A verified, valid document excerpt attached to the entry, so blocker 2
    does not read it."""
    async with UnitOfWork() as uow:
        link = await uow.compliance.create_evidence_link(
            tender_id=bid["tender"],
            source_kind="document_excerpt",
            content_fingerprint=uuid.uuid4().hex,
            source_chunk_id=bid["chunk"],
            verified=True,
            validity_status="valid",
        )
        await uow.compliance.link_evidence(entry_id, link.id)
        await uow.commit()


async def _readiness(bid: dict) -> readiness_service.ReadinessResult:
    return await readiness_service.evaluate_readiness(bid["tender"])


def _of(result: readiness_service.ReadinessResult, category: str) -> list[dict]:
    return [b for b in result.blockers if b["category"] == category]


async def test_an_unapproved_non_compliant_decision_on_a_mandatory_requirement_blocks():
    bid = await _bid()
    requirement_id = await _requirement(bid, "ELIG-001")
    await _evaluate(requirement_id, "non_compliant")

    result = await _readiness(bid)

    # PR 55: the report stores the facts. The answer is TenderOS's own and
    # nobody approved it, so no person is named; when TenderOS last answered
    # is kept beside the facts (facts_only drops that time).
    assert [facts_only(b) for b in _of(result, NOT_MET)] == [
        {
            "category": NOT_MET,
            "reason": None,
            "target_type": "requirement",
            "target_id": str(requirement_id),
            "facts": {"answered_by": "analysis", "approved": False},
            "decision_kind": "analysed",
            "decided_by": None,
            "decided_at": None,
            "added_by": None,
            "labels": {"requirement_code": "ELIG-001"},
        }
    ]
    assert _of(result, NOT_MET)[0]["analysed_at"] is not None
    assert sentences(result, NOT_MET) == [_message("ELIG-001")]
    assert result.counts[COUNT] == 1
    assert _of(result, UNRESOLVED) == []
    assert result.ready is False


async def test_an_approved_non_compliant_decision_still_blocks():
    """Q3 a: the approval says the decision is right, not that the bid goes
    ahead without the requirement."""
    bid = await _bid()
    requirement_id = await _requirement(bid, "ELIG-001")
    entry_id = await _evaluate(requirement_id, "non_compliant")
    await approve_compliance_entry(entry_id, uuid.uuid4(), shown_status="non_compliant")

    result = await _readiness(bid)

    assert [b["target_id"] for b in _of(result, NOT_MET)] == [str(requirement_id)]
    assert result.counts[COUNT] == 1


async def test_a_non_compliant_decision_on_an_optional_requirement_does_not_block():
    bid = await _bid()
    requirement_id = await _requirement(bid, "ELIG-001", mandatory=False)
    await _evaluate(requirement_id, "non_compliant")

    result = await _readiness(bid)

    assert _of(result, NOT_MET) == []
    assert result.counts[COUNT] == 0


@pytest.mark.parametrize("status", ["partially_compliant", "fully_compliant"])
async def test_an_affirmative_decision_with_valid_evidence_does_not_block(status: str):
    """Q2 a: partially_compliant on a mandatory requirement is not a gap the
    decision states; blocker 2 is its rule, and it has valid evidence here."""
    bid = await _bid()
    requirement_id = await _requirement(bid, "ELIG-001")
    entry_id = await _evaluate(requirement_id, status)
    await _valid_evidence(bid, entry_id)

    result = await _readiness(bid)

    assert _of(result, NOT_MET) == []
    assert _of(result, NO_EVIDENCE) == []
    assert result.counts[COUNT] == 0


@pytest.mark.parametrize(
    "status", [None, "not_reviewed", "clarification_required", "evidence_unavailable"]
)
async def test_an_unresolved_mandatory_requirement_gets_blocker_1_only(status: str | None):
    bid = await _bid()
    requirement_id = await _requirement(bid, "ELIG-001")
    if status == "not_reviewed":
        # The entry's default, which no proposal carries (the model is never
        # asked for it), so the row is written as the analysis writes one.
        async with UnitOfWork() as uow:
            await uow.compliance.create_compliance_entry(requirement_id, status)
            await uow.commit()
    elif status is not None:
        await _evaluate(requirement_id, status)

    result = await _readiness(bid)

    assert [b["target_id"] for b in _of(result, UNRESOLVED)] == [str(requirement_id)]
    assert _of(result, NOT_MET) == []
    assert result.counts[COUNT] == 0


async def test_a_rejected_mandatory_requirement_decided_non_compliant_does_not_block():
    bid = await _bid()
    requirement_id = await _requirement(bid, "ELIG-001")
    await _evaluate(requirement_id, "non_compliant")
    await requirement_service.patch_requirement(
        requirement_id, bid["org"], uuid.uuid4(), action="reject"
    )

    result = await _readiness(bid)

    assert _of(result, NOT_MET) == []
    assert result.counts[COUNT] == 0


async def test_an_override_clears_the_blocker_and_blocker_2_then_asks_for_evidence():
    bid = await _bid()
    met = await _requirement(bid, "ELIG-001")
    met_entry = await _evaluate(met, "non_compliant")
    partly = await _requirement(bid, "ELIG-002")
    partly_entry = await _evaluate(partly, "non_compliant")
    assert len(_of(await _readiness(bid), NOT_MET)) == 2

    await _valid_evidence(bid, met_entry)
    await override_compliance_entry(
        met_entry, uuid.uuid4(), status="fully_compliant", reasoning_summary="It is met."
    )
    await override_compliance_entry(
        partly_entry, uuid.uuid4(), status="partially_compliant", reasoning_summary="In part."
    )

    result = await _readiness(bid)
    assert _of(result, NOT_MET) == []
    assert result.counts[COUNT] == 0
    assert [b["target_id"] for b in _of(result, NO_EVIDENCE)] == [str(partly_entry)]


async def test_a_marked_non_compliant_decision_has_both_blockers_until_approved_again():
    """Q4 a: the edit's blocker asks for the decision to be checked again;
    this one says what the decision is. Approving again clears only the
    first."""
    bid = await _bid()
    requirement_id = await _requirement(bid, "ELIG-001")
    entry_id = await _evaluate(requirement_id, "non_compliant")
    await approve_compliance_entry(entry_id, uuid.uuid4(), shown_status="non_compliant")
    await requirement_service.patch_requirement(
        requirement_id, bid["org"], uuid.uuid4(), requirement_text=CHANGED
    )

    marked = await _readiness(bid)
    assert [b["target_id"] for b in _of(marked, PREDATES)] == [str(entry_id)]
    assert [b["target_id"] for b in _of(marked, NOT_MET)] == [str(requirement_id)]

    await approve_compliance_entry(entry_id, uuid.uuid4(), shown_status="non_compliant")

    approved = await _readiness(bid)
    assert _of(approved, PREDATES) == []
    assert [b["target_id"] for b in _of(approved, NOT_MET)] == [str(requirement_id)]


async def test_each_mandatory_requirement_not_met_is_its_own_blocker():
    bid = await _bid()
    first = await _requirement(bid, "ELIG-001")
    second = await _requirement(bid, "ELIG-002")
    await _evaluate(first, "non_compliant")
    await _evaluate(second, "non_compliant")

    result = await _readiness(bid)

    assert sorted(sentences(result, NOT_MET)) == [
        _message("ELIG-001"),
        _message("ELIG-002"),
    ]
    assert result.counts[COUNT] == 2
