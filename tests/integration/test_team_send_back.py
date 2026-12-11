"""PR 59 (B10, D11): a Team send-back, through specialist_dispatch_node and
the real talent node.

- Roles are extracted again without the note: the role-extraction call's
  system and user prompts are the first pass's, byte for byte (so its cache
  key is too).
- Every candidate is scored again, with the fenced note and the reviewer
  fragment; the first pass's scoring prompt holds neither.
- A person's selection is kept, and the score takes the new answer.
- The pass runs as its own task, talent_analysis:{run}:send-back-{n}.

Real nodes, FakeLLMClient, real Postgres and the real ingestion job. Helpers
copied from test_talent_analysis_node.py (this codebase's convention). Every
value is fake.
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
from tenderos_backend.agents.schemas.talent import (
    CandidateScoring,
    ExtractedRole,
    RoleExtractionOutput,
    TalentStrength,
)
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.workflow import ApprovalGate
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import document_service, talent_service
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key
from tenderos_backend.orchestration.nodes import talent
from tenderos_backend.orchestration.nodes.specialist_dispatch import specialist_dispatch_node
from tenderos_backend.orchestration.nodes.talent import talent_analysis_node
from tenderos_worker.jobs.ingestion import parse_and_embed_document

pytestmark = pytest.mark.asyncio

NOTE = "Score the candidates again against the clearance the role needs."


async def _bid() -> tuple[uuid.UUID, uuid.UUID]:
    async with get_session() as session:
        org = Organization(name=f"Team Send-back {uuid.uuid4().hex[:8]}")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="Team Send-back Tender")
        session.add(tender)
        await session.flush()
        await session.commit()
        return org.id, tender.id


async def _staffing_requirement(org_id: uuid.UUID, tender_id: uuid.UUID) -> None:
    doc = docx.Document()
    doc.add_paragraph("The bidder must assign a dedicated Project Manager.")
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
    async with UnitOfWork() as uow:
        chunks = await uow.documents.list_chunks_for_document(document.id)
        await uow.requirements.create(
            tender_id=tender_id,
            display_code="REQ-STAFF-1",
            requirement_text="The bidder must assign a dedicated Project Manager.",
            normalized_text="the bidder must assign a dedicated project manager",
            category="staffing",
            mandatory=True,
            source_chunk_id=chunks[0].id,
            content_fingerprint=str(uuid.uuid4()),
        )
        await uow.commit()


async def _candidate(org_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        knowledge_item, employee = await uow.knowledge.create_employee(
            organization_id=org_id,
            name="Casey Candidate",
            content_fingerprint=str(uuid.uuid4()),
            title="Casey Candidate",
        )
        await uow.knowledge.update_employee(
            employee.knowledge_item_id,
            eligible_for_bid=True,
            profile_review_status="verified",
            availability_status="available",
        )
        await uow.commit()
        return knowledge_item.id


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


async def _run_and_first_task(tender_id: uuid.UUID) -> tuple[uuid.UUID, uuid.UUID]:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=tender_id, prompt_bundle_version="test", model_config={}
        )
        task = await uow.workflow.create_task(
            workflow_run_id=run.id,
            task_key=f"talent_analysis:{run.id}",
            task_type="talent_analysis",
            assigned_agent="talent",
            priority=5,
            input_refs={},
        )
        await uow.commit()
        return run.id, task.id


async def _sent_back_gate(tender_id: uuid.UUID, run_id: uuid.UUID, note: str) -> uuid.UUID:
    gate_id = uuid.uuid4()
    async with UnitOfWork() as uow:
        await uow.gates.create(
            gate_id,
            tender_id,
            run_id,
            derive_gate_key("resource_selection", 0),
            "resource_selection",
            build_gate_payload(gate_id, "resource_selection", run_id, targets=[], summary={}),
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


async def _state_version(tender_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
        assert tender is not None
        return tender.state_version


def _client(score: float) -> FakeLLMClient:
    client = FakeLLMClient()
    client.set_fallback(
        "role_extraction",
        RoleExtractionOutput,
        RoleExtractionOutput(
            roles=[
                ExtractedRole(
                    role_name="Project Manager",
                    required_skills=["Stakeholder management"],
                    source_requirement_refs=["req_1"],
                )
            ]
        ),
    )
    client.set_fallback(
        "talent_scoring",
        CandidateScoring,
        CandidateScoring(
            score=score,
            strengths=[TalentStrength(criterion="PM experience", evidence_ref="evidence_1")],
            gaps=[],
        ),
    )
    return client


def _calls(client: FakeLLMClient, agent: str) -> list[dict]:
    return [call for call in client.calls if call["agent_name"] == agent]


@pytest.mark.parametrize("note", (NOTE, INJECTION), ids=("plain", "injection"))
async def test_a_team_send_back_scores_with_the_note_and_keeps_roles_and_selection(
    monkeypatch, note
):
    """Also test_reviewer_note_fence's Team step (section 3)."""
    org_id, tender_id = await _bid()
    await _staffing_requirement(org_id, tender_id)
    await _candidate(org_id)
    run_id, first_task = await _run_and_first_task(tender_id)
    first_client = _client(0.75)
    monkeypatch.setattr(talent, "_build_llm_client", lambda _org: first_client)
    await talent_analysis_node({**_state(org_id, tender_id, run_id), "task_id": str(first_task)})
    async with UnitOfWork() as uow:
        [role] = await uow.talent.list_role_requirements_for_tender(tender_id)
        [match] = await uow.talent.list_role_matches_for_role(role.id)
    await talent_service.select_candidate(match.id, uuid.uuid4())
    gate_id = await _sent_back_gate(tender_id, run_id, note)
    at_send_back = await _state_version(tender_id)
    state = {
        **_state(org_id, tender_id, run_id),
        "send_back": {"gate_type": "resource_selection", "gate_id": str(gate_id), "number": 1},
    }
    [task_id] = (await specialist_dispatch_node(state))["dispatch_task_ids"]

    client = _client(0.4)
    monkeypatch.setattr(talent, "_build_llm_client", lambda _org: client)
    result = await talent_analysis_node({**state, "task_id": task_id})

    assert result == {"completed_task_ids": [task_id]}
    # Roles: the first pass's prompts exactly, no note.
    [first_roles] = _calls(first_client, "role_extraction")
    [roles_again] = _calls(client, "role_extraction")
    assert (roles_again["system_prompt"], roles_again["user_prompt"]) == (
        first_roles["system_prompt"],
        first_roles["user_prompt"],
    )
    assert REVIEWER_NOTE_OPEN not in roles_again["user_prompt"]
    # Scoring: the note, fenced, and the fragment.
    base = load_prompt("talent_scoring")
    [first_score] = _calls(first_client, "talent_scoring")
    [score] = _calls(client, "talent_scoring")
    assert first_score["system_prompt"] == base
    assert REVIEWER_NOTE_OPEN not in first_score["user_prompt"]
    assert_fenced_once(score, note, base)
    assert score["user_prompt"] == f"{wrap_reviewer_note(note)}\n\n{first_score['user_prompt']}"
    # The selection is kept; the score is the new answer.
    async with UnitOfWork() as uow:
        [match_after] = await uow.talent.list_role_matches_for_role(role.id)
        task = await uow.workflow.get_task_by_key(run_id, f"talent_analysis:{run_id}:send-back-1")
    assert match_after.id == match.id
    assert match_after.human_selected is True
    assert match_after.score == pytest.approx(0.4)
    assert task is not None and str(task.id) == task_id and task.status == "completed"
    # Section 6, as the code is (design call (l), open for Stop 2): the
    # version moves on what the graph projects (plan item 95). A new score
    # is not projected, and the strength cites the evidence link the first
    # pass made (same fingerprint), so no link is new and the version stays.
    assert await _state_version(tender_id) == at_send_back
