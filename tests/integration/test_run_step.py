"""PR 51 (decision 0147): where a run is (workflow_runs.step), its revision
count, and the revision limit it started with.

- Through the real graph: each review a run waits at is its step, and a
  signed-off run keeps the step it ended at (awaiting_final_approval).
- The limit: the max_revisions setting when the run was created, stored on
  the run and given to the graph; a setting changed afterwards changes
  neither.
- An ended run keeps its step: a failure, a reviewer's stop, a cancel.
- A revision pass (targeted_replan_node): a specialist-bound pass reads
  running_specialists and counts the revision; a proposal-bound pass counts
  it and leaves the step to proposal_drafting_node; the node run again
  after a retry never lowers the count.

Real Postgres and the real graph with FakeLLMClient everywhere (the fixture
copied from test_graph_execution.py, this codebase's convention).
"""

import uuid

import pytest
from _helpers import make_ready_run_inputs
from drafting_answers import narrative_answer
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.proposal import ProposalSectionAnswer
from tenderos_backend.agents.schemas.redteam import RedteamCritique
from tenderos_backend.agents.schemas.requirements import ExtractionOutput
from tenderos_backend.core.config import settings
from tenderos_backend.core.enums import coarse_status_for
from tenderos_backend.db.models.workflow import WorkflowRun
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import gate_service, workflow_service
from tenderos_backend.orchestration.checkpoint import get_checkpointer
from tenderos_backend.orchestration.graph import build_graph
from tenderos_backend.orchestration.nodes import (
    commercial,
    compliance,
    proposal,
    redteam,
    requirement_extraction,
    talent,
)
from tenderos_backend.orchestration.nodes.redteam import targeted_replan_node
from tenderos_worker.jobs.workflow import resume_workflow, run_workflow

pytestmark = pytest.mark.asyncio


@pytest.fixture(autouse=True)
def _fake_llms(monkeypatch):
    extraction = FakeLLMClient()
    extraction.set_fallback("requirement_extraction", ExtractionOutput, ExtractionOutput())
    monkeypatch.setattr(requirement_extraction, "_build_llm_client", lambda _org: extraction)
    for node in (compliance, talent, commercial):
        monkeypatch.setattr(node, "_build_llm_client", lambda _org: FakeLLMClient())
    drafting = FakeLLMClient()
    drafting.set_fallback(
        "proposal_drafting",
        ProposalSectionAnswer,
        narrative_answer("Drafted."),
    )
    monkeypatch.setattr(proposal, "_build_llm_client", lambda _org: drafting)
    critique = FakeLLMClient()
    critique.set_fallback("redteam_critique", RedteamCritique, RedteamCritique(findings=[]))
    monkeypatch.setattr(redteam, "_build_llm_client", lambda _org: critique)


async def _make_run():
    registered, tender = await make_ready_run_inputs(
        f"run-step-{uuid.uuid4().hex[:8]}@example.com", "Run Step Org", "RFP Run Step"
    )
    run = await workflow_service.create_workflow_run(
        tender_id=tender.id,
        organization_id=registered.organization.id,
        created_by=registered.user.id,
    )
    return registered, run


async def _run(run_id: uuid.UUID) -> WorkflowRun:
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
    assert run is not None
    return run


async def _pending_gate(run_id: uuid.UUID):
    async with UnitOfWork() as uow:
        gates = await uow.gates.list_for_run(run_id)
    [gate] = [g for g in gates if g.status == "pending"]
    return gate


async def _graph_state(run: WorkflowRun) -> dict:
    async with get_checkpointer() as checkpointer:
        snapshot = await build_graph(checkpointer).aget_state(
            {"configurable": {"thread_id": run.langgraph_thread_id}}
        )
    return snapshot.values


async def test_a_graph_run_is_at_each_review_it_waits_at_and_keeps_its_last_step():
    registered, run = await _make_run()
    assert (await _run(run.id)).step is None, "no step before the first node"

    await run_workflow(str(run.id))
    seen = []
    while (current := await _run(run.id)).status == "waiting_for_human":
        gate = await _pending_gate(run.id)
        seen.append((gate.gate_type, current.step))
        await gate_service.record_decision(
            gate_id=gate.id,
            organization_id=registered.organization.id,
            decided_by=registered.user.id,
            decision="approve",
            notes=None,
        )
        await resume_workflow(str(run.id), str(gate.id))

    assert seen == [
        ("requirement_review", "awaiting_requirement_review"),
        ("compliance_review", "awaiting_compliance_review"),
        ("resource_selection", "awaiting_resource_selection"),
        ("commercial_approval", "awaiting_commercial_approval"),
        ("final_readiness", "awaiting_final_approval"),
    ]
    ended = await _run(run.id)
    assert (ended.status, ended.step) == ("completed", "awaiting_final_approval")
    assert ended.revision_count == 0


async def test_a_run_keeps_the_revision_limit_it_started_with(monkeypatch):
    monkeypatch.setattr(settings, "max_revisions", 3)
    _registered, run = await _make_run()
    # Changed after the run was created: neither the run nor its graph
    # sees it.
    monkeypatch.setattr(settings, "max_revisions", 0)

    await run_workflow(str(run.id))

    stored = await _run(run.id)
    assert stored.max_revisions == 3
    assert (await _graph_state(stored))["max_revisions"] == 3


@pytest.mark.parametrize("ending", ["failed", "rejected", "changes_requested"])
async def test_an_ended_run_keeps_the_step_it_ended_at(ending):
    _registered, run = await _make_run()
    await workflow_service.sync_run_status(run.id, "drafting")

    await workflow_service.sync_run_status(run.id, ending)

    ended = await _run(run.id)
    assert ended.step == "drafting"
    assert ended.status == coarse_status_for(ending)


async def test_a_cancelled_run_keeps_its_step():
    registered, run = await _make_run()
    await workflow_service.sync_run_status(run.id, "awaiting_compliance_review")

    async with UnitOfWork() as uow:
        assert await uow.workflow.update_run_status(run.id, "cancelled")
        await uow.commit()

    ended = await _run(run.id)
    assert (ended.status, ended.step) == ("cancelled", "awaiting_compliance_review")


async def _finding(tender_id: uuid.UUID, category: str) -> str:
    async with UnitOfWork() as uow:
        finding = await uow.redteam.create_finding(
            tender_id=tender_id,
            target_type="requirement",
            target_id=None,
            finding_category=category,
            severity="critical",
            finding_text="Test finding.",
            violated_condition="test",
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return str(finding.id)


def _replan_state(run: WorkflowRun, finding_ids: list[str], revision_count: int) -> dict:
    return {
        "tender_id": str(run.tender_id),
        "workflow_run_id": str(run.id),
        "open_critical_finding_ids": finding_ids,
        "revision_count": revision_count,
    }


async def test_a_specialist_bound_revision_reads_running_specialists():
    _registered, run = await _make_run()
    await workflow_service.sync_run_status(run.id, "red_teaming")
    finding = await _finding(run.tender_id, "missed_mandatory_requirement")

    result = await targeted_replan_node(_replan_state(run, [finding], 0))

    assert result["revision_dispatch_target"] == "specialist_dispatch"
    assert result["status"] == "running_specialists"
    revised = await _run(run.id)
    assert (revised.status, revised.step, revised.revision_count) == (
        "running",
        "running_specialists",
        1,
    )


async def test_a_proposal_bound_revision_counts_and_leaves_the_step_to_drafting():
    _registered, run = await _make_run()
    await workflow_service.sync_run_status(run.id, "red_teaming")
    finding = await _finding(run.tender_id, "unsupported_claim")

    result = await targeted_replan_node(_replan_state(run, [finding], 0))

    assert result["revision_dispatch_target"] == "proposal_drafting"
    assert "status" not in result
    revised = await _run(run.id)
    assert (revised.step, revised.revision_count) == ("red_teaming", 1)


async def test_a_replan_run_again_never_lowers_the_count():
    _registered, run = await _make_run()
    await workflow_service.sync_run_status(run.id, "red_teaming")
    finding = await _finding(run.tender_id, "unsupported_claim")
    await targeted_replan_node(_replan_state(run, [finding], 0))
    await targeted_replan_node(_replan_state(run, [finding], 1))
    assert (await _run(run.id)).revision_count == 2

    # The first pass's node run again (a retry replaying an older state).
    await targeted_replan_node(_replan_state(run, [finding], 0))

    assert (await _run(run.id)).revision_count == 2


async def test_nothing_to_revise_counts_nothing():
    _registered, run = await _make_run()
    await workflow_service.sync_run_status(run.id, "red_teaming")
    finding = await _finding(run.tender_id, "unmapped_category")

    result = await targeted_replan_node(_replan_state(run, [finding], 0))

    assert result == {"revision_dispatch_target": "none"}
    revised = await _run(run.id)
    assert (revised.step, revised.revision_count) == ("red_teaming", 0)
