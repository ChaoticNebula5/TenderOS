"""PR 55 (decision 0151): what a readiness report stores for the blockers
whose causes are told apart only by their facts, and the one count the PR
adds.

- Blocker 1, a mandatory requirement with no answer: its four reasons (never
  checked, not reviewed, waiting on a clarification, no evidence found).
- requirements_not_checked: every live requirement with no compliance
  entry, mandatory or not, so one that blocks nothing is still counted.
- A serious pricing finding: its type and severity as facts.
- A critical finding from the final check: its category is a label, since
  the model writes its own; a category the wording table does not know
  reads as a general sentence and its raw value is never shown.
- Every stored blocker hashes the same when its labels are removed, on a
  real report.

The other categories' facts are pinned where their behaviour is tested
(tests/integration/test_readiness_unchanged.py, test_readiness_saved_facts.py,
test_readiness_reanalysis_not_applied.py, test_evidence_validity_readers.py,
test_compliance_reevaluation.py, test_requirement_edit_compliance.py), the
people behind them in tests/route/test_readiness_wording_routes.py, and each
sentence in tests/unit/test_readiness_wording.py.

Real Postgres; readiness on an unprojected graph, so only the categories
each test names are read. Every value is fake.
"""

import uuid

import pytest
from readiness_facts import blockers_of, sentences
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import readiness_blockers as rb
from tenderos_backend.domain.services import readiness_service
from tenderos_backend.domain.services.compliance_service import (
    SufficiencyResult,
    persist_compliance_decision,
)

pytestmark = pytest.mark.asyncio

TEXT = "The bidder shall hold a valid ISO 27001 certificate."


async def _bid() -> dict:
    """An organization, a tender and one chunk every requirement here cites."""
    async with get_session() as session:
        org = Organization(name=f"Facts {uuid.uuid4().hex[:8]} Org")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="Facts")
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


async def _analysed(requirement_id: uuid.UUID, status: str) -> None:
    await persist_compliance_decision(
        requirement_id,
        ComplianceProposal(status=status, evidence_refs=[], confidence=0.5, reasoning_summary="x"),
        SufficiencyResult(status=status, downgraded=False, reason="test"),
        [],
    )


async def test_a_mandatory_requirement_with_no_answer_says_which_of_four_causes():
    bid = await _bid()
    never = await _requirement(bid, "ELIG-001")
    by_status = {"not_reviewed": await _requirement(bid, "ELIG-002")}
    async with UnitOfWork() as uow:
        # An entry that exists and that nobody has answered: the analysis
        # never gives this status, it is the entry's starting one.
        await uow.compliance.create_compliance_entry(
            requirement_id=by_status["not_reviewed"], status="not_reviewed"
        )
        await uow.commit()
    for code, status in (
        ("ELIG-003", "clarification_required"),
        ("ELIG-004", "evidence_unavailable"),
    ):
        by_status[status] = await _requirement(bid, code)
        await _analysed(by_status[status], status)

    result = await readiness_service.evaluate_readiness(bid["tender"])

    stored = {b["target_id"]: b for b in blockers_of(result, rb.UNRESOLVED_MANDATORY_REQUIREMENT)}
    assert {target: b["reason"] for target, b in stored.items()} == {
        str(never): "not_checked",
        str(by_status["not_reviewed"]): "not_reviewed",
        str(by_status["clarification_required"]): "needs_clarification",
        str(by_status["evidence_unavailable"]): "no_evidence",
    }
    # The reason says it all: this category carries no facts.
    assert all(b["facts"] == {} for b in stored.values())
    assert stored[str(never)]["labels"] == {"requirement_code": "ELIG-001"}
    # Never checked, and an entry nobody has answered: no decision is behind
    # either, TenderOS's included.
    assert stored[str(never)]["decision_kind"] is None
    assert stored[str(by_status["not_reviewed"])]["decision_kind"] is None
    # The other two are TenderOS's own answers, each with its time.
    for status in ("clarification_required", "evidence_unavailable"):
        requirement_id = by_status[status]
        answered = stored[str(requirement_id)]
        assert answered["decision_kind"] == "analysed", status
        assert answered["analysed_at"] is not None, status
        assert answered["decided_by"] is None, status
    assert result.counts["mandatory_requirements_unresolved"] == 4
    assert sorted(sentences(result, rb.UNRESOLVED_MANDATORY_REQUIREMENT)) == [
        # PR 56: one requirement can be checked by itself.
        "ELIG-001 is mandatory and has not been checked for compliance yet. Check it on the "
        "Requirements page, or start a new run.",
        "ELIG-002 is mandatory and has no compliance answer yet. Decide it on the Compliance page.",
        "ELIG-003 is mandatory and is waiting on a clarification. Decide it on the Compliance "
        "page when the answer is in.",
        "ELIG-004 is mandatory and no evidence was found for it. Add evidence, or decide it on "
        "the Compliance page.",
    ]


async def test_a_requirement_with_no_compliance_entry_is_counted_mandatory_or_not():
    """A requirement that is not mandatory blocks nothing when it was never
    checked. The count is what keeps it from being silent."""
    bid = await _bid()
    await _requirement(bid, "ELIG-001")
    await _requirement(bid, "TECH-001", mandatory=False)
    checked = await _requirement(bid, "TECH-002", mandatory=False)
    await _analysed(checked, "non_compliant")

    result = await readiness_service.evaluate_readiness(bid["tender"])

    assert result.counts["requirements_total"] == 3
    assert result.counts["requirements_not_checked"] == 2
    assert result.counts["mandatory_requirements_unresolved"] == 1
    assert [b["labels"] for b in blockers_of(result, rb.UNRESOLVED_MANDATORY_REQUIREMENT)] == [
        {"requirement_code": "ELIG-001"}
    ]


async def test_a_serious_pricing_finding_stores_its_type_and_severity():
    bid = await _bid()
    async with UnitOfWork() as uow:
        major = await uow.commercial.create_pricing_finding(
            bid["tender"], "wrong_total", "The total is off.", uuid.uuid4().hex, severity="major"
        )
        await uow.commercial.create_pricing_finding(
            bid["tender"], "missing_cell", "A cell is empty.", uuid.uuid4().hex, severity="minor"
        )
        await uow.commit()

    result = await readiness_service.evaluate_readiness(bid["tender"])

    (stored,) = blockers_of(result, rb.UNAPPROVED_REQUIRED_COMMERCIAL_ITEM)
    assert (stored["target_type"], stored["target_id"]) == ("pricing_finding", str(major.id))
    assert stored["facts"] == {"finding_type": "wrong_total", "severity": "major"}
    # The finding's note is the checker's free text: it is neither a fact
    # nor a label, and the sentence is built from the type alone.
    assert stored["labels"] == {}
    assert sentences(result, rb.UNAPPROVED_REQUIRED_COMMERCIAL_ITEM) == [
        "A total that does not add up in the price workbook is not resolved."
    ]
    assert result.counts["commercial_findings_open"] == 2


async def _critical(tender_id: uuid.UUID, category: str) -> uuid.UUID:
    async with UnitOfWork() as uow:
        finding = await uow.redteam.create_finding(
            tender_id=tender_id,
            target_type="requirement",
            target_id=None,
            finding_category=category,
            severity="critical",
            finding_text="Free text the model wrote.",
            violated_condition="test",
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return finding.id


async def test_a_critical_findings_category_is_a_label_and_never_shown_raw():
    bid = await _bid()
    known = await _critical(bid["tender"], "deselected_fact_in_use")
    invented = await _critical(bid["tender"], "tone_too_informal_for_a_ministry")

    result = await readiness_service.evaluate_readiness(bid["tender"])

    stored = {b["target_id"]: b for b in blockers_of(result, rb.CRITICAL_REDTEAM_FINDING)}
    # The category is the model's own word, so it cannot be a fact (a fact
    # is one of the code's own values). The finding's id is the fact.
    assert stored[str(known)]["facts"] == {} == stored[str(invented)]["facts"]
    assert stored[str(known)]["labels"] == {"finding_category": "deselected_fact_in_use"}
    by_target = dict(
        zip(
            (b["target_id"] for b in blockers_of(result, rb.CRITICAL_REDTEAM_FINDING)),
            sentences(result, rb.CRITICAL_REDTEAM_FINDING),
            strict=True,
        )
    )
    assert by_target[str(known)] == (
        "Open problem: a deselected knowledge item that is still used. Resolve it on the "
        "Final check page."
    )
    assert by_target[str(invented)] == (
        "Open problem: a critical problem the final check found. Resolve it on the Final "
        "check page."
    )
    assert "tone_too_informal" not in by_target[str(invented)]


async def test_a_real_reports_hash_does_not_read_its_labels_or_times():
    """On a stored report with several kinds of blocker: the stored hash is
    the hash of the blockers with every unhashed key removed."""
    bid = await _bid()
    await _requirement(bid, "ELIG-001")
    answered = await _requirement(bid, "ELIG-002")
    await _analysed(answered, "non_compliant")
    await _critical(bid["tender"], "deselected_fact_in_use")

    result = await readiness_service.evaluate_readiness(bid["tender"])

    async with UnitOfWork() as uow:
        report = await uow.readiness.get(result.report_id)
    assert report is not None and report.content_hash.startswith("v2:")
    stripped = [
        {**{key: b[key] for key in rb.HASHED_KEYS}, "labels": {}, "added_by": None}
        for b in result.blockers
    ]
    assert len({b["category"] for b in result.blockers}) >= 4
    assert any(b["labels"] for b in result.blockers)
    assert any(b["analysed_at"] or b["added_at"] for b in result.blockers)
    assert report.content_hash == rb.report_content_hash(result.ready, stripped, result.counts)
