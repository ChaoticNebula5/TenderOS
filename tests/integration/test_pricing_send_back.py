"""PR 59 (B10, D12): a Pricing send-back, through specialist_dispatch_node and
the real commercial node.

- The deterministic checks run again over every workbook, including one
  added after the first pass.
- A finding stored on the first pass is reused by fingerprint: the same row,
  its explanation and a person's resolution kept, and no LLM call for it.
- Only a finding that is new on the send-back pass is explained, and each
  of those calls carries the fenced note and the reviewer fragment. The
  first pass's calls hold neither.
- The pass runs as its own task, commercial_validation:{run}:send-back-{n}.

Real nodes, FakeLLMClient, real Postgres, the synthetic tender_a workbooks.
Helpers copied from test_commercial_analysis_node.py (this codebase's
convention). Every value is fake.
"""

import uuid
from pathlib import Path

import pytest
from reviewer_note_fence import INJECTION, assert_fenced_once
from sqlalchemy import update
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.prompts.loader import load_prompt
from tenderos_backend.agents.prompts.untrusted_content import REVIEWER_NOTE_OPEN
from tenderos_backend.agents.schemas.commercial import FindingExplanation
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.workflow import ApprovalGate
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import document_service
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key
from tenderos_backend.orchestration.nodes import commercial
from tenderos_backend.orchestration.nodes.commercial import commercial_analysis_node
from tenderos_backend.orchestration.nodes.specialist_dispatch import specialist_dispatch_node

pytestmark = pytest.mark.asyncio

FIXTURES_DIR = Path(__file__).resolve().parent.parent.parent / "data" / "synthetic" / "tender_a"
NOTE = "Check the second schedule against the first one."
# The new findings' types the deterministic checks give on the late
# workbook, read from a plain-note run: rows in, drafts out, so the note
# cannot change them (test_reviewer_note_fence's pricing guard).
NEW_FINDING_TYPES = ["cross_doc_mismatch", "missing_cell", "needs_human_review", "wrong_total"]


async def _bid() -> tuple[uuid.UUID, uuid.UUID]:
    async with get_session() as session:
        org = Organization(name=f"Pricing Send-back {uuid.uuid4().hex[:8]}")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="Pricing Send-back Tender")
        session.add(tender)
        await session.flush()
        await session.commit()
        return org.id, tender.id


async def _upload_pricing_sheet(org_id: uuid.UUID, tender_id: uuid.UUID, filename: str) -> None:
    await document_service.create_document(
        tender_id=tender_id,
        organization_id=org_id,
        actor_user_id=uuid.uuid4(),
        filename=filename,
        content=(FIXTURES_DIR / filename).read_bytes(),
        mime_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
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


async def _run_and_first_task(tender_id: uuid.UUID) -> tuple[uuid.UUID, uuid.UUID]:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=tender_id, prompt_bundle_version="test", model_config={}
        )
        task = await uow.workflow.create_task(
            workflow_run_id=run.id,
            task_key=f"commercial_analysis:{run.id}",
            task_type="commercial_validation",
            assigned_agent="commercial",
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
            derive_gate_key("commercial_approval", 0),
            "commercial_approval",
            build_gate_payload(gate_id, "commercial_approval", run_id, targets=[], summary={}),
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


def _client(explanation: str) -> FakeLLMClient:
    client = FakeLLMClient()
    client.set_fallback(
        "commercial_explanation",
        FindingExplanation,
        FindingExplanation(severity="major", explanation=explanation),
    )
    return client


def _calls(client: FakeLLMClient) -> list[dict]:
    return [call for call in client.calls if call["agent_name"] == "commercial_explanation"]


@pytest.mark.parametrize("note", (NOTE, INJECTION), ids=("plain", "injection"))
async def test_a_pricing_send_back_keeps_stored_findings_and_notes_only_new_ones(monkeypatch, note):
    """Also test_reviewer_note_fence's Pricing step (section 3): fenced the
    same with the injection note, and the checks find the same findings."""
    org_id, tender_id = await _bid()
    await _upload_pricing_sheet(org_id, tender_id, "pricing_schedule_1.xlsx")
    run_id, first_task = await _run_and_first_task(tender_id)
    first_client = _client("First pass.")
    monkeypatch.setattr(commercial, "_build_llm_client", lambda _org: first_client)
    await commercial_analysis_node(
        {**_state(org_id, tender_id, run_id), "task_id": str(first_task)}
    )

    async with UnitOfWork() as uow:
        first = await uow.commercial.list_pricing_findings_for_tender(tender_id)
        # A person's resolution, as resolve leaves it on the row (the
        # grounding it also writes is not what this test is about).
        await uow.commercial.update_pricing_finding(first[0].id, resolved=True)
        await uow.commit()
    first_notes = {f.id: f.note for f in first}
    assert first and len(_calls(first_client)) == len(first)

    # A late workbook: the send-back pass has new findings to explain.
    await _upload_pricing_sheet(org_id, tender_id, "pricing_schedule_2.xlsx")
    gate_id = await _sent_back_gate(tender_id, run_id, note)
    at_send_back = await _state_version(tender_id)
    state = {
        **_state(org_id, tender_id, run_id),
        "send_back": {"gate_type": "commercial_approval", "gate_id": str(gate_id), "number": 1},
    }
    [task_id] = (await specialist_dispatch_node(state))["dispatch_task_ids"]

    client = _client("Send-back pass.")
    monkeypatch.setattr(commercial, "_build_llm_client", lambda _org: client)
    result = await commercial_analysis_node({**state, "task_id": task_id})

    assert result == {"completed_task_ids": [task_id]}
    async with UnitOfWork() as uow:
        after = {f.id: f for f in await uow.commercial.list_pricing_findings_for_tender(tender_id)}
        task = await uow.workflow.get_task_by_key(
            run_id, f"commercial_validation:{run_id}:send-back-1"
        )
    # Stored findings: the same rows, their explanations and the resolution kept.
    assert set(first_notes) <= set(after)
    assert {fid: after[fid].note for fid in first_notes} == first_notes
    assert after[first[0].id].resolved is True
    # New findings only were explained, each call with the note.
    new = [f for fid, f in after.items() if fid not in first_notes]
    calls = _calls(client)
    assert new and len(calls) == len(new)
    assert sorted(f.finding_type for f in new) == NEW_FINDING_TYPES
    assert all(f.note.endswith("Send-back pass.") for f in new)
    base = load_prompt("commercial_explanation")
    for call in calls:
        assert_fenced_once(call, note, base)
    # The first pass's calls: the base prompt, no note.
    for call in _calls(first_client):
        assert call["system_prompt"] == base
        assert REVIEWER_NOTE_OPEN not in call["user_prompt"]
    assert task is not None and str(task.id) == task_id and task.status == "completed"
    # Section 6, as the code is (design call (l), open for Stop 2): the
    # version moves on what the graph projects (plan item 95), and a pricing
    # finding is not projected; only a resolve's evidence link moves it. So a
    # Pricing send-back that only adds findings leaves the version where it was.
    assert await _state_version(tender_id) == at_send_back
    assert task.input_refs == {"reason": "send_back", "send_back_number": 1}
