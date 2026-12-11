"""PR 59 (decision 16, D15): a step reads its run before each paid item and
stops once the run has ended.

For each of the five steps, the run is cancelled (the real
cancel_workflow_run) from inside the step's run check, just before one item,
then the real check runs. Each test pins:

- the items before the cancel were paid for, and none after it;
- the node returns {"run_ended": True} and nothing else (the routers after
  each step end the graph on it: tests/unit/test_send_back_topology.py);
- the run keeps its cancelled status, its task is "skipped" (the cancel
  skipped it; the step writes no task status of its own), and no gate row
  exists for the run.

The cancel happens inside the check rather than from a second task so that
"between two items" is exact, not timed. The check is patched in the node's
module, which is where the nodes look it up. Real nodes, FakeLLMClient, real
Postgres and the real ingestion job. Helpers copied from the send-back tests
of each step (this codebase's convention). Every value is fake.
"""

import io
import uuid
from pathlib import Path

import docx
import pytest
from drafting_answers import narrative_answer
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.commercial import FindingExplanation
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.agents.schemas.proposal import ProposalSectionAnswer
from tenderos_backend.agents.schemas.requirements import (
    ExtractedRequirement,
    ExtractionOutput,
    VerificationOutput,
)
from tenderos_backend.agents.schemas.talent import (
    CandidateScoring,
    ExtractedRole,
    RoleExtractionOutput,
)
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import document_service, workflow_service
from tenderos_backend.orchestration.nodes import (
    commercial,
    compliance,
    proposal,
    requirement_extraction,
    talent,
)
from tenderos_backend.orchestration.nodes.commercial import commercial_analysis_node
from tenderos_backend.orchestration.nodes.compliance import compliance_analysis_node
from tenderos_backend.orchestration.nodes.proposal import proposal_drafting_node
from tenderos_backend.orchestration.nodes.requirement_extraction import (
    requirement_extraction_node,
)
from tenderos_backend.orchestration.nodes.talent import talent_analysis_node
from tenderos_worker.jobs.ingestion import parse_and_embed_document

pytestmark = pytest.mark.asyncio

_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
FIXTURES_DIR = Path(__file__).resolve().parent.parent.parent / "data" / "synthetic" / "tender_a"


async def _bid() -> tuple[uuid.UUID, uuid.UUID]:
    async with get_session() as session:
        org = Organization(name=f"Run Check {uuid.uuid4().hex[:8]}")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="Run Check Tender")
        session.add(tender)
        await session.flush()
        await session.commit()
        return org.id, tender.id


async def _upload_docx(org_id: uuid.UUID, tender_id: uuid.UUID, filename: str, text: str) -> None:
    document = docx.Document()
    document.add_paragraph(text)
    buf = io.BytesIO()
    document.save(buf)
    row, _ = await document_service.create_document(
        tender_id=tender_id,
        organization_id=org_id,
        actor_user_id=uuid.uuid4(),
        filename=filename,
        content=buf.getvalue(),
        mime_type=_DOCX,
    )
    await parse_and_embed_document(str(row.id))


async def _upload_workbook(org_id: uuid.UUID, tender_id: uuid.UUID, filename: str) -> None:
    await document_service.create_document(
        tender_id=tender_id,
        organization_id=org_id,
        actor_user_id=uuid.uuid4(),
        filename=filename,
        content=(FIXTURES_DIR / filename).read_bytes(),
        mime_type=_XLSX,
    )


def _state(org_id: uuid.UUID, tender_id: uuid.UUID, run_id: uuid.UUID) -> dict:
    return {
        "tender_id": str(tender_id),
        "organization_id": str(org_id),
        "workflow_run_id": str(run_id),
        "langgraph_thread_id": str(run_id),
        "status": "running_specialists",
        "plan_version": 0,
        "active_gate_id": None,
        "revision_count": 0,
        "max_revisions": 2,
        "retry_budget_remaining": 10,
        "dispatch_task_ids": [],
        "completed_task_ids": [],
        "failed_task_ids": [],
        "unverified_requirement_ids": [],
        "open_critical_finding_ids": [],
        "changed_knowledge_item_ids": [],
        "readiness_report_id": None,
        "graph_projection_version": None,
        "degraded_stages": [],
    }


async def _run(tender_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=tender_id, prompt_bundle_version="test", model_config={}
        )
        await uow.commit()
        return run.id


async def _task(run_id: uuid.UUID, task_type: str, agent: str) -> uuid.UUID:
    async with UnitOfWork() as uow:
        task = await uow.workflow.create_task(
            workflow_run_id=run_id,
            task_key=f"{task_type}:{run_id}",
            task_type=task_type,
            assigned_agent=agent,
            priority=5,
            input_refs={},
        )
        await uow.commit()
        return task.id


def _cancel_at_check(
    monkeypatch, module, org_id: uuid.UUID, run_id: uuid.UUID, at: int
) -> list[uuid.UUID]:
    """Replace the run check the node `module` calls: on its `at`-th call
    the run is cancelled first, then the real check runs. Returns the list
    of calls so far."""
    real = workflow_service.raise_if_run_ended
    calls: list[uuid.UUID] = []

    async def check(checked_run_id: uuid.UUID) -> None:
        calls.append(checked_run_id)
        if len(calls) == at:
            await workflow_service.cancel_workflow_run(run_id, org_id, uuid.uuid4())
        await real(checked_run_id)

    monkeypatch.setattr(module, "raise_if_run_ended", check)
    return calls


def _paid(client: FakeLLMClient, agent: str) -> int:
    return sum(1 for call in client.calls if call["agent_name"] == agent)


async def _assert_ended(run_id: uuid.UUID, task_key: str, result: dict) -> None:
    assert result == {"run_ended": True}
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
        task = await uow.workflow.get_task_by_key(run_id, task_key)
        gates = await uow.gates.list_for_run(run_id)
    assert run is not None and run.status == "cancelled"
    assert task is not None and task.status == "skipped"
    assert gates == []


def _requirement(text: str, mandatory: bool) -> ExtractedRequirement:
    return ExtractedRequirement(
        requirement_text=text,
        category="eligibility",
        mandatory=mandatory,
        source_chunk_ref="chunk_1",
        confidence=0.9,
    )


def _verdict() -> VerificationOutput:
    return VerificationOutput(
        mandatory_language_supported=True,
        reasoning_summary="Stated.",
        supported_by_source=True,
        verification_confidence=0.9,
    )


async def test_extraction_stops_before_its_next_batch(monkeypatch):
    org_id, tender_id = await _bid()
    # Two documents: two batches (a document is a batch boundary).
    await _upload_docx(org_id, tender_id, "a.docx", "Bidders may attach a brochure.")
    await _upload_docx(org_id, tender_id, "b.docx", "Bidders may attach a case study.")
    run_id = await _run(tender_id)
    client = FakeLLMClient()
    client.set_fallback(
        "requirement_extraction",
        ExtractionOutput,
        ExtractionOutput(requirements=[_requirement("Bidders may attach a brochure.", False)]),
    )
    monkeypatch.setattr(requirement_extraction, "_build_llm_client", lambda _org: client)
    calls = _cancel_at_check(monkeypatch, requirement_extraction, org_id, run_id, at=2)

    result = await requirement_extraction_node(_state(org_id, tender_id, run_id))

    assert len(calls) == 2 and _paid(client, "requirement_extraction") == 1
    await _assert_ended(run_id, f"requirement_extraction:{run_id}", result)
    async with UnitOfWork() as uow:
        # Nothing persisted: the pass stopped before its results were stored.
        assert await uow.requirements.list_for_tender(tender_id) == []


async def test_extraction_stops_before_its_next_verification(monkeypatch):
    org_id, tender_id = await _bid()
    await _upload_docx(org_id, tender_id, "rfp.docx", "Bidders must hold ISO 27001.")
    run_id = await _run(tender_id)
    client = FakeLLMClient()
    client.set_fallback(
        "requirement_extraction",
        ExtractionOutput,
        ExtractionOutput(
            requirements=[
                _requirement("Bidders must hold ISO 27001.", True),
                _requirement("Bidders must hold Cyber Essentials Plus.", True),
            ]
        ),
    )
    client.set_fallback("requirement_verification", VerificationOutput, _verdict())
    monkeypatch.setattr(requirement_extraction, "_build_llm_client", lambda _org: client)
    # Check 1 is the one batch, check 2 the first verification, check 3 the second.
    calls = _cancel_at_check(monkeypatch, requirement_extraction, org_id, run_id, at=3)

    result = await requirement_extraction_node(_state(org_id, tender_id, run_id))

    assert len(calls) == 3
    assert _paid(client, "requirement_extraction") == 1
    assert _paid(client, "requirement_verification") == 1
    await _assert_ended(run_id, f"requirement_extraction:{run_id}", result)


async def test_compliance_stops_before_its_next_requirement(monkeypatch):
    org_id, tender_id = await _bid()
    await _upload_docx(org_id, tender_id, "rfp.docx", "Bidders must hold ISO 27001.")
    run_id = await _run(tender_id)
    async with UnitOfWork() as uow:
        for code, text in (("REQ-1", "Bidders must hold ISO 27001."), ("REQ-2", "Must be ISO.")):
            chunks = await uow.documents.list_chunks_for_tender(tender_id)
            await uow.requirements.create(
                tender_id=tender_id,
                display_code=code,
                requirement_text=text,
                normalized_text=text.lower(),
                category="eligibility",
                mandatory=True,
                source_chunk_id=chunks[0].id,
                content_fingerprint=str(uuid.uuid4()),
            )
        await uow.commit()
    task_id = await _task(run_id, "compliance_analysis", "evidence_compliance")
    client = FakeLLMClient()
    client.set_fallback(
        "compliance_proposal",
        ComplianceProposal,
        ComplianceProposal(status="non_compliant", confidence=0.8, reasoning_summary="Fake."),
    )
    monkeypatch.setattr(compliance, "_build_llm_client", lambda _org: client)
    calls = _cancel_at_check(monkeypatch, compliance, org_id, run_id, at=2)

    result = await compliance_analysis_node(
        {**_state(org_id, tender_id, run_id), "task_id": str(task_id)}
    )

    assert len(calls) == 2 and _paid(client, "compliance_proposal") == 1
    await _assert_ended(run_id, f"compliance_analysis:{run_id}", result)


async def test_talent_stops_before_its_next_pair(monkeypatch):
    org_id, tender_id = await _bid()
    await _upload_docx(org_id, tender_id, "rfp.docx", "Assign a dedicated Project Manager.")
    async with UnitOfWork() as uow:
        chunks = await uow.documents.list_chunks_for_tender(tender_id)
        await uow.requirements.create(
            tender_id=tender_id,
            display_code="REQ-STAFF-1",
            requirement_text="Assign a dedicated Project Manager.",
            normalized_text="assign a dedicated project manager.",
            category="staffing",
            mandatory=True,
            source_chunk_id=chunks[0].id,
            content_fingerprint=str(uuid.uuid4()),
        )
        for name in ("Casey Candidate", "Robin Candidate"):
            _item, employee = await uow.knowledge.create_employee(
                organization_id=org_id,
                name=name,
                content_fingerprint=str(uuid.uuid4()),
                title=name,
            )
            await uow.knowledge.update_employee(
                employee.knowledge_item_id,
                eligible_for_bid=True,
                profile_review_status="verified",
                availability_status="available",
            )
        await uow.commit()
    run_id = await _run(tender_id)
    task_id = await _task(run_id, "talent_analysis", "talent")
    client = FakeLLMClient()
    client.set_fallback(
        "role_extraction",
        RoleExtractionOutput,
        RoleExtractionOutput(
            roles=[ExtractedRole(role_name="Project Manager", source_requirement_refs=["req_1"])]
        ),
    )
    client.set_fallback(
        "talent_scoring", CandidateScoring, CandidateScoring(score=0.5, strengths=[], gaps=[])
    )
    monkeypatch.setattr(talent, "_build_llm_client", lambda _org: client)
    calls = _cancel_at_check(monkeypatch, talent, org_id, run_id, at=2)

    result = await talent_analysis_node(
        {**_state(org_id, tender_id, run_id), "task_id": str(task_id)}
    )

    assert len(calls) == 2 and _paid(client, "talent_scoring") == 1
    await _assert_ended(run_id, f"talent_analysis:{run_id}", result)


async def test_pricing_stops_before_its_next_explanation(monkeypatch):
    org_id, tender_id = await _bid()
    await _upload_workbook(org_id, tender_id, "pricing_schedule_1.xlsx")
    await _upload_workbook(org_id, tender_id, "pricing_schedule_2.xlsx")
    run_id = await _run(tender_id)
    task_id = await _task(run_id, "commercial_validation", "commercial")
    client = FakeLLMClient()
    client.set_fallback(
        "commercial_explanation",
        FindingExplanation,
        FindingExplanation(severity="major", explanation="Fake."),
    )
    monkeypatch.setattr(commercial, "_build_llm_client", lambda _org: client)
    calls = _cancel_at_check(monkeypatch, commercial, org_id, run_id, at=2)

    result = await commercial_analysis_node(
        {**_state(org_id, tender_id, run_id), "task_id": str(task_id)}
    )

    assert len(calls) == 2 and _paid(client, "commercial_explanation") == 1
    await _assert_ended(run_id, f"commercial_validation:{run_id}", result)
    async with UnitOfWork() as uow:
        assert len(await uow.commercial.list_pricing_findings_for_tender(tender_id)) == 1


async def test_drafting_stops_before_its_next_section(monkeypatch):
    """A bid with no approved facts drafts one section (Company Overview is
    always on), so the cancel comes before the first check: no call at all.
    Drafting has no task row, so only the return, the run and the gates are
    checked."""
    org_id, tender_id = await _bid()
    run_id = await _run(tender_id)
    client = FakeLLMClient()
    client.set_fallback("proposal_drafting", ProposalSectionAnswer, narrative_answer("Fake."))
    monkeypatch.setattr(proposal, "_build_llm_client", lambda _org: client)
    calls = _cancel_at_check(monkeypatch, proposal, org_id, run_id, at=1)

    result = await proposal_drafting_node(_state(org_id, tender_id, run_id))

    assert result == {"run_ended": True}
    assert len(calls) == 1 and _paid(client, "proposal_drafting") == 0
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
        gates = await uow.gates.list_for_run(run_id)
        sections = await uow.proposal.list_proposal_sections_for_tender(tender_id)
    assert run is not None and run.status == "cancelled"
    assert gates == [] and sections == []
