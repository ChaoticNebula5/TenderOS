import uuid

import pytest
from _helpers import make_ready_run_inputs
from langgraph.graph import END
from langgraph.types import Send
from sqlalchemy import select, update
from tenderos_backend.db.models.workflow import ApprovalGate, WorkflowRun
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import workflow_service
from tenderos_backend.orchestration import routing
from tenderos_backend.orchestration.gates import SEND_BACK_GATE_TYPES, SEND_BACK_STEPS
from tenderos_backend.orchestration.nodes import (
    commercial,
    compliance,
    final_gate,
    redteam,
    requirement,
    talent,
)
from tenderos_backend.orchestration.nodes.specialist_dispatch import (
    _TASK_TYPE_TO_NODE,
    dispatch_specialists,
)

pytestmark = pytest.mark.asyncio


async def _make_run() -> WorkflowRun:
    registered, tender = await make_ready_run_inputs(
        "node-test@example.com", "Node Test Org", "RFP Node Test"
    )
    return await workflow_service.create_workflow_run(
        tender_id=tender.id,
        organization_id=registered.organization.id,
        created_by=registered.user.id,
    )


def _base_state(run: WorkflowRun) -> dict:
    return {
        "tender_id": str(run.tender_id),
        # PR 35: the nodes now read it (the LLM client's cache scope), so it
        # must be a real uuid; the fake client ignores it.
        "organization_id": str(uuid.uuid4()),
        "workflow_run_id": str(run.id),
        "langgraph_thread_id": run.langgraph_thread_id,
        "status": "planning",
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


# requirement_extraction_node (replacing B3's requirement_stub_node) makes a
# real LLM call and needs real chunks to run against - its task-creation/
# no-duplicate-on-rerun coverage now lives in
# tests/integration/test_requirement_extraction_node.py, built against a
# FakeLLMClient and real synthetic chunks rather than bare node-state dicts.
# compliance_analysis_node/talent_analysis_node/commercial_analysis_node
# (replacing B3's three stub nodes across B7/B8A/B8B) are the same shape -
# their own coverage lives in test_compliance_analysis_node.py/
# test_talent_analysis_node.py/test_commercial_analysis_node.py for the same
# reason. No specialist stubs remain to test here - all three branches are
# now real.


# requirement_gate_node/final_gate_node call interrupt() at the very end -
# outside of a real compiled+invoked graph, interrupt() has no LangGraph
# execution context to pause, so it can't be exercised end-to-end here (that
# needs TODO #4's real checkpointer, covered separately). Monkeypatching
# interrupt() to return a fixed decision immediately lets these tests verify
# the one thing that IS pure node logic, independent of LangGraph's runtime:
# the pre-interrupt gate-opening step must be idempotent (R3's rule that
# whatever runs before an interrupt is safe to repeat, and B3's own required
# test that those side effects happen only once).


# B13/§8a: the six gate_types' targets/summary shapes, pinned from every
# real build_gate_payload(...) call site (requirement.py, compliance.py,
# talent.py, commercial.py, redteam.py, final_gate.py) rather than assumed
# uniform from reading only two of them - reading all six found five
# plain all-int summaries (different key sets each) plus one structurally
# different snapshot (final_readiness), matching schemas/gates.py's own
# discriminated-union typing.
_EXPECTED_SUMMARY_KEYS = {
    "requirement_review": {
        "requirement_count",
        "mandatory_count",
        "unverified_mandatory_count",
        # Plan item 59, Q5 (PR 21): the total's two parts.
        "mandatory_not_verified_yet_count",
        "mandatory_verification_failed_count",
        # Those that need a person's look, by the one rule.
        "needs_look_count",
        "submission_item_count",
        "clarification_count",
    },
    "compliance_review": {
        "compliance_entry_count",
        "pending_count",
        "high_risk_count",
        # PR 51: every entry by status, for Home's tally.
        "status_counts",
        # What still needs a person, and how many of those are met.
        "needs_judgement_count",
        "met_needs_judgement_count",
        # Requirements with no answer, and those the sign-off stops at.
        "not_checked_count",
        "blocking_count",
    },
    "resource_selection": {
        "role_count",
        "candidate_count",
        "unselected_count",
        "unselected_role_count",
        "archived_selected_count",
    },
    "commercial_approval": {"finding_count", "pending_count", "critical_count"},
    "finding_resolution": {"open_finding_count", "critical_count"},
    "final_readiness": {"ready", "blockers", "counts", "degraded_stages"},
}


@pytest.mark.parametrize(
    ("module", "node", "gate_type"),
    [
        (requirement, requirement.requirement_gate_node, "requirement_review"),
        (compliance, compliance.compliance_gate_node, "compliance_review"),
        (talent, talent.resource_selection_gate_node, "resource_selection"),
        (commercial, commercial.commercial_approval_gate_node, "commercial_approval"),
        (redteam, redteam.finding_gate_node, "finding_resolution"),
        (final_gate, final_gate.final_gate_node, "final_readiness"),
    ],
)
async def test_gate_node_opens_exactly_one_gate_even_when_rerun(
    module, node, gate_type, monkeypatch
):
    """Also pins targets/summary shape (§8a) - the API layer's typed
    GateResponse (schemas/gates.py) is only honest if what's asserted here
    actually matches what these nodes persist. This pins DIRECT node
    invocation, not a compiled-graph run: these functions are called here
    exactly as written, outside any Send()-dispatched branch. B7's own
    interrupt-replay bug (compliance_gate_node's docstring) is proof a
    node can behave differently under a real Send()/interrupt() topology
    than called directly - the full Playwright E2E scenario (§1) is what
    actually exercises these nodes inside the compiled graph; this test
    does not stand in for that.
    """
    monkeypatch.setattr(module, "interrupt", lambda payload: {"decision": "approve", "notes": None})
    run = await _make_run()
    # resource_selection is the cheapest gate_type to seed a REAL target
    # row for (create_role_requirement needs only tender_id/role_name/
    # content_fingerprint - no document/chunk FK chain like requirements
    # or compliance_entries need). Seeding it here confirms the actual
    # persisted {target_type, target_id} element shape against Postgres at
    # least once; the other four gate types build their targets list
    # through the exact same build_gate_payload(...) passthrough
    # (orchestration/gates.py:52-70) and _gate_to_response's identical
    # .get("targets", []) read (routes/gates.py), so one confirmed example
    # plus that shared code path is the deliberate scope here, not a gap.
    if gate_type == "resource_selection":
        async with UnitOfWork() as uow:
            await uow.talent.create_role_requirement(
                tender_id=run.tender_id, role_name="Pin Role", content_fingerprint=uuid.uuid4().hex
            )
            await uow.commit()
    state = _base_state(run)

    first = await node(state)
    if gate_type == "final_readiness":
        # The patched interrupt approves at once, so this first call already
        # completed the run, which a real run cannot do here. A real rerun
        # of the node is its replay after resume_workflow's claim, with the
        # run back in "running"; put it there, since a status write never
        # leaves "completed" (plan item 44).
        async with UnitOfWork() as uow:
            await uow.session.execute(
                update(WorkflowRun).where(WorkflowRun.id == run.id).values(status="running")
            )
            await uow.commit()
    second = await node(state)

    # compliance_gate_node/resource_selection_gate_node/
    # commercial_approval_gate_node/finding_gate_node deliberately write no
    # "status" on approve (see compliance_gate_node's own docstring) - the
    # next node in the same un-Send()'d continuation owns that transition,
    # not the gate node itself.
    if gate_type == "final_readiness":
        # PR 60: approval clears any sign-off redo.
        expected = {"status": "ready", "sign_off_redo": None}
    elif gate_type in (
        "compliance_review",
        "resource_selection",
        "commercial_approval",
        "finding_resolution",
    ):
        expected = {}
    else:
        expected = {"status": "running_specialists"}
    assert first == expected
    assert first == second
    async with UnitOfWork() as uow:
        result = await uow.session.execute(
            select(ApprovalGate).where(
                ApprovalGate.workflow_run_id == run.id,
                ApprovalGate.gate_type == gate_type,
            )
        )
    gates_found = result.scalars().all()
    assert len(gates_found) == 1
    payload = gates_found[0].request_payload
    assert set(payload["summary"].keys()) == _EXPECTED_SUMMARY_KEYS[gate_type], (
        f"{gate_type}'s persisted summary keys drifted from schemas/gates.py's typed model"
    )
    if gate_type == "final_readiness":
        assert payload["targets"] == [], "final_readiness never has per-target items"
    else:
        assert all(set(t.keys()) == {"target_type", "target_id"} for t in payload["targets"]), (
            f"{gate_type}'s persisted target elements drifted from GateTargetRef's shape"
        )
    if gate_type == "resource_selection":
        assert len(payload["targets"]) == 1, "the seeded role_requirement should be the one target"


@pytest.mark.parametrize(
    ("module", "node", "gate_type"),
    [
        (requirement, requirement.requirement_gate_node, "requirement_review"),
        (compliance, compliance.compliance_gate_node, "compliance_review"),
        (talent, talent.resource_selection_gate_node, "resource_selection"),
        (commercial, commercial.commercial_approval_gate_node, "commercial_approval"),
        (redteam, redteam.finding_gate_node, "finding_resolution"),
        (final_gate, final_gate.final_gate_node, "final_readiness"),
    ],
)
async def test_gate_node_request_changes_does_not_advance(module, node, gate_type, monkeypatch):
    """Regression test for the audit's worst finding: every gate node
    checked only decision == "reject" - request_changes (a real,
    ALLOWED_DECISIONS-valid decision) fell through to the same branch
    approve takes, so a human explicitly asking for changes silently
    advanced the run (at final_gate, all the way to "ready"). Parameterized
    across all six gate types, not just final_gate, since the same bug was
    structurally identical in each.

    PR 59 (B10): the five reviews now send the run back. The node returns
    the send-back (this gate, the number record_decision gave it, which the
    resume delivers in the decision) and the step it runs again as status,
    writes that step to the run, and the run stays active: still not an
    advance (test_route_after_gate_halts_the_graph_on_request_changes pins
    that the router takes the loop). Before PR 59 all six asserted the
    sign-off case.

    PR 60: the sign-off's Request changes names a step and starts a redo
    (test_final_gate_request_changes_with_a_step_starts_the_redo). The
    decision here names none, which is a sign-off decision recorded before
    PR 60 (record_decision now refuses one): it keeps the ending below.
    """
    monkeypatch.setattr(
        module,
        "interrupt",
        lambda payload: {"decision": "request_changes", "notes": "fix this", "send_back_number": 1},
    )
    run = await _make_run()

    result = await node(_base_state(run))

    if gate_type in SEND_BACK_GATE_TYPES and gate_type != "final_readiness":
        async with UnitOfWork() as uow:
            [gate] = await uow.gates.list_for_run(run.id)
            sent_back = await uow.workflow.get_run(run.id)
        assert result == {
            "status": SEND_BACK_STEPS[gate_type],
            "send_back": {"gate_type": gate_type, "gate_id": str(gate.id), "number": 1},
        }
        assert sent_back is not None
        assert sent_back.status == "running" and sent_back.completed_at is None
        assert sent_back.step == SEND_BACK_STEPS[gate_type]
        return

    assert result == {"status": "changes_requested", "sign_off_redo": None}, (
        f"{gate_type} gate advanced on request_changes instead of halting: {result}"
    )
    async with UnitOfWork() as uow:
        updated_run = await uow.workflow.get_run(run.id)
    assert updated_run is not None
    # Plan item 71: its own terminal status, not "waiting_for_human" (which
    # held the tender's one active run for good) and not "completed".
    assert updated_run.status == "changes_requested", (
        f"request_changes must end the run as changes_requested: got {updated_run.status!r}"
    )
    assert updated_run.completed_at is not None, "a terminal run records when it ended"

    # The tender is free: a new run can start at once (the one-active-run
    # index refused this while the run read waiting_for_human).
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(run.tender_id)
    assert tender is not None and tender.created_by is not None
    again = await workflow_service.create_workflow_run(
        tender_id=tender.id,
        organization_id=tender.organization_id,
        created_by=tender.created_by,
    )
    assert again.id != run.id
    assert again.status == "queued"


# --- PR 60: the real final_gate_node and the sign-off redo -------------------


def _redo(gate_id: uuid.UUID, from_step: str = "compliance", number: int = 1) -> dict:
    return {"gate_id": str(gate_id), "number": number, "from_step": from_step, "entered": True}


async def test_final_gate_request_changes_with_a_step_starts_the_redo(monkeypatch):
    """The decision names a step (record_decision put send_back_to and the
    number in it): the node starts the redo, not entered yet, and writes the
    picked step's status to the run, which stays active."""
    monkeypatch.setattr(
        final_gate,
        "interrupt",
        lambda payload: {
            "decision": "request_changes",
            "notes": "fix this",
            "send_back_number": 2,
            "send_back_to": "requirements",
        },
    )
    run = await _make_run()

    result = await final_gate.final_gate_node(_base_state(run))

    async with UnitOfWork() as uow:
        [gate] = await uow.gates.list_for_run(run.id)
        after = await uow.workflow.get_run(run.id)
    assert result == {
        "status": "extracting_requirements",
        "sign_off_redo": {
            "gate_id": str(gate.id),
            "number": 2,
            "from_step": "requirements",
            "entered": False,
        },
    }
    assert after is not None
    assert (after.status, after.step, after.completed_at) == (
        "running",
        "extracting_requirements",
        None,
    )
    assert routing.route_after_final_gate({**_base_state(run), **result}) == "cost_budget_gate"


@pytest.mark.parametrize(("decision", "status"), [("approve", "ready"), ("reject", "rejected")])
async def test_the_reopened_sign_off_clears_the_redo(monkeypatch, decision, status):
    """Stop 1 review, the user's item 3: the real node, reopened by a redo,
    clears sign_off_redo on Approve and on Reject, so nothing after it reads
    one, and the graph ends."""
    monkeypatch.setattr(final_gate, "interrupt", lambda payload: {"decision": decision})
    run = await _make_run()
    state = {**_base_state(run), "sign_off_redo": _redo(uuid.uuid4())}

    result = await final_gate.final_gate_node(state)

    assert result == {"status": status, "sign_off_redo": None}
    assert routing.route_after_final_gate({**state, **result}) == END


async def test_the_reopened_sign_off_is_its_own_row_and_lists_the_kept_sections(monkeypatch):
    """D3 and D18 on the real node: the sign-off a redo reopens is a new row
    keyed ":sb-n", whose payload names the sign-off it reopens, the number,
    and the sections the redo's drafting kept. A first opening has none of
    the three."""
    monkeypatch.setattr(final_gate, "interrupt", lambda payload: {"decision": "approve"})
    run = await _make_run()
    first_result = await final_gate.final_gate_node(_base_state(run))
    assert first_result == {"status": "ready", "sign_off_redo": None}
    async with UnitOfWork() as uow:
        [first] = await uow.gates.list_for_run(run.id)
        section = await uow.proposal.create_proposal_section(
            tender_id=run.tender_id, section_name="Company Overview", content="Kept.", version=1
        )
        await uow.proposal.update_proposal_section(section.id, status="approved")
        # The redo's replay runs on a resumed run (a status write never leaves
        # "completed", plan item 44).
        await uow.session.execute(
            update(WorkflowRun).where(WorkflowRun.id == run.id).values(status="running")
        )
        await uow.commit()

    state = {**_base_state(run), "sign_off_redo": _redo(first.id, number=3)}
    await final_gate.final_gate_node(state)

    async with UnitOfWork() as uow:
        gates = await uow.gates.list_for_run(run.id)
    [reopened] = [g for g in gates if g.id != first.id]
    assert reopened.gate_key == f"{first.gate_key}:sb-3"
    payload = reopened.request_payload
    assert (payload["reopened_from"], payload["send_back_number"]) == (str(first.id), 3)
    assert payload["kept_sections"] == [
        {"section_id": str(section.id), "title": "Company Overview", "reason": "approved"}
    ]
    for key in ("reopened_from", "send_back_number", "kept_sections"):
        assert key not in first.request_payload


@pytest.mark.parametrize(
    ("route_fn", "advance_target", "gate_type"),
    [
        (routing.route_after_requirement_gate, "cost_budget_gate", "requirement_review"),
        (routing.route_after_compliance_gate, "resource_selection_gate", "compliance_review"),
        (
            routing.route_after_resource_selection_gate,
            "commercial_approval_gate",
            "resource_selection",
        ),
        (
            routing.route_after_commercial_approval_gate,
            "proposal_drafting",
            "commercial_approval",
        ),
        (routing.route_after_finding_gate, "readiness_generation", "finding_resolution"),
    ],
)
async def test_route_after_gate_halts_the_graph_on_request_changes(
    route_fn, advance_target, gate_type
):
    """The node-level test above proves the node itself doesn't silently
    approve; this proves the graph itself doesn't either - a route_after_*
    function that still only checked "rejected" would send
    "changes_requested" down the same advance_target edge every approve
    takes. final_gate has no route_after function (add_edge("final_gate",
    END) is unconditional) so it isn't part of this table.

    PR 59 (B10): a send-back is not an advance either. With the state the
    node now returns on Request changes, every router sends the run to the
    cost check (the loop's first stop, D5), never to advance_target. The
    halt on "changes_requested" is kept: it is still the status a stopped
    run carries. For the requirement review the loop and the advance share
    the cost check; route_after_cost_budget_gate tells them apart by
    send_back (tests/unit/test_cost_budget_routing.py).
    """
    halted = route_fn({"status": "changes_requested"})
    advanced = route_fn({"status": "approved"})
    sent_back = route_fn(
        {
            "status": SEND_BACK_STEPS[gate_type],
            "send_back": {"gate_type": gate_type, "gate_id": "g", "number": 1},
        }
    )

    assert halted == END
    assert advanced == advance_target
    assert sent_back == "cost_budget_gate"


async def test_requirement_gate_node_rejection_routes_to_rejected(monkeypatch):
    monkeypatch.setattr(
        requirement, "interrupt", lambda payload: {"decision": "reject", "notes": "not ready"}
    )
    run = await _make_run()

    result = await requirement.requirement_gate_node(_base_state(run))

    assert result == {"status": "rejected"}
    async with UnitOfWork() as uow:
        updated_run = await uow.workflow.get_run(run.id)
    assert updated_run is not None
    assert updated_run.status == "failed"


async def test_compliance_gate_node_rejection_routes_to_rejected(monkeypatch):
    monkeypatch.setattr(
        compliance, "interrupt", lambda payload: {"decision": "reject", "notes": "not ready"}
    )
    run = await _make_run()

    result = await compliance.compliance_gate_node(_base_state(run))

    assert result == {"status": "rejected"}
    async with UnitOfWork() as uow:
        updated_run = await uow.workflow.get_run(run.id)
    assert updated_run is not None
    assert updated_run.status == "failed"


async def test_resource_selection_gate_node_rejection_routes_to_rejected(monkeypatch):
    monkeypatch.setattr(
        talent, "interrupt", lambda payload: {"decision": "reject", "notes": "not ready"}
    )
    run = await _make_run()

    result = await talent.resource_selection_gate_node(_base_state(run))

    assert result == {"status": "rejected"}
    async with UnitOfWork() as uow:
        updated_run = await uow.workflow.get_run(run.id)
    assert updated_run is not None
    assert updated_run.status == "failed"


async def test_resource_selection_gate_node_opens_no_gate_for_a_cancelled_run(monkeypatch):
    interrupt_called = False

    def _fail_if_called(payload):
        nonlocal interrupt_called
        interrupt_called = True
        return {"decision": "approve", "notes": None}

    monkeypatch.setattr(talent, "interrupt", _fail_if_called)
    run = await _make_run()
    await _cancel(run)

    result = await talent.resource_selection_gate_node(_base_state(run))

    assert result == {"status": "rejected"}
    assert interrupt_called is False, "a cancelled run must not open interrupt() at all"
    async with UnitOfWork() as uow:
        gates = await uow.gates.list_for_run(run.id)
        updated_run = await uow.workflow.get_run(run.id)
    assert gates == []
    assert updated_run is not None
    assert updated_run.status == "cancelled", "must not be overwritten to 'failed'"


async def test_commercial_approval_gate_node_rejection_routes_to_rejected(monkeypatch):
    monkeypatch.setattr(
        commercial, "interrupt", lambda payload: {"decision": "reject", "notes": "not ready"}
    )
    run = await _make_run()

    result = await commercial.commercial_approval_gate_node(_base_state(run))

    assert result == {"status": "rejected"}
    async with UnitOfWork() as uow:
        updated_run = await uow.workflow.get_run(run.id)
    assert updated_run is not None
    assert updated_run.status == "failed"


async def test_commercial_approval_gate_node_opens_no_gate_for_a_cancelled_run(monkeypatch):
    interrupt_called = False

    def _fail_if_called(payload):
        nonlocal interrupt_called
        interrupt_called = True
        return {"decision": "approve", "notes": None}

    monkeypatch.setattr(commercial, "interrupt", _fail_if_called)
    run = await _make_run()
    await _cancel(run)

    result = await commercial.commercial_approval_gate_node(_base_state(run))

    assert result == {"status": "rejected"}
    assert interrupt_called is False, "a cancelled run must not open interrupt() at all"
    async with UnitOfWork() as uow:
        gates = await uow.gates.list_for_run(run.id)
        updated_run = await uow.workflow.get_run(run.id)
    assert gates == []
    assert updated_run is not None
    assert updated_run.status == "cancelled", "must not be overwritten to 'failed'"


async def test_compliance_gate_node_opens_no_gate_for_a_cancelled_run(monkeypatch):
    interrupt_called = False

    def _fail_if_called(payload):
        nonlocal interrupt_called
        interrupt_called = True
        return {"decision": "approve", "notes": None}

    monkeypatch.setattr(compliance, "interrupt", _fail_if_called)
    run = await _make_run()
    await _cancel(run)

    result = await compliance.compliance_gate_node(_base_state(run))

    assert result == {"status": "rejected"}
    assert interrupt_called is False, "a cancelled run must not open interrupt() at all"
    async with UnitOfWork() as uow:
        gates = await uow.gates.list_for_run(run.id)
        updated_run = await uow.workflow.get_run(run.id)
    assert gates == []
    assert updated_run is not None
    assert updated_run.status == "cancelled", "must not be overwritten to 'failed'"


# B11: dispatch_specialists now looks up each dispatched task's real
# task_type from Postgres (needed so a revision can Send() to just one
# specialist instead of always all 3 - see specialist_dispatch.py's own
# comment) - fake string ids like "task-a" no longer work, since they're
# parsed as real UUIDs and looked up against real WorkflowTask rows.
async def _make_dispatch_tasks(run: WorkflowRun) -> dict[str, str]:
    async with UnitOfWork() as uow:
        task_ids: dict[str, str] = {}
        for task_type, node_name in _TASK_TYPE_TO_NODE.items():
            task = await uow.workflow.create_task(
                workflow_run_id=run.id,
                task_key=f"{task_type}:{run.id}",
                task_type=task_type,
                assigned_agent=node_name,
                priority=5,
                input_refs={},
            )
            task_ids[node_name] = str(task.id)
        await uow.commit()
        return task_ids


async def test_dispatch_specialists_sends_one_per_specialist_node():
    run = await _make_run()
    node_task_ids = await _make_dispatch_tasks(run)
    state = {**_base_state(run), "dispatch_task_ids": list(node_task_ids.values())}

    sends = await dispatch_specialists(state)

    assert len(sends) == 3
    assert all(isinstance(s, Send) for s in sends)
    assert {s.node: s.arg["task_id"] for s in sends} == node_task_ids


async def test_dispatch_specialists_sends_only_the_dispatched_task_types():
    # The actual B11 behavior change: a revision that only needs
    # compliance_analysis re-run must Send() to ONLY that node, not all 3 -
    # this is what makes a revision "targeted."
    run = await _make_run()
    node_task_ids = await _make_dispatch_tasks(run)
    state = {**_base_state(run), "dispatch_task_ids": [node_task_ids["compliance_analysis"]]}

    sends = await dispatch_specialists(state)

    assert len(sends) == 1
    assert sends[0].node == "compliance_analysis"
    assert sends[0].arg["task_id"] == node_task_ids["compliance_analysis"]


async def test_dispatch_specialists_preserves_shared_state_in_each_payload():
    run = await _make_run()
    node_task_ids = await _make_dispatch_tasks(run)
    state = {
        **_base_state(run),
        "status": "running_specialists",
        "dispatch_task_ids": list(node_task_ids.values()),
    }

    sends = await dispatch_specialists(state)

    for send in sends:
        assert send.arg["status"] == "running_specialists"


# I6 cancellation enforcement - three independent checks (job-wrapper level is
# covered separately in test_graph_execution.py, since that needs
# run_workflow/resume_workflow, not bare node calls).


async def _cancel(run: WorkflowRun) -> None:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(run.tender_id)
    assert tender is not None
    assert tender.created_by is not None
    await workflow_service.cancel_workflow_run(run.id, tender.organization_id, tender.created_by)


async def test_dispatch_specialists_sends_nothing_for_a_cancelled_run():
    run = await _make_run()
    await _cancel(run)
    state = {**_base_state(run), "dispatch_task_ids": ["task-a", "task-b", "task-c"]}

    sends = await dispatch_specialists(state)

    assert sends == []


async def test_requirement_gate_node_opens_no_gate_for_a_cancelled_run(monkeypatch):
    interrupt_called = False

    def _fail_if_called(payload):
        nonlocal interrupt_called
        interrupt_called = True
        return {"decision": "approve", "notes": None}

    monkeypatch.setattr(requirement, "interrupt", _fail_if_called)
    run = await _make_run()
    await _cancel(run)

    result = await requirement.requirement_gate_node(_base_state(run))

    assert result == {"status": "rejected"}
    assert interrupt_called is False, "a cancelled run must not open interrupt() at all"
    async with UnitOfWork() as uow:
        gates = await uow.gates.list_for_run(run.id)
        updated_run = await uow.workflow.get_run(run.id)
    assert gates == []
    assert updated_run is not None
    assert updated_run.status == "cancelled", "must not be overwritten to 'failed'"
