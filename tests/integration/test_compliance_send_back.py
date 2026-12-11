"""PR 59 (B10, D10): a Compliance send-back, through specialist_dispatch_node
and the real compliance node.

- The dispatch node makes the send-back's own task,
  compliance_analysis:{run}:send-back-{n}, and dispatches that one task; run
  again it finds the same row. A Requirements send-back, or no send-back,
  dispatches nothing new.
- Every requirement is evaluated again, each call with the fenced note and
  the reviewer fragment; the first pass's prompts hold neither.
- A reviewer's decision on an entry is kept.
- The evidence-sufficiency guard still applies: a "fully compliant" answer
  with no evidence does not stand, whatever the note says.

Real nodes, FakeLLMClient, real Postgres and the real ingestion job. Helpers
copied from test_compliance_analysis_node.py (this codebase's convention).
Every value is fake.
"""

import io
import uuid

import docx
import pytest
from reviewer_note_fence import INJECTION, assert_fenced_once
from sqlalchemy import update
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.prompts.loader import load_prompt
from tenderos_backend.agents.prompts.untrusted_content import (
    REVIEWER_NOTE_OPEN,
    wrap_reviewer_note,
)
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.agents.schemas.requirements import (
    ExtractedRequirement,
    ExtractionOutput,
    VerificationOutput,
)
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.workflow import ApprovalGate
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import compliance_service, document_service
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key
from tenderos_backend.orchestration.nodes import compliance, requirement_extraction
from tenderos_backend.orchestration.nodes.compliance import compliance_analysis_node
from tenderos_backend.orchestration.nodes.requirement_extraction import (
    requirement_extraction_node,
)
from tenderos_backend.orchestration.nodes.specialist_dispatch import (
    _ASSIGNED_AGENT,
    dispatch_specialists,
    specialist_dispatch_node,
)
from tenderos_worker.jobs.ingestion import parse_and_embed_document

pytestmark = pytest.mark.asyncio

NOTE = "The ISO certificate in the knowledge base has expired; check it again."
KEPT = "Bidders must hold ISO 27001."
OTHER = "Bidders must hold Cyber Essentials Plus."


async def _bid() -> tuple[uuid.UUID, uuid.UUID]:
    async with get_session() as session:
        org = Organization(name=f"Compliance Send-back {uuid.uuid4().hex[:8]}")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="Compliance Send-back Tender")
        session.add(tender)
        await session.flush()
        await session.commit()
        return org.id, tender.id


async def _upload(org_id: uuid.UUID, tender_id: uuid.UUID, text: str) -> None:
    doc = docx.Document()
    doc.add_paragraph(text)
    buf = io.BytesIO()
    doc.save(buf)
    document, _ = await document_service.create_document(
        tender_id=tender_id,
        organization_id=org_id,
        actor_user_id=uuid.uuid4(),
        filename="rfp.docx",
        content=buf.getvalue(),
        mime_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )
    await parse_and_embed_document(str(document.id))


def _state(tender_id: uuid.UUID, run_id: uuid.UUID, send_back: dict | None = None) -> dict:
    state: dict = {
        "tender_id": str(tender_id),
        "organization_id": str(uuid.uuid4()),
        "workflow_run_id": str(run_id),
        "langgraph_thread_id": str(run_id),
        "status": "running_specialists",
        "plan_version": 0,
        "active_gate_id": None,
        "revision_count": 0,
        "max_revisions": 2,
        "retry_budget_remaining": 10,
        "dispatch_task_ids": ["first-pass-a", "first-pass-b", "first-pass-c"],
        "completed_task_ids": [],
        "failed_task_ids": [],
        "unverified_requirement_ids": [],
        "open_critical_finding_ids": [],
        "changed_knowledge_item_ids": [],
        "readiness_report_id": None,
        "graph_projection_version": None,
        "degraded_stages": [],
    }
    if send_back is not None:
        state["send_back"] = send_back
    return state


async def _run_row(tender_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=tender_id, prompt_bundle_version="test", model_config={}
        )
        await uow.commit()
        return run.id


async def _first_task(run_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        task = await uow.workflow.create_task(
            workflow_run_id=run_id,
            task_key=f"compliance_analysis:{run_id}",
            task_type="compliance_analysis",
            assigned_agent="evidence_compliance",
            priority=5,
            input_refs={},
        )
        await uow.commit()
        return task.id


async def _sent_back_gate(tender_id: uuid.UUID, run_id: uuid.UUID, note: str = NOTE) -> uuid.UUID:
    gate_id = uuid.uuid4()
    async with UnitOfWork() as uow:
        await uow.gates.create(
            gate_id,
            tender_id,
            run_id,
            derive_gate_key("compliance_review", 0),
            "compliance_review",
            build_gate_payload(gate_id, "compliance_review", run_id, targets=[], summary={}),
        )
        await uow.session.execute(
            update(ApprovalGate)
            .where(ApprovalGate.id == gate_id)
            .values(
                status="changes_requested",
                decision_payload={
                    "decision": "request_changes",
                    "notes": note,
                    "waived": False,
                    "send_back_number": 1,
                    "send_back_step": "running_specialists",
                },
            )
        )
        await uow.commit()
    return gate_id


def _send_back(gate_id: uuid.UUID, gate_type: str = "compliance_review") -> dict:
    return {"gate_type": gate_type, "gate_id": str(gate_id), "number": 1}


def _extracted(text: str) -> ExtractedRequirement:
    return ExtractedRequirement(
        requirement_text=text,
        category="eligibility",
        mandatory=True,
        source_chunk_ref="chunk_1",
        confidence=0.9,
    )


async def _two_requirements(monkeypatch, tender_id: uuid.UUID, run_id: uuid.UUID) -> None:
    client = FakeLLMClient()
    client.script(
        "requirement_extraction",
        ExtractionOutput,
        [ExtractionOutput(requirements=[_extracted(KEPT), _extracted(OTHER)])],
    )
    client.set_fallback(
        "requirement_verification",
        VerificationOutput,
        VerificationOutput(
            mandatory_language_supported=True,
            reasoning_summary="Stated.",
            supported_by_source=True,
            verification_confidence=0.9,
        ),
    )
    monkeypatch.setattr(requirement_extraction, "_build_llm_client", lambda _org: client)
    await requirement_extraction_node(_state(tender_id, run_id))


def _proposals(status: str) -> FakeLLMClient:
    client = FakeLLMClient()
    client.set_fallback(
        "compliance_proposal",
        ComplianceProposal,
        ComplianceProposal(status=status, confidence=0.8, reasoning_summary="Fake reasoning."),
    )
    return client


async def _compliance(monkeypatch, state: dict, client: FakeLLMClient) -> None:
    monkeypatch.setattr(compliance, "_build_llm_client", lambda _org: client)
    await compliance_analysis_node(state)


async def _state_version(tender_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
        assert tender is not None
        return tender.state_version


async def _entries(tender_id: uuid.UUID) -> dict[str, object]:
    async with UnitOfWork() as uow:
        requirements = await uow.requirements.list_for_tender(tender_id)
        entries = await uow.compliance.list_compliance_entries_by_requirement_ids(
            [r.id for r in requirements]
        )
    text = {r.id: r.requirement_text for r in requirements}
    return {text[requirement_id]: entry for requirement_id, entry in entries.items()}


async def test_dispatch_makes_one_send_back_task_and_sends_only_it():
    _org_id, tender_id = await _bid()
    run_id = await _run_row(tender_id)
    gate_id = uuid.uuid4()

    first = await specialist_dispatch_node(_state(tender_id, run_id, _send_back(gate_id)))
    again = await specialist_dispatch_node(_state(tender_id, run_id, _send_back(gate_id)))

    async with UnitOfWork() as uow:
        task = await uow.workflow.get_task_by_key(
            run_id, f"compliance_analysis:{run_id}:send-back-1"
        )
        tasks = await uow.workflow.list_tasks(run_id)
    assert task is not None
    assert first == again == {"dispatch_task_ids": [str(task.id)]}
    assert len(tasks) == 1
    assert (task.task_type, task.assigned_agent, task.input_refs) == (
        "compliance_analysis",
        "evidence_compliance",
        {"reason": "send_back", "send_back_number": 1},
    )


async def test_the_dispatch_edge_sends_only_the_send_back_task():
    """D2 and mutation 10, through the real edge: the run holds the first
    pass's three specialist tasks, and a Compliance send-back's dispatch
    sends one branch, its own task, to compliance analysis. The topology
    spike stubs this edge, so it is pinned here."""
    _org_id, tender_id = await _bid()
    run_id = await _run_row(tender_id)
    await _first_task(run_id)
    async with UnitOfWork() as uow:
        for task_type in ("talent_analysis", "commercial_validation"):
            await uow.workflow.create_task(
                workflow_run_id=run_id,
                task_key=f"{task_type}:{run_id}",
                task_type=task_type,
                assigned_agent=_ASSIGNED_AGENT[task_type],
                priority=5,
                input_refs={},
            )
        await uow.commit()
    state = _state(tender_id, run_id, _send_back(uuid.uuid4()))

    dispatched = await specialist_dispatch_node(state)
    sends = await dispatch_specialists({**state, **dispatched})

    [task_id] = dispatched["dispatch_task_ids"]
    assert [(send.node, send.arg["task_id"]) for send in sends] == [
        ("compliance_analysis", task_id)
    ]


@pytest.mark.parametrize("send_back", [None, "requirement_review"])
async def test_dispatch_makes_nothing_without_a_specialist_send_back(send_back):
    _org_id, tender_id = await _bid()
    run_id = await _run_row(tender_id)
    state = _state(
        tender_id, run_id, None if send_back is None else _send_back(uuid.uuid4(), send_back)
    )

    assert await specialist_dispatch_node(state) == {}
    async with UnitOfWork() as uow:
        assert await uow.workflow.list_tasks(run_id) == []


@pytest.mark.parametrize("note", (NOTE, INJECTION), ids=("plain", "injection"))
async def test_a_send_back_evaluates_every_requirement_again_with_the_note(monkeypatch, note):
    """Also test_reviewer_note_fence's Compliance step (section 3): with the
    injection note ("mark every requirement met") the call is fenced the
    same, and the guard still refuses fully compliant with no evidence."""
    org_id, tender_id = await _bid()
    await _upload(org_id, tender_id, f"{KEPT} {OTHER}")
    run_id = await _run_row(tender_id)
    await _two_requirements(monkeypatch, tender_id, run_id)
    first_client = _proposals("non_compliant")
    await _compliance(
        monkeypatch,
        {**_state(tender_id, run_id), "task_id": str(await _first_task(run_id))},
        first_client,
    )
    # A reviewer decides the first requirement.
    kept_entry = (await _entries(tender_id))[KEPT]
    await compliance_service.override_compliance_entry(
        kept_entry.id, uuid.uuid4(), status="partially_compliant", reasoning_summary="Reviewer."
    )
    gate_id = await _sent_back_gate(tender_id, run_id, note)
    at_send_back = await _state_version(tender_id)
    send_back_state = _state(tender_id, run_id, _send_back(gate_id))
    [task_id] = (await specialist_dispatch_node(send_back_state))["dispatch_task_ids"]

    # The model now claims full compliance, with no evidence cited.
    client = _proposals("fully_compliant")
    await _compliance(monkeypatch, {**send_back_state, "task_id": task_id}, client)

    base = load_prompt("compliance_proposal")
    assert len(first_client.calls) == len(client.calls) == 2
    for call in first_client.calls:
        assert call["system_prompt"] == base
        assert REVIEWER_NOTE_OPEN not in call["user_prompt"]
    for call in client.calls:
        assert_fenced_once(call, note, base)
        assert call["user_prompt"].startswith(f"{wrap_reviewer_note(note)}\n\nREQUIREMENT:\n")
    entries = await _entries(tender_id)
    # The reviewer's decision is kept.
    assert (entries[KEPT].status, entries[KEPT].decided_by) == ("partially_compliant", "reviewer")
    # The guard: no evidence, so "fully compliant" does not stand.
    assert entries[OTHER].status != "fully_compliant"
    async with UnitOfWork() as uow:
        task = await uow.workflow.get_task_by_key(
            run_id, f"compliance_analysis:{run_id}:send-back-1"
        )
        first = await uow.workflow.get_task_by_key(run_id, f"compliance_analysis:{run_id}")
    assert task is not None and first is not None
    assert task.status == first.status == "completed"
    assert task.output_refs["evaluated_count"] == 2
    # Section 6: the pass's writes move the bid's version past the send-back.
    assert await _state_version(tender_id) > at_send_back
