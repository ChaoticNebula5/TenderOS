"""domain/services/readiness_service.py against real Postgres AND real
Neo4j (blocker 7 reuses graph_service.check_freshness directly). Each of
the 8 blockers (the Build Guide's 7 required categories plus this block's
own red_team_review_incomplete addition, Q5) gets seeded individually and
confirmed both to appear alone and to clear once resolved - the B12 plan's
own checkpoint requirement. Every test that ISN'T specifically about
blocker 7 projects the graph after seeding, so staleness never
contaminates an otherwise-clean assertion.

Same self-built-fixture-helper convention as test_redteam_service.py.

Plan items 94, 96 and 99 (PR 14): a clean bid also has a parsed document
and a complete red-team pass recorded at its current version, so
_org_and_tender adds a parsed document, _chunk's document is parsed, and
_project records that pass after projecting (tests/readiness_facts.py).
Blocker 8 now reads recorded passes, not degraded stages; its tests, and
blocker 9's, are in test_readiness_saved_facts.py.
"""

import asyncio
import logging
import uuid
from datetime import date

import pytest
import pytest_asyncio
from neo4j.exceptions import Neo4jError, ServiceUnavailable, TransientError
from readiness_facts import (
    add_parsed_document,
    mark_chunks_read,
    project_and_review,
    reasons,
    sentences,
)
from sqlalchemy import select, update
from tenderos_backend.core.ist import end_of_day_ist
from tenderos_backend.db.models.knowledge import Employee
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.readiness import ReadinessReport
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.repositories.graph_projection import GraphProjectionRepository
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    graph_service,
    knowledge_service,
    readiness_service,
    redteam_checks,
    requirement_service,
)
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture(autouse=True)
async def _clean_neo4j():
    yield
    async with get_neo4j_session() as session:
        await session.run("MATCH (n) DETACH DELETE n")


async def _org_and_tender(name: str) -> tuple[uuid.UUID, uuid.UUID]:
    async with get_session() as session:
        org = Organization(name=f"{name} Org")
        session.add(org)
        await session.flush()
        tender = Tender(
            organization_id=org.id,
            name=f"{name} Tender",
            submission_due_at=end_of_day_ist(date(2026, 12, 1)),
        )
        session.add(tender)
        await session.flush()
        await session.commit()
    await add_parsed_document(tender.id)
    return org.id, tender.id


async def _chunk(tender_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="rfp",
            filename="req.txt",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="text/plain",
            file_size_bytes=10,
            tender_id=tender_id,
        )
        await uow.documents.update_parse_status(document.id, "parsed")
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text="req",
            normalized_text="req",
            content_hash=uuid.uuid4().hex,
        )
        await uow.commit()
    # Requirements cite this chunk, so an extraction has read it (plan item
    # 104): an unread chunk would block as document_not_extracted.
    await mark_chunks_read(tender_id)
    return chunk.id


async def _requirement(
    tender_id: uuid.UUID, chunk_id: uuid.UUID, mandatory: bool = True
) -> uuid.UUID:
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.create(
            tender_id=tender_id,
            display_code=f"REQ-{uuid.uuid4().hex[:6]}",
            requirement_text="Sample requirement text.",
            normalized_text="sample requirement text.",
            category="experience",
            mandatory=mandatory,
            source_chunk_id=chunk_id,
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return requirement.id


async def _compliance_entry(
    requirement_id: uuid.UUID,
    status: str = "fully_compliant",
    evidence_ids: list[uuid.UUID] | None = None,
) -> uuid.UUID:
    async with UnitOfWork() as uow:
        entry = await uow.compliance.create_compliance_entry(
            requirement_id=requirement_id, status=status
        )
        for evidence_id in evidence_ids or []:
            await uow.compliance.link_evidence(entry.id, evidence_id)
        await uow.commit()
        return entry.id


async def _employee(org_id: uuid.UUID, name: str) -> uuid.UUID:
    """An employee whose profile is verified: plan items 89 and 91 (Q2) read
    an employee's profile review live, and these tests mean an employee whose
    evidence counts."""
    async with UnitOfWork() as uow:
        knowledge_item, _employee = await uow.knowledge.create_employee(
            organization_id=org_id, name=name, content_fingerprint=uuid.uuid4().hex, title=name
        )
        await uow.session.execute(
            update(Employee)
            .where(Employee.knowledge_item_id == knowledge_item.id)
            .values(profile_review_status="verified")
        )
        await uow.commit()
        return knowledge_item.id


async def _evidence_link(
    tender_id: uuid.UUID, knowledge_item_id: uuid.UUID, valid: bool = True
) -> uuid.UUID:
    async with UnitOfWork() as uow:
        link = await uow.compliance.create_evidence_link(
            tender_id=tender_id,
            source_kind="certification",
            content_fingerprint=uuid.uuid4().hex,
            knowledge_item_id=knowledge_item_id,
            verified=valid,
            validity_status="valid" if valid else "invalid",
        )
        await uow.commit()
        return link.id


async def _role_requirement(tender_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        role = await uow.talent.create_role_requirement(
            tender_id=tender_id,
            role_name="Solution Architect",
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return role.id


async def _role_match(
    role_requirement_id: uuid.UUID, employee_id: uuid.UUID, selected: bool
) -> uuid.UUID:
    async with UnitOfWork() as uow:
        match = await uow.talent.create_role_match(
            role_requirement_id=role_requirement_id, employee_knowledge_item_id=employee_id
        )
        if selected:
            await uow.talent.update_role_match(match.id, human_selected=True)
        await uow.commit()
        return match.id


async def _pricing_finding(
    tender_id: uuid.UUID, severity: str = "critical", resolved: bool = False
) -> uuid.UUID:
    async with UnitOfWork() as uow:
        finding = await uow.commercial.create_pricing_finding(
            tender_id=tender_id,
            finding_type="wrong_total",
            note="Line total mismatch.",
            content_fingerprint=uuid.uuid4().hex,
            severity=severity,
        )
        if resolved:
            await uow.commercial.update_pricing_finding(finding.id, resolved=True)
        await uow.commit()
        return finding.id


async def _submission_item(tender_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        item = await uow.requirements.create_submission_item(
            tender_id=tender_id,
            name="Insurance proof",
            mandatory=True,
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return item.id


async def _redteam_finding(tender_id: uuid.UUID, severity: str = "critical") -> uuid.UUID:
    async with UnitOfWork() as uow:
        finding = await uow.redteam.create_finding(
            tender_id=tender_id,
            target_type="requirement",
            target_id=None,
            finding_category="missed_mandatory_requirement",
            severity=severity,
            finding_text="Test finding.",
            violated_condition="test",
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return finding.id


async def _project(tender_id: uuid.UUID) -> None:
    # Projected and reviewed at this version (plan items 94 and 96).
    await project_and_review(tender_id)


# ----------------------------------------------------------------------
# A fully clean tender is ready=True with zero blockers.
# ----------------------------------------------------------------------


async def test_clean_tender_is_ready():
    _org_id, tender_id = await _org_and_tender("Clean")
    await _project(tender_id)

    result = await readiness_service.evaluate_readiness(tender_id)

    assert result.ready is True
    assert result.blockers == []


# B13/§8a: every test below only ever checks individual categories'
# presence/absence in result.blockers - none of them pin the COMPLETE
# counts key set schemas/readiness.py's ReadinessCounts is now typed
# against. All 11 keys are set unconditionally in one pass
# (readiness_service.py:184-319), so a clean tender's own report already
# carries every key (just at 0) - no extra seeding needed to pin the set
# itself, only to exercise individual values elsewhere in this file.
_EXPECTED_COUNTS_KEYS = {
    "requirements_total",
    "requirements_completed",
    # PR 55: live requirements with no compliance entry (one set aside
    # before compliance ran and then restored has none).
    "requirements_not_checked",
    "mandatory_requirements_unresolved",
    "compliance_decisions_awaiting_approval",
    "requirements_lacking_valid_evidence",
    "critical_major_redteam_findings",
    "missing_submission_artefacts",
    "commercial_findings_open",
    "resource_gaps",
    "proposal_claims_needing_review",
    # PR 58 (D9): current factual claims a person's edit cleared.
    "proposal_claims_unchecked_since_edit",
    "open_clarifications",
    "selected_employees_removed",
    "documents_not_parsed",
    "documents_not_extracted",
    # PR 47b: parsed documents of a kind extraction never reads.
    "documents_skipped_by_kind",
    # Plan item 121: reviewers' decisions a changed analysis answer reopened.
    "compliance_decisions_reopened",
    # Plan item 127: decisions made before their requirement's words changed.
    "compliance_decisions_predating_edit",
    # Plan item 131: mandatory requirements decided non_compliant.
    "mandatory_requirements_not_met",
    # PR 57: live requirements whose source mark is set (their source is on
    # a document of a kind extraction does not read).
    "requirements_source_needs_review",
    # Mandatory submission items in review, or whose file was replaced.
    "submission_items_need_review",
}


async def test_clean_tender_report_has_the_complete_counts_key_set():
    _org_id, tender_id = await _org_and_tender("Clean Counts")
    await _project(tender_id)

    result = await readiness_service.evaluate_readiness(tender_id)

    assert set(result.counts.keys()) == _EXPECTED_COUNTS_KEYS, (
        "result.counts drifted from schemas/readiness.py's typed ReadinessCounts"
    )


# ----------------------------------------------------------------------
# Blocker 1: unresolved mandatory requirement.
# ----------------------------------------------------------------------


async def test_unresolved_mandatory_requirement_blocks_and_clears():
    _org_id, tender_id = await _org_and_tender("MandatoryReq")
    chunk_id = await _chunk(tender_id)
    requirement_id = await _requirement(tender_id, chunk_id, mandatory=True)
    await _project(tender_id)

    blocked = await readiness_service.evaluate_readiness(tender_id)
    assert blocked.ready is False
    categories = {b["category"] for b in blocked.blockers}
    assert readiness_service.UNRESOLVED_MANDATORY_REQUIREMENT in categories

    await _compliance_entry(requirement_id, status="fully_compliant")
    async with UnitOfWork() as uow:
        await uow.tenders.bump_state_version(tender_id)
        await uow.commit()
    await _project(tender_id)

    cleared = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in cleared.blockers}
    assert readiness_service.UNRESOLVED_MANDATORY_REQUIREMENT not in categories


# ----------------------------------------------------------------------
# Blocker 2: a compliant decision whose evidence is not valid.
# ----------------------------------------------------------------------


async def test_compliant_decision_without_valid_evidence_blocks_and_clears():
    org_id, tender_id = await _org_and_tender("NoValidEvidence")
    chunk_id = await _chunk(tender_id)
    requirement_id = await _requirement(tender_id, chunk_id)
    entry_id = await _compliance_entry(requirement_id, status="fully_compliant")
    await _project(tender_id)

    blocked = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in blocked.blockers}
    assert readiness_service.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE in categories

    employee_id = await _employee(org_id, "Evidence Source")
    evidence_id = await _evidence_link(tender_id, employee_id, valid=True)
    async with UnitOfWork() as uow:
        await uow.compliance.link_evidence(entry_id, evidence_id)
        await uow.tenders.bump_state_version(tender_id)
        await uow.commit()
    await _project(tender_id)

    cleared = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in cleared.blockers}
    assert readiness_service.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE not in categories


# ----------------------------------------------------------------------
# Blocker 3: critical red-team finding.
# ----------------------------------------------------------------------


async def test_critical_redteam_finding_blocks_and_clears():
    # CodeRabbit review: this test previously projected BEFORE seeding the
    # finding, then never re-projected after bump_state_version below - so
    # the second evaluate_readiness call ran against a graph the bump had
    # already made stale, and STALE_GRAPH_PROJECTION would silently be
    # among `cleared.blockers` too. The assertion only checked for the
    # ABSENCE of CRITICAL_REDTEAM_FINDING, so a stale-graph blocker sneaking
    # in alongside it went completely undetected - every sibling blocker
    # test in this file already seeds-then-projects and re-projects after
    # its own bump; this one just hadn't matched that pattern.
    _org_id, tender_id = await _org_and_tender("CriticalFinding")
    finding_id = await _redteam_finding(tender_id, severity="critical")
    await _project(tender_id)

    blocked = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in blocked.blockers}
    assert readiness_service.CRITICAL_REDTEAM_FINDING in categories

    async with UnitOfWork() as uow:
        await uow.redteam.resolve_finding(finding_id, "fixed")
        await uow.tenders.bump_state_version(tender_id)
        await uow.commit()
    await _project(tender_id)

    cleared = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in cleared.blockers}
    assert readiness_service.CRITICAL_REDTEAM_FINDING not in categories
    assert readiness_service.STALE_GRAPH_PROJECTION not in categories


# ----------------------------------------------------------------------
# Blocker 4: missing mandatory submission item.
# ----------------------------------------------------------------------


async def test_missing_mandatory_submission_item_blocks_and_clears():
    _org_id, tender_id = await _org_and_tender("MissingItem")
    item_id = await _submission_item(tender_id)
    await _project(tender_id)

    blocked = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in blocked.blockers}
    assert readiness_service.MISSING_MANDATORY_SUBMISSION_ITEM in categories

    async with UnitOfWork() as uow:
        await uow.requirements.update_submission_item(item_id, status="present")
        await uow.tenders.bump_state_version(tender_id)
        await uow.commit()
    await _project(tender_id)

    cleared = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in cleared.blockers}
    assert readiness_service.MISSING_MANDATORY_SUBMISSION_ITEM not in categories


async def test_the_real_write_path_reaches_an_honest_unwaived_ready_true():
    """The assertion above only ever proved the BLOCKER computation clears
    when the repository is poked directly (uow.requirements.
    update_submission_item + a manual bump_state_version) - that's always
    worked. What has never been demonstrated, since B5, is a real write
    PATH: SubmissionRepository.update_submission_item had zero callers
    anywhere in either app until requirement_service.patch_submission_item
    (B16) gave it its first one. This test goes through that real service
    call - the same one PATCH /submission-items/{id} calls - not the bare
    repository method, and checks the two things that actually matter:
    (1) an otherwise-clean tender reaches a genuine, unwaived ready=True
    with zero remaining blockers, the assertion this project's own
    KNOWN_LIMITATIONS.md ("final readiness is unreachable through the UI
    by construction") has never been able to make; (2) redteam_checks.py's
    own missing_mandatory_submission_item finding - a second, independent
    consumer of the same 'missing' status this fix was not specifically
    built for - clears in the same pass, proving the write path fixes both
    readiness AND red-team, not just the one it was written for.
    """
    org_id, tender_id = await _org_and_tender("RealWritePath")
    item_id = await _submission_item(tender_id)
    await _project(tender_id)

    blocked = await readiness_service.evaluate_readiness(tender_id)
    assert blocked.ready is False
    assert readiness_service.MISSING_MANDATORY_SUBMISSION_ITEM in {
        b["category"] for b in blocked.blockers
    }
    async with UnitOfWork() as uow:
        blocked_findings = await redteam_checks.check_submission_checklist(uow, tender_id)
    assert len(blocked_findings) == 1
    assert blocked_findings[0].finding_category == "missing_mandatory_submission_item"

    await requirement_service.patch_submission_item(item_id, org_id, uuid.uuid4(), status="present")
    await _project(tender_id)

    cleared = await readiness_service.evaluate_readiness(tender_id)
    assert cleared.ready is True
    assert cleared.blockers == []

    async with UnitOfWork() as uow:
        cleared_findings = await redteam_checks.check_submission_checklist(uow, tender_id)
    assert cleared_findings == []


# ----------------------------------------------------------------------
# Blocker 5: unapproved required commercial item.
# ----------------------------------------------------------------------


async def test_unapproved_required_commercial_item_blocks_and_clears():
    _org_id, tender_id = await _org_and_tender("CommercialItem")
    finding_id = await _pricing_finding(tender_id, severity="critical", resolved=False)
    await _project(tender_id)

    blocked = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in blocked.blockers}
    assert readiness_service.UNAPPROVED_REQUIRED_COMMERCIAL_ITEM in categories

    async with UnitOfWork() as uow:
        await uow.commercial.update_pricing_finding(finding_id, resolved=True)
        await uow.tenders.bump_state_version(tender_id)
        await uow.commit()
    await _project(tender_id)

    cleared = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in cleared.blockers}
    assert readiness_service.UNAPPROVED_REQUIRED_COMMERCIAL_ITEM not in categories


async def test_minor_commercial_finding_is_not_a_blocker():
    _org_id, tender_id = await _org_and_tender("MinorCommercial")
    await _pricing_finding(tender_id, severity="minor", resolved=False)
    await _project(tender_id)

    result = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in result.blockers}
    assert readiness_service.UNAPPROVED_REQUIRED_COMMERCIAL_ITEM not in categories
    assert result.counts["commercial_findings_open"] == 1


# ----------------------------------------------------------------------
# Blocker 6: a required role that no human has filled.
# ----------------------------------------------------------------------


async def test_role_with_no_selected_candidate_blocks_and_clears():
    org_id, tender_id = await _org_and_tender("NoCandidate")
    role_id = await _role_requirement(tender_id)
    employee_id = await _employee(org_id, "Candidate")
    match_id = await _role_match(role_id, employee_id, selected=False)
    await _project(tender_id)

    blocked = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in blocked.blockers}
    assert readiness_service.ROLE_WITH_NO_SELECTED_CANDIDATE in categories

    async with UnitOfWork() as uow:
        await uow.talent.update_role_match(match_id, human_selected=True)
        await uow.tenders.bump_state_version(tender_id)
        await uow.commit()
    await _project(tender_id)

    cleared = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in cleared.blockers}
    assert readiness_service.ROLE_WITH_NO_SELECTED_CANDIDATE not in categories


async def _set_item_status(org_id: uuid.UUID, knowledge_item_id: uuid.UUID, status: str) -> None:
    # The talent library's status edit, the real archive path: since plan
    # item 86 it bumps the state version of every bid selecting the employee.
    await knowledge_service.patch_knowledge_item(
        knowledge_item_id, org_id, uuid.uuid4(), status=status
    )


async def test_a_selected_employee_removed_from_the_roster_blocks_until_restored_or_deselected():
    """Plan item 86, option B: its own blocker, not a step 6 gap (the role
    does have a selected candidate). The archive bumps the bid's state
    version, so the next report is computed fresh rather than the stored one
    returned; the graph then reads stale until it is re-projected."""
    org_id, tender_id = await _org_and_tender("RemovedSelected")
    role_id = await _role_requirement(tender_id)
    employee_id = await _employee(org_id, "Removed From Roster")
    match_id = await _role_match(role_id, employee_id, selected=True)
    await _project(tender_id)

    before = await readiness_service.evaluate_readiness(tender_id)
    assert readiness_service.SELECTED_EMPLOYEE_REMOVED not in {
        b["category"] for b in before.blockers
    }
    assert before.counts["selected_employees_removed"] == 0

    await _set_item_status(org_id, employee_id, "archived")
    blocked = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in blocked.blockers}
    removed = [
        b for b in blocked.blockers if b["category"] == readiness_service.SELECTED_EMPLOYEE_REMOVED
    ]
    # PR 55: the report stores facts and labels, never a sentence. The
    # person's name is a label (one more query, only when someone selected
    # has left); no selection row was audited here, so no decision is named.
    assert removed == [
        {
            "category": readiness_service.SELECTED_EMPLOYEE_REMOVED,
            "reason": None,
            "target_type": "role_match",
            "target_id": str(match_id),
            "facts": {"employee_item_id": str(employee_id)},
            "decision_kind": None,
            "decided_by": None,
            "decided_at": None,
            "analysed_at": None,
            "added_by": None,
            "added_at": None,
            "labels": {"role_name": "Solution Architect", "person_name": "Removed From Roster"},
        }
    ]
    assert sentences(blocked, readiness_service.SELECTED_EMPLOYEE_REMOVED) == [
        "Removed From Roster, selected for 'Solution Architect', has left the roster. "
        "Select someone else."
    ]
    assert blocked.counts["selected_employees_removed"] == 1
    assert readiness_service.ROLE_WITH_NO_SELECTED_CANDIDATE not in categories
    assert readiness_service.STALE_GRAPH_PROJECTION in categories, (
        "the archive bumped the bid's state version, so its graph reads stale"
    )

    await _set_item_status(org_id, employee_id, "active")
    await _project(tender_id)
    restored = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in restored.blockers}
    assert readiness_service.SELECTED_EMPLOYEE_REMOVED not in categories
    assert readiness_service.STALE_GRAPH_PROJECTION not in categories

    await _set_item_status(org_id, employee_id, "archived")
    async with UnitOfWork() as uow:
        await uow.talent.update_role_match(match_id, human_selected=False)
        await uow.tenders.bump_state_version(tender_id)
        await uow.commit()
    await _project(tender_id)
    deselected = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in deselected.blockers}
    assert readiness_service.SELECTED_EMPLOYEE_REMOVED not in categories
    assert readiness_service.STALE_GRAPH_PROJECTION not in categories
    # Deselected, the role now has no candidate: step 6 says so.
    assert readiness_service.ROLE_WITH_NO_SELECTED_CANDIDATE in categories


# ----------------------------------------------------------------------
# Plan item 88: step 2 reads each link's source archived state live, and
# archiving any knowledge item bumps the bids citing it.
# ----------------------------------------------------------------------


async def _certification(org_id: uuid.UUID, title: str) -> uuid.UUID:
    async with UnitOfWork() as uow:
        knowledge_item, _cert = await uow.knowledge.create_certification(
            organization_id=org_id, title=title, content_fingerprint=uuid.uuid4().hex
        )
        await uow.commit()
        return knowledge_item.id


async def _document_excerpt_link(tender_id: uuid.UUID, chunk_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        link = await uow.compliance.create_evidence_link(
            tender_id=tender_id,
            source_kind="document_excerpt",
            content_fingerprint=uuid.uuid4().hex,
            source_chunk_id=chunk_id,
            verified=True,
            validity_status="valid",
        )
        await uow.commit()
        return link.id


async def _version(tender_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
        assert tender is not None
        return tender.state_version


def _step2_targets(result: readiness_service.ReadinessResult) -> set[str]:
    return {
        b["target_id"]
        for b in result.blockers
        if b["category"] == readiness_service.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE
    }


async def test_compliant_evidence_from_an_archived_certification_blocks_until_restored():
    org_id, tender_id = await _org_and_tender("ArchivedCertEvidence")
    chunk_id = await _chunk(tender_id)
    archived_cert = await _certification(org_id, "ISO 27001")
    other_cert = await _certification(org_id, "ISO 9001")
    archived_link = await _evidence_link(tender_id, archived_cert)
    other_link = await _evidence_link(tender_id, other_cert)
    excerpt_link = await _document_excerpt_link(tender_id, chunk_id)
    only_archived = await _compliance_entry(
        await _requirement(tender_id, chunk_id), evidence_ids=[archived_link]
    )
    # Another valid path remains, so this one stays clear.
    await _compliance_entry(
        await _requirement(tender_id, chunk_id), evidence_ids=[archived_link, other_link]
    )
    # A document excerpt has no source item and is never affected.
    await _compliance_entry(await _requirement(tender_id, chunk_id), evidence_ids=[excerpt_link])
    await _project(tender_id)

    before = await readiness_service.evaluate_readiness(tender_id)
    assert _step2_targets(before) == set()
    version_before = await _version(tender_id)

    await _set_item_status(org_id, archived_cert, "archived")
    assert await _version(tender_id) == version_before + 1, (
        "archiving a certification the bid cites bumps it, so readiness computes afresh"
    )
    blocked = await readiness_service.evaluate_readiness(tender_id)
    assert blocked.report_id != before.report_id
    assert _step2_targets(blocked) == {str(only_archived)}
    assert blocked.counts["requirements_lacking_valid_evidence"] == 1

    await _set_item_status(org_id, archived_cert, "active")
    await _project(tender_id)
    restored = await readiness_service.evaluate_readiness(tender_id)
    assert _step2_targets(restored) == set()
    assert restored.ready is True


async def test_an_unselected_employees_archived_evidence_blocks_through_the_citing_bump():
    """Item 86's bump covered only bids selecting the employee. A bid that
    cites their evidence without selecting them is bumped too now, because
    step 2 changes there."""
    org_id, tender_id = await _org_and_tender("UnselectedEmployeeEvidence")
    chunk_id = await _chunk(tender_id)
    employee_id = await _employee(org_id, "Cited Not Selected")
    link_id = await _evidence_link(tender_id, employee_id)
    entry_id = await _compliance_entry(
        await _requirement(tender_id, chunk_id), evidence_ids=[link_id]
    )
    await _project(tender_id)
    before = await readiness_service.evaluate_readiness(tender_id)
    assert _step2_targets(before) == set()

    await _set_item_status(org_id, employee_id, "archived")
    blocked = await readiness_service.evaluate_readiness(tender_id)
    assert _step2_targets(blocked) == {str(entry_id)}


# ----------------------------------------------------------------------
# Blocker 7: stale graph projection - the one test that deliberately never
# calls _project.
# ----------------------------------------------------------------------


async def test_stale_graph_projection_blocks_when_never_projected():
    _org_id, tender_id = await _org_and_tender("NeverProjected")

    result = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in result.blockers}
    assert readiness_service.STALE_GRAPH_PROJECTION in categories


async def test_stale_graph_projection_clears_once_projected():
    _org_id, tender_id = await _org_and_tender("BecomesFresh")
    await _project(tender_id)

    result = await readiness_service.evaluate_readiness(tender_id)
    categories = {b["category"] for b in result.blockers}
    assert readiness_service.STALE_GRAPH_PROJECTION not in categories


# PR 30, plan item 113: one WARNING per stale blocker, with the version and
# whether a projection at that version is running.
def _stale_lines(caplog) -> list[logging.LogRecord]:
    return [
        r
        for r in caplog.records
        if r.name == readiness_service.__name__
        and r.levelno == logging.WARNING
        and r.getMessage().startswith("readiness: stale graph projection blocker added")
    ]


async def _state_version(tender_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
    assert tender is not None
    return tender.state_version


@pytest.mark.parametrize("running", [False, True])
async def test_the_stale_blocker_is_logged_with_its_version_and_any_running_projection(
    caplog, running
):
    _org_id, tender_id = await _org_and_tender(f"StaleLogged{running}")
    version = await _state_version(tender_id)
    if running:
        async with UnitOfWork() as uow:
            await uow.graph_projection.create_run(tender_id, version)
            await uow.commit()

    with caplog.at_level(logging.WARNING, logger=readiness_service.__name__):
        result = await readiness_service.evaluate_readiness(tender_id)

    assert readiness_service.STALE_GRAPH_PROJECTION in _categories(result)
    [line] = _stale_lines(caplog)
    message = line.getMessage()
    assert str(tender_id) in message
    assert f"at state version {version} (reason stale, latest completed projection None)" in (
        message
    )
    assert message.endswith(f"a projection at this version is running: {running}")
    assert (line.state_version, line.stale_reason, line.projection_running) == (
        version,
        "stale",
        running,
    )


async def test_a_projection_running_at_another_version_does_not_count(caplog):
    _org_id, tender_id = await _org_and_tender("StaleOtherVersion")
    version = await _state_version(tender_id)
    async with UnitOfWork() as uow:
        await uow.graph_projection.create_run(tender_id, version - 1)
        await uow.commit()

    with caplog.at_level(logging.WARNING, logger=readiness_service.__name__):
        await readiness_service.evaluate_readiness(tender_id)

    [line] = _stale_lines(caplog)
    assert line.projection_running is False


async def test_a_failed_projection_at_this_version_is_not_running(caplog):
    _org_id, tender_id = await _org_and_tender("StaleFailedRun")
    version = await _state_version(tender_id)
    async with UnitOfWork() as uow:
        run = await uow.graph_projection.create_run(tender_id, version)
        await uow.graph_projection.mark_failed(run.id, "test: the projection failed")
        await uow.commit()

    with caplog.at_level(logging.WARNING, logger=readiness_service.__name__):
        await readiness_service.evaluate_readiness(tender_id)

    [line] = _stale_lines(caplog)
    assert line.projection_running is False


async def test_a_fresh_graph_logs_no_stale_line(caplog):
    _org_id, tender_id = await _org_and_tender("FreshNoLine")
    await _project(tender_id)

    with caplog.at_level(logging.WARNING, logger=readiness_service.__name__):
        await readiness_service.evaluate_readiness(tender_id)

    assert _stale_lines(caplog) == []


async def test_a_failed_projection_lookup_reads_unknown_and_keeps_the_report(caplog, monkeypatch):
    _org_id, tender_id = await _org_and_tender("StaleLookupFails")

    async def broken(self, tender_id, state_version):
        raise ConnectionError("database went away")

    monkeypatch.setattr(GraphProjectionRepository, "has_running_run", broken)
    with caplog.at_level(logging.WARNING, logger=readiness_service.__name__):
        result = await readiness_service.evaluate_readiness(tender_id)

    assert readiness_service.STALE_GRAPH_PROJECTION in _categories(result)
    [line] = _stale_lines(caplog)
    assert line.getMessage().endswith("a projection at this version is running: unknown")
    assert line.projection_running is None


# ----------------------------------------------------------------------
# Idempotent-by-version persistence.
# ----------------------------------------------------------------------


async def test_repeated_evaluation_at_the_same_version_returns_the_same_report():
    _org_id, tender_id = await _org_and_tender("IdempotentVersion")
    await _project(tender_id)

    first = await readiness_service.evaluate_readiness(tender_id)
    second = await readiness_service.evaluate_readiness(tender_id)

    assert first.report_id == second.report_id

    async with UnitOfWork() as uow:
        reports = await uow.session.execute(
            select(ReadinessReport).where(ReadinessReport.tender_id == tender_id)
        )
    assert len(list(reports.scalars().all())) == 1, (
        "must not insert a duplicate report for an unchanged version"
    )


# ----------------------------------------------------------------------
# CodeRabbit review: two races evaluate_readiness previously didn't handle -
# a concurrent insert at the same state_version (real uq_readiness_report_
# version violation, unhandled IntegrityError), and state_version itself
# moving between the read at the top of computation and the persist at the
# end.
# ----------------------------------------------------------------------


async def test_concurrent_identical_generations_end_on_one_report():
    """Two evaluate_readiness calls racing at one version with the same
    content: both reach the upsert, uq_readiness_report_content lets one
    insert through and turns the other into a reuse, and both return the same
    report (plan item 93; before it, the same race was handled by catching
    IntegrityError on the per-version key)."""
    _org_id, tender_id = await _org_and_tender("ConcurrentRace")
    await _project(tender_id)

    first, second = await asyncio.gather(
        readiness_service.evaluate_readiness(tender_id),
        readiness_service.evaluate_readiness(tender_id),
    )

    assert first.report_id == second.report_id
    assert len(await _reports(tender_id)) == 1, "must not leave two rows for the same content"


async def test_state_version_bump_during_computation_triggers_a_retry(monkeypatch):
    """The second race CodeRabbit flagged: state_version is read at the top
    of _evaluate_readiness_once but the report is only persisted at the
    end, after several separate reads. TenderRepository.get is patched to
    bump_state_version on its FIRST invocation only - simulating something
    else mutating the tender while THIS call is still mid-computation - so
    the persist-time re-check (a real read, not mocked) sees a version that
    no longer matches what was captured at the start, returns None, and
    evaluate_readiness's own retry wrapper recomputes fresh. Every
    subsequent call is the real, unpatched method, so the retry converges
    normally.
    """
    from tenderos_backend.db.repositories.tenders import TenderRepository

    _org_id, tender_id = await _org_and_tender("VersionRace")
    await _project(tender_id)

    original_get = TenderRepository.get
    call_count = {"n": 0}

    async def _bump_once_then_normal(self, tender_id_arg):
        tender = await original_get(self, tender_id_arg)
        call_count["n"] += 1
        if call_count["n"] == 1 and tender is not None:
            async with UnitOfWork() as bump_uow:
                await bump_uow.tenders.bump_state_version(tender_id_arg)
                await bump_uow.commit()
        return tender

    monkeypatch.setattr(TenderRepository, "get", _bump_once_then_normal)

    result = await readiness_service.evaluate_readiness(tender_id)

    async with UnitOfWork() as uow:
        current_version = (await uow.tenders.get(tender_id)).state_version
    assert result.tender_state_version == current_version, (
        "the persisted report must reflect the tender's state_version AFTER "
        "the mid-computation bump, proving the retry actually recomputed "
        "against fresh state rather than persisting under a stale version"
    )
    assert call_count["n"] >= 2, "the bump must have actually been triggered mid-computation"


# ----------------------------------------------------------------------
# CodeRabbit review: blockers 1 and 2 used to issue one query PER
# requirement/compliance entry - correctness-equivalent to the batched
# version either way, invisible on this file's other small fixtures, but
# real O(N) cost on a tender with hundreds of real requirements, paid
# twice per check (the manual generate route and the orchestration node
# both call evaluate_readiness). This seeds enough requirements that the
# difference is actually measurable, not just "the same blockers come out
# the other end" (which would pass against the old, unbatched code too).
# ----------------------------------------------------------------------


async def test_batched_compliance_and_evidence_queries_scale_with_requests_not_requirements():
    from sqlalchemy import event
    from tenderos_backend.db.session import engine

    org_id, tender_id = await _org_and_tender("BatchedQueries")
    chunk_id = await _chunk(tender_id)

    requirement_count = 60
    for i in range(requirement_count):
        requirement_id = await _requirement(tender_id, chunk_id, mandatory=True)
        employee_id = await _employee(org_id, f"Evidence Source {i}")
        evidence_id = await _evidence_link(tender_id, employee_id, valid=True)
        await _compliance_entry(
            requirement_id, status="fully_compliant", evidence_ids=[evidence_id]
        )
    await _project(tender_id)

    query_count = {"n": 0}

    def _count(conn, cursor, statement, parameters, context, executemany):
        query_count["n"] += 1

    event.listen(engine.sync_engine, "before_cursor_execute", _count)
    try:
        result = await readiness_service.evaluate_readiness(tender_id)
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", _count)

    assert result.ready is True
    # If blockers 1 and 2 still issued one query per requirement/entry,
    # this alone would be >= 2 * requirement_count (120) queries just for
    # those two checks, on top of every other blocker's own queries. A
    # small, roughly constant count regardless of requirement_count is the
    # actual proof the batching fix works.
    assert query_count["n"] < 30, (
        f"expected a small, roughly constant query count regardless of "
        f"requirement count, got {query_count['n']} for {requirement_count} requirements - "
        "blockers 1 and/or 2 may have regressed back to one query per item"
    )


# ----------------------------------------------------------------------
# Plan item 93: readiness computes on every generate. One report per
# distinct content at a version; a reuse makes its row the newest.
# ----------------------------------------------------------------------


async def _reports(tender_id: uuid.UUID) -> list[ReadinessReport]:
    async with UnitOfWork() as uow:
        result = await uow.session.execute(
            select(ReadinessReport).where(ReadinessReport.tender_id == tender_id)
        )
        return list(result.scalars().all())


def _categories(result: readiness_service.ReadinessResult) -> set[str]:
    return {b["category"] for b in result.blockers}


async def _latest_id(tender_id: uuid.UUID) -> uuid.UUID | None:
    latest = await readiness_service.get_latest_readiness(tender_id)
    return latest.report_id if latest is not None else None


async def test_a_report_made_on_a_stale_graph_is_replaced_after_a_reprojection():
    """The case observed in PR 8: a report generated while the graph was
    stale kept "Graph projection is stale" after a re-projection, which
    moves no version."""
    _org_id, tender_id = await _org_and_tender("StaleThenProjected")
    await _project(tender_id)
    async with UnitOfWork() as uow:
        await uow.tenders.bump_state_version(tender_id)
        await uow.commit()

    stale = await readiness_service.evaluate_readiness(tender_id)
    assert readiness_service.STALE_GRAPH_PROJECTION in _categories(stale)

    await _project(tender_id)
    fresh = await readiness_service.evaluate_readiness(tender_id)

    assert fresh.tender_state_version == stale.tender_state_version
    assert readiness_service.STALE_GRAPH_PROJECTION not in _categories(fresh)
    assert fresh.report_id != stale.report_id
    assert await _latest_id(tender_id) == fresh.report_id


async def test_a_red_team_finding_retired_or_raised_after_a_report_shows_in_the_next():
    """The other case observed in PR 8: red-team findings change without a
    version move, so a stored report kept a retired critical finding (and
    would have missed a new one)."""
    _org_id, tender_id = await _org_and_tender("FindingChanges")
    finding_id = await _redteam_finding(tender_id, severity="critical")
    await _project(tender_id)

    with_finding = await readiness_service.evaluate_readiness(tender_id)
    assert readiness_service.CRITICAL_REDTEAM_FINDING in _categories(with_finding)

    async with UnitOfWork() as uow:
        await uow.redteam.resolve_finding(finding_id, "fixed")
        await uow.commit()
    retired = await readiness_service.evaluate_readiness(tender_id)
    assert readiness_service.CRITICAL_REDTEAM_FINDING not in _categories(retired)
    assert retired.report_id != with_finding.report_id

    await _redteam_finding(tender_id, severity="critical")
    raised = await readiness_service.evaluate_readiness(tender_id)
    assert readiness_service.CRITICAL_REDTEAM_FINDING in _categories(raised)
    assert raised.tender_state_version == with_finding.tender_state_version


async def test_a_pricing_finding_resolved_after_a_report_drops_out_of_the_next():
    _org_id, tender_id = await _org_and_tender("PricingResolved")
    finding_id = await _pricing_finding(tender_id, severity="critical")
    await _project(tender_id)

    before = await readiness_service.evaluate_readiness(tender_id)
    assert readiness_service.UNAPPROVED_REQUIRED_COMMERCIAL_ITEM in _categories(before)

    async with UnitOfWork() as uow:
        await uow.commercial.update_pricing_finding(finding_id, resolved=True)
        await uow.commit()
    after = await readiness_service.evaluate_readiness(tender_id)
    assert readiness_service.UNAPPROVED_REQUIRED_COMMERCIAL_ITEM not in _categories(after)


async def test_content_that_goes_x_y_x_reuses_x_and_makes_it_the_latest():
    """The A-B-A case (user decision): reusing an identical report must also
    make it the newest, or the page and the final gate stay on Y."""
    _org_id, tender_id = await _org_and_tender("ContentABA")
    await _project(tender_id)

    x1 = await readiness_service.evaluate_readiness(tender_id)
    finding_id = await _redteam_finding(tender_id, severity="critical")
    y = await readiness_service.evaluate_readiness(tender_id)
    assert y.report_id != x1.report_id
    assert await _latest_id(tender_id) == y.report_id

    async with UnitOfWork() as uow:
        await uow.redteam.resolve_finding(finding_id, "fixed")
        await uow.commit()
    x2 = await readiness_service.evaluate_readiness(tender_id)

    assert x2.report_id == x1.report_id, "the same content at the same version reuses its row"
    assert await _latest_id(tender_id) == x1.report_id, "and the reused row is now the latest"
    assert len(await _reports(tender_id)) == 2


async def test_two_generates_with_nothing_changed_store_one_content_hash():
    _org_id, tender_id = await _org_and_tender("StableHash")
    await _redteam_finding(tender_id, severity="critical")
    await _project(tender_id)

    first = await readiness_service.evaluate_readiness(tender_id)
    second = await readiness_service.evaluate_readiness(tender_id)

    [report] = await _reports(tender_id)
    assert first.report_id == second.report_id == report.id
    assert report.content_hash == readiness_service.report_content_hash(
        report.ready, report.blockers, report.counts
    )
    assert not report.content_hash.startswith("legacy-")


async def test_a_manual_report_does_not_hide_a_red_team_failure_recorded_later():
    """Before item 93, a manual generate stored first made the readiness
    node's later call at the same version return that report, without the
    red-team failure. Since items 94 and 96 the failure is a recorded pass,
    not a parameter: a pass that fails after a manual report changes the
    content at the same version, so the next generate stores a new report,
    and its id is the one final_gate_node reads."""
    _org_id, tender_id = await _org_and_tender("FailureAfterManual")
    await graph_service.project_tender(tender_id)

    manual = await readiness_service.evaluate_readiness(tender_id)
    async with UnitOfWork() as uow:
        await uow.redteam.record_pass(tender_id, outcome="failed", error_code="LLMTimeoutError")
        await uow.commit()
    node = await readiness_service.evaluate_readiness(tender_id)

    def _incomplete(result: readiness_service.ReadinessResult) -> list[str | None]:
        return reasons(result, readiness_service.RED_TEAM_REVIEW_INCOMPLETE)

    assert _incomplete(manual) == ["never_run"]
    assert _incomplete(node) == ["last_pass_failed"]
    assert node.tender_state_version == manual.tender_state_version
    assert node.report_id != manual.report_id
    stored = await readiness_service.get_report(node.report_id)
    assert stored is not None
    assert _incomplete(stored) == _incomplete(node)


# ----------------------------------------------------------------------
# Plan item 85, folded into 93: the freshness read retries a TransientError
# only, and a "could not be verified" report no longer outlives an outage.
# ----------------------------------------------------------------------


def _outdated() -> Exception:
    error = Neo4jError._hydrate_neo4j(
        code="Neo.TransientError.Transaction.Outdated", message="outdated"
    )
    assert isinstance(error, TransientError)
    return error


def _scripted_freshness(
    monkeypatch: pytest.MonkeyPatch, outcomes: list[Exception | None]
) -> list[int]:
    """graph_service.check_freshness answers from `outcomes` in order (an
    exception raised, or None for the real check), then the real check."""
    real = graph_service.check_freshness
    calls: list[int] = []

    async def _check(tender_id, session):
        calls.append(1)
        outcome = outcomes.pop(0) if outcomes else None
        if outcome is not None:
            raise outcome
        return await real(tender_id, session)

    async def _no_pause(_seconds: float) -> None:
        return None

    monkeypatch.setattr(graph_service, "check_freshness", _check)
    monkeypatch.setattr(graph_service.asyncio, "sleep", _no_pause)
    return calls


# The stale-links blocker's reason when the graph store did not answer
# ("behind" is the other: it answered, and the links are behind the bid).
_COULD_NOT_VERIFY = "unreachable"


def _messages(result: readiness_service.ReadinessResult) -> set[str | None]:
    return set(reasons(result, readiness_service.STALE_GRAPH_PROJECTION))


async def test_a_transient_error_on_the_freshness_read_is_retried(monkeypatch):
    _org_id, tender_id = await _org_and_tender("FreshnessTransient")
    await _project(tender_id)
    calls = _scripted_freshness(monkeypatch, [_outdated()])

    result = await readiness_service.evaluate_readiness(tender_id)

    assert len(calls) == 2
    assert readiness_service.STALE_GRAPH_PROJECTION not in _categories(result)


async def test_an_outage_is_not_retried_and_its_blocker_does_not_outlive_it(monkeypatch):
    _org_id, tender_id = await _org_and_tender("FreshnessOutage")
    await _project(tender_id)
    calls = _scripted_freshness(monkeypatch, [ServiceUnavailable("Neo4j is down")])

    during = await readiness_service.evaluate_readiness(tender_id)
    assert len(calls) == 1, "an outage must fail fast, not be retried"
    assert _COULD_NOT_VERIFY in _messages(during)

    after = await readiness_service.evaluate_readiness(tender_id)
    assert _COULD_NOT_VERIFY not in _messages(after)
    assert after.report_id != during.report_id
    assert await _latest_id(tender_id) == after.report_id
