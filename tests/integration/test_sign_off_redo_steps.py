"""PR 60: a sign-off redo through the real steps.

- specialist_dispatch_node makes the redo's own tasks under the redo's
  number: compliance and talent after a Requirements redo (no commercial
  task, D5), the one picked specialist otherwise, and marks a Compliance,
  Team or Pricing redo entered. Run again it finds the same rows. The
  dispatch edge sends exactly those tasks.
- Extraction in a Requirements redo is the send-back pass under the redo's
  number, with the sign-off's note, and marks the redo entered.
- The note reaches only the picked step (D6 with load_redo): compliance
  after a Requirements redo runs again with no note; a Compliance redo's
  compliance runs with the sign-off's note.
- Drafting in a redo is in place only, every time (D8): with the note on a
  Proposal redo, which it enters, and with no note on any other. A section
  a person edited is kept. A degraded draft still enters the redo.

Real nodes, FakeLLMClient, real Postgres and the real ingestion job.
Helpers copied from test_compliance_send_back.py, test_requirements_send_back
.py and test_final_check_send_back.py (this codebase's convention). Every
value is fake.
"""

import io
import uuid

import docx
import pytest
import review_world
from drafting_answers import narrative_answer
from reviewer_note_fence import assert_fenced_once
from sqlalchemy import select, update
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.prompts.loader import load_prompt
from tenderos_backend.agents.prompts.untrusted_content import REVIEWER_NOTE_OPEN
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.agents.schemas.proposal import ProposalSectionAnswer
from tenderos_backend.agents.schemas.requirements import (
    ExtractedRequirement,
    ExtractionOutput,
    VerificationOutput,
)
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.proposal import ProposalSection
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.workflow import ApprovalGate
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import document_service, proposal_service
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key
from tenderos_backend.orchestration.nodes import compliance, proposal, requirement_extraction
from tenderos_backend.orchestration.nodes.compliance import compliance_analysis_node
from tenderos_backend.orchestration.nodes.proposal import proposal_drafting_node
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

NOTE = "Add the 2025 framework contract to the requirements."
REQUIREMENT = "Bidders must hold ISO 27001."
OVERVIEW = "Company Overview"
_STATUS = {
    "requirements": "extracting_requirements",
    "compliance": "running_specialists",
    "team": "running_specialists",
    "pricing": "running_specialists",
    "proposal": "drafting",
}


async def _bid() -> tuple[uuid.UUID, uuid.UUID]:
    async with get_session() as session:
        org = Organization(name=f"Sign-off Redo {uuid.uuid4().hex[:8]}")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="Sign-off Redo Tender")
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


async def _run_row(tender_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=tender_id, prompt_bundle_version="test", model_config={}
        )
        await uow.commit()
        return run.id


async def _sent_back_sign_off(
    tender_id: uuid.UUID, run_id: uuid.UUID, step: str, note: str = NOTE
) -> uuid.UUID:
    """The sign-off, decided Request changes to `step` with `note`, as
    record_decision leaves it."""
    gate_id = uuid.uuid4()
    async with UnitOfWork() as uow:
        await uow.gates.create(
            gate_id,
            tender_id,
            run_id,
            derive_gate_key("final_readiness", 0),
            "final_readiness",
            build_gate_payload(gate_id, "final_readiness", run_id, targets=[], summary={}),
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
                    "send_back_step": _STATUS[step],
                    "send_back_to": step,
                },
            )
        )
        await uow.commit()
    return gate_id


def _redo(gate_id: uuid.UUID, step: str, entered: bool) -> dict:
    return {"gate_id": str(gate_id), "number": 1, "from_step": step, "entered": entered}


def _state(tender_id: uuid.UUID, run_id: uuid.UUID, redo: dict | None = None, org_id=None) -> dict:
    state: dict = {
        "tender_id": str(tender_id),
        "organization_id": str(org_id or uuid.uuid4()),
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
    if redo is not None:
        state["sign_off_redo"] = redo
    return state


async def _task_keys(run_id: uuid.UUID) -> dict[str, dict]:
    async with UnitOfWork() as uow:
        tasks = await uow.workflow.list_tasks(run_id)
    return {t.task_key: {"type": t.task_type, "input_refs": t.input_refs} for t in tasks}


# --- the dispatch -----------------------------------------------------------


async def test_a_requirements_redo_dispatches_compliance_and_talent_only():
    """D5(c) and mutation 8: commercial validation reads no requirements, so
    a Requirements redo makes no commercial task. Extraction entered the
    redo already, so the dispatch adds nothing to it."""
    _org_id, tender_id = await _bid()
    run_id = await _run_row(tender_id)
    state = _state(tender_id, run_id, _redo(uuid.uuid4(), "requirements", entered=True))

    first = await specialist_dispatch_node(state)
    again = await specialist_dispatch_node(state)

    assert first == again
    assert set(first) == {"dispatch_task_ids"}
    reason = {"reason": "sign_off_redo", "send_back_number": 1}
    assert await _task_keys(run_id) == {
        f"compliance_analysis:{run_id}:send-back-1": {
            "type": "compliance_analysis",
            "input_refs": reason,
        },
        f"talent_analysis:{run_id}:send-back-1": {"type": "talent_analysis", "input_refs": reason},
    }
    assert len(first["dispatch_task_ids"]) == 2


@pytest.mark.parametrize(
    ("step", "task_type"),
    [
        ("compliance", "compliance_analysis"),
        ("team", "talent_analysis"),
        ("pricing", "commercial_validation"),
    ],
)
async def test_a_specialist_redo_dispatches_its_one_task_and_enters_the_redo(step, task_type):
    """Mutation 9: one task, the picked specialist's, and the redo marked
    entered here (its entry node), so the routers take the review after."""
    _org_id, tender_id = await _bid()
    run_id = await _run_row(tender_id)
    redo = _redo(uuid.uuid4(), step, entered=False)

    result = await specialist_dispatch_node(_state(tender_id, run_id, redo))

    keys = await _task_keys(run_id)
    assert list(keys) == [f"{task_type}:{run_id}:send-back-1"]
    async with UnitOfWork() as uow:
        task = await uow.workflow.get_task_by_key(run_id, f"{task_type}:{run_id}:send-back-1")
    assert task is not None and task.assigned_agent == _ASSIGNED_AGENT[task_type]
    assert result == {
        "dispatch_task_ids": [str(task.id)],
        "sign_off_redo": {**redo, "entered": True},
    }


async def test_a_proposal_redo_dispatches_nothing():
    _org_id, tender_id = await _bid()
    run_id = await _run_row(tender_id)
    redo = _redo(uuid.uuid4(), "proposal", entered=True)

    assert await specialist_dispatch_node(_state(tender_id, run_id, redo)) == {}
    assert await _task_keys(run_id) == {}


async def test_the_dispatch_edge_sends_only_the_redos_tasks():
    """Through the real edge: the run holds the first pass's three tasks, and
    a Requirements redo sends two branches, its own tasks."""
    _org_id, tender_id = await _bid()
    run_id = await _run_row(tender_id)
    async with UnitOfWork() as uow:
        for task_type in ("compliance_analysis", "talent_analysis", "commercial_validation"):
            await uow.workflow.create_task(
                workflow_run_id=run_id,
                task_key=f"{task_type}:{run_id}",
                task_type=task_type,
                assigned_agent=_ASSIGNED_AGENT[task_type],
                priority=5,
                input_refs={},
            )
        await uow.commit()
    state = _state(tender_id, run_id, _redo(uuid.uuid4(), "requirements", entered=True))

    dispatched = await specialist_dispatch_node(state)
    sends = await dispatch_specialists({**state, **dispatched})

    assert sorted(send.node for send in sends) == ["compliance_analysis", "talent_analysis"]
    assert {send.arg["task_id"] for send in sends} == set(dispatched["dispatch_task_ids"])


async def test_a_review_sent_back_inside_a_redo_dispatches_its_own_task():
    """send_back first: a Compliance review sent back inside a Requirements
    redo dispatches the send-back's one task under its own number."""
    _org_id, tender_id = await _bid()
    run_id = await _run_row(tender_id)
    state = {
        **_state(tender_id, run_id, _redo(uuid.uuid4(), "requirements", entered=True)),
        "send_back": {"gate_type": "compliance_review", "gate_id": str(uuid.uuid4()), "number": 2},
    }

    result = await specialist_dispatch_node(state)

    assert set(result) == {"dispatch_task_ids"}
    assert list(await _task_keys(run_id)) == [f"compliance_analysis:{run_id}:send-back-2"]


# --- extraction and compliance: whose note ----------------------------------


def _extraction_client() -> FakeLLMClient:
    client = FakeLLMClient()
    client.script(
        "requirement_extraction",
        ExtractionOutput,
        [
            ExtractionOutput(
                requirements=[
                    ExtractedRequirement(
                        requirement_text=REQUIREMENT,
                        category="eligibility",
                        mandatory=True,
                        source_chunk_ref="chunk_1",
                        confidence=0.9,
                    )
                ]
            )
        ],
    )
    client.set_fallback("requirement_extraction", ExtractionOutput, ExtractionOutput())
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
    return client


def _compliance_client() -> FakeLLMClient:
    client = FakeLLMClient()
    client.set_fallback(
        "compliance_proposal",
        ComplianceProposal,
        ComplianceProposal(status="non_compliant", confidence=0.8, reasoning_summary="Fake."),
    )
    return client


async def _first_extraction(monkeypatch, tender_id: uuid.UUID, run_id: uuid.UUID) -> None:
    monkeypatch.setattr(
        requirement_extraction, "_build_llm_client", lambda _org: _extraction_client()
    )
    await requirement_extraction_node(_state(tender_id, run_id))


async def test_requirements_redo_from_sign_off(monkeypatch):
    """Extraction is the send-back pass under the redo's number, with the
    sign-off's note, and enters the redo. Compliance after it runs again on
    its own redo task with no note (mutation 11)."""
    org_id, tender_id = await _bid()
    await _upload(org_id, tender_id, REQUIREMENT)
    run_id = await _run_row(tender_id)
    await _first_extraction(monkeypatch, tender_id, run_id)
    gate_id = await _sent_back_sign_off(tender_id, run_id, "requirements")
    redo = _redo(gate_id, "requirements", entered=False)

    client = _extraction_client()
    monkeypatch.setattr(requirement_extraction, "_build_llm_client", lambda _org: client)
    extracted = await requirement_extraction_node(_state(tender_id, run_id, redo))

    assert extracted == {
        "status": "awaiting_requirement_review",
        "sign_off_redo": {**redo, "entered": True},
    }
    keys = await _task_keys(run_id)
    assert f"requirement_extraction:{run_id}:send-back-1" in keys
    calls = [c for c in client.calls if c["agent_name"] == "requirement_extraction"]
    assert calls and all(NOTE in c["user_prompt"] for c in calls)

    entered = {**redo, "entered": True}
    specialists = _state(tender_id, run_id, entered)
    dispatched = await specialist_dispatch_node(specialists)
    async with UnitOfWork() as uow:
        task = await uow.workflow.get_task_by_key(
            run_id, f"compliance_analysis:{run_id}:send-back-1"
        )
    assert task is not None and str(task.id) in dispatched["dispatch_task_ids"]
    proposals = _compliance_client()
    monkeypatch.setattr(compliance, "_build_llm_client", lambda _org: proposals)
    await compliance_analysis_node({**specialists, "task_id": str(task.id)})

    assert proposals.calls
    for call in proposals.calls:
        assert call["system_prompt"] == load_prompt("compliance_proposal")
        assert REVIEWER_NOTE_OPEN not in call["user_prompt"]
        assert NOTE not in call["user_prompt"]


async def test_compliance_redo_from_sign_off_reads_the_sign_offs_note(monkeypatch):
    org_id, tender_id = await _bid()
    await _upload(org_id, tender_id, REQUIREMENT)
    run_id = await _run_row(tender_id)
    await _first_extraction(monkeypatch, tender_id, run_id)
    gate_id = await _sent_back_sign_off(tender_id, run_id, "compliance")
    state = _state(tender_id, run_id, _redo(gate_id, "compliance", entered=False))

    dispatched = await specialist_dispatch_node(state)
    [task_id] = dispatched["dispatch_task_ids"]
    proposals = _compliance_client()
    monkeypatch.setattr(compliance, "_build_llm_client", lambda _org: proposals)
    await compliance_analysis_node(
        {**state, "sign_off_redo": dispatched["sign_off_redo"], "task_id": task_id}
    )

    assert proposals.calls
    for call in proposals.calls:
        assert_fenced_once(call, NOTE, load_prompt("compliance_proposal"))
    # Talent and commercial were not run again.
    assert list(await _task_keys(run_id)) == [
        f"requirement_extraction:{run_id}",
        f"compliance_analysis:{run_id}:send-back-1",
    ]


# --- drafting ---------------------------------------------------------------


def _drafting(sentence: str) -> FakeLLMClient:
    client = FakeLLMClient()
    client.set_fallback("proposal_drafting", ProposalSectionAnswer, narrative_answer(sentence))
    return client


def _drafting_calls(client: FakeLLMClient) -> list[dict]:
    return [c for c in client.calls if c["agent_name"] == "proposal_drafting"]


async def _sections(tender_id: uuid.UUID) -> list[tuple[str, int, str, str]]:
    async with get_session() as session:
        rows = await session.execute(
            select(
                ProposalSection.section_name,
                ProposalSection.version,
                ProposalSection.status,
                ProposalSection.content,
            )
            .where(ProposalSection.tender_id == tender_id)
            .order_by(ProposalSection.section_name, ProposalSection.version)
        )
        return [(r[0], r[1], r[2], r[3]) for r in rows.all()]


async def _first_draft(world: dict, monkeypatch) -> uuid.UUID:
    run_id = await _run_row(world["tender"])
    monkeypatch.setattr(proposal, "_build_llm_client", lambda _org: _drafting("First overview."))
    assert await proposal_drafting_node(_state(world["tender"], run_id, org_id=world["org"])) == {}
    return run_id


async def test_following_step_drafting_is_in_place_only(monkeypatch):
    """After a Compliance redo, drafting has no note but still rewrites a
    draft section in place (no version + 1), and enters nothing: the redo
    was entered at the dispatch."""
    world = await review_world.bid()
    run_id = await _first_draft(world, monkeypatch)
    gate_id = await _sent_back_sign_off(world["tender"], run_id, "compliance")
    redo = _redo(gate_id, "compliance", entered=True)

    client = _drafting("Redo overview.")
    monkeypatch.setattr(proposal, "_build_llm_client", lambda _org: client)
    result = await proposal_drafting_node(_state(world["tender"], run_id, redo, world["org"]))

    assert result == {}
    assert await _sections(world["tender"]) == [(OVERVIEW, 1, "draft", "Redo overview.")]
    [call] = _drafting_calls(client)
    assert call["system_prompt"] == load_prompt("proposal_drafting")
    assert REVIEWER_NOTE_OPEN not in call["user_prompt"]


async def test_following_step_drafting_keeps_an_edited_section(monkeypatch):
    """Mutation 10: after a Compliance redo, with no note, a section a
    person edited is kept as it is: no drafting call, no version 2. Drafting
    outside a redo would write version 2 over the person's edit, so this is
    the case that tells in-place-only from an ordinary pass."""
    world = await review_world.bid()
    run_id = await _first_draft(world, monkeypatch)
    async with UnitOfWork() as uow:
        overview = await uow.proposal.get_latest_proposal_section(world["tender"], OVERVIEW)
    assert overview is not None
    await proposal_service.update_section_content(
        overview.id, "The person's overview.", world["actor"]
    )
    gate_id = await _sent_back_sign_off(world["tender"], run_id, "compliance")
    redo = _redo(gate_id, "compliance", entered=True)

    client = _drafting("Redo overview.")
    monkeypatch.setattr(proposal, "_build_llm_client", lambda _org: client)
    result = await proposal_drafting_node(_state(world["tender"], run_id, redo, world["org"]))

    assert result == {}
    assert await _sections(world["tender"]) == [(OVERVIEW, 1, "review", "The person's overview.")]
    assert _drafting_calls(client) == []


async def test_proposal_redo_from_sign_off_in_place_only(monkeypatch):
    """A Proposal redo drafts with the sign-off's note, in place, keeps a
    section a person edited, and enters the redo here."""
    world = await review_world.bid()
    run_id = await _first_draft(world, monkeypatch)
    async with UnitOfWork() as uow:
        commercial = await uow.proposal.create_proposal_section(
            tender_id=world["tender"],
            section_name="Commercial Summary",
            content="The person's summary.",
            version=1,
        )
        await uow.commit()
    await proposal_service.update_section_content(
        commercial.id, "The person's summary.", world["actor"]
    )
    gate_id = await _sent_back_sign_off(world["tender"], run_id, "proposal")
    redo = _redo(gate_id, "proposal", entered=False)

    client = _drafting("Redo overview.")
    monkeypatch.setattr(proposal, "_build_llm_client", lambda _org: client)
    result = await proposal_drafting_node(_state(world["tender"], run_id, redo, world["org"]))

    assert result == {"sign_off_redo": {**redo, "entered": True}}
    assert await _sections(world["tender"]) == [
        ("Commercial Summary", 1, "review", "The person's summary."),
        (OVERVIEW, 1, "draft", "Redo overview."),
    ]
    [call] = _drafting_calls(client)
    assert_fenced_once(call, NOTE, load_prompt("proposal_drafting"))


async def test_a_degraded_proposal_redo_still_enters_the_redo(monkeypatch):
    """A drafting failure is swallowed into degraded_stages, as on any pass;
    the redo is entered all the same, so the cost router never sends the
    run back into drafting."""
    world = await review_world.bid()
    run_id = await _run_row(world["tender"])
    gate_id = await _sent_back_sign_off(world["tender"], run_id, "proposal")
    redo = _redo(gate_id, "proposal", entered=False)

    async def _fails(*_args, **_kwargs):
        raise RuntimeError("drafting failed")

    monkeypatch.setattr(proposal, "draft_proposal_for_tender", _fails)
    result = await proposal_drafting_node(_state(world["tender"], run_id, redo, world["org"]))

    assert result == {
        "degraded_stages": ["proposal_drafting:RuntimeError"],
        "sign_off_redo": {**redo, "entered": True},
    }
