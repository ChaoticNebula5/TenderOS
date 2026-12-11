"""PR 59 (B10), build step 1: the send-back topology spike.

The real graph (build_graph, the real routers, the real edges and the real
Send fan-in) with every node replaced by a stub, run on LangGraph's
in-memory checkpointer through interrupt and Command(resume=...) exactly as
jobs/workflow.py drives it. No database, no model.

What it proves, before any real step is wired:
- each of the five send-backs loops gate -> cost check -> its step -> the
  same review, reopened as a new gate key, and runs nothing else;
- a specialist send-back Sends one specialist, the join fires once, and no
  other specialist runs (specialist_join has one plain edge per branch, so
  it fires once per superstep in which any branch wrote; it never waits for
  all three);
- nothing replays (the B7 hazard): every trace is compared whole, so a node
  run twice, or a gate decided twice, fails the comparison;
- a step that finds its run ended stops the graph there (decision 16).

The stubs stand in for the nodes only. The dispatch edge is stubbed too,
because the real one reads tasks from the database; the stub keeps its
contract (one Send per id in dispatch_task_ids, through the real
_TASK_TYPE_TO_NODE map).
"""

import uuid
from dataclasses import dataclass, field
from types import SimpleNamespace

import pytest
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command, Send, interrupt
from tenderos_backend.orchestration import graph as graph_module
from tenderos_backend.orchestration.gates import (
    SEND_BACK_GATE_TYPES,
    SEND_BACK_TASK_TYPES,
    cost_budget_gate_key,
    derive_gate_key,
    reopened_send_back_number,
)
from tenderos_backend.orchestration.nodes import readiness as readiness_module
from tenderos_backend.orchestration.nodes.specialist_dispatch import _TASK_TYPE_TO_NODE

SPECIALISTS = ("commercial_analysis", "compliance_analysis", "talent_analysis")
ALL_TASK_TYPES = ["compliance_analysis", "talent_analysis", "commercial_validation"]


@dataclass
class World:
    """What the stubs see and record. `trace` holds one entry per node run
    (a gate's entry is written once its decision comes back, as
    "gate_type=decision"; a cost check with no gate writes
    "cost_budget_gate"). `opened` holds each gate key the first time a gate
    node finds no row for it, as the real nodes' get_by_key/create does."""

    red_team_results: list[list[str]] = field(default_factory=lambda: [[]])
    over_budget: bool = False
    # (node name, nth run of it) whose run finds the run ended.
    end_at: tuple[str, int] | None = None
    trace: list[str] = field(default_factory=list)
    opened: list[str] = field(default_factory=list)
    runs: dict[str, int] = field(default_factory=dict)
    # state["send_back"] as final_gate saw it when it opened ("unset" until
    # it opens).
    send_back_at_sign_off: object = "unset"

    def run(self, name: str) -> bool:
        """Record a step's run; True when this run finds the run ended."""
        self.trace.append(name)
        self.runs[name] = self.runs.get(name, 0) + 1
        return self.end_at == (name, self.runs[name])

    def open(self, key: str) -> None:
        if key not in self.opened:
            self.opened.append(key)


def _gate(world: World, gate_type: str):
    async def node(state):
        key = derive_gate_key(
            gate_type, state["plan_version"], reopened_send_back_number(state, gate_type)
        )
        world.open(key)
        if gate_type == "final_readiness":
            world.send_back_at_sign_off = state.get("send_back")
        decision = interrupt({"gate_type": gate_type, "gate_key": key})
        world.trace.append(f"{gate_type}={decision['decision']}")
        if decision["decision"] == "reject":
            return {"status": "rejected"}
        if decision["decision"] == "request_changes":
            if gate_type not in SEND_BACK_GATE_TYPES:
                # Sign-off: unchanged in PR 59, the run ends.
                return {"status": "changes_requested"}
            return {
                "status": "running_specialists",
                "send_back": {
                    "gate_type": gate_type,
                    "gate_id": key,
                    "number": decision["send_back_number"],
                },
            }
        return {"status": "running_specialists", "send_back": None}

    return node


def _cost_gate(world: World):
    async def node(state):
        if not world.over_budget:
            world.trace.append("cost_budget_gate")
            return {}
        key = cost_budget_gate_key(state)
        world.open(key)
        decision = interrupt({"gate_type": "cost_budget", "gate_key": key})
        world.trace.append(f"cost_budget={decision['decision']}")
        if decision["decision"] == "reject":
            return {"status": "rejected"}
        return {}

    return node


def _step(world: World, name: str, result: dict | None = None):
    async def node(state):
        if world.run(name):
            return {"run_ended": True}
        return dict(result or {})

    return node


def _specialist(world: World, name: str):
    async def node(state):
        if world.run(name):
            return {"run_ended": True}
        return {"completed_task_ids": [state["task_id"]]}

    return node


def _dispatch_node(world: World):
    # Step 4's job, stubbed: on a specialist send-back, dispatch only the
    # one specialist's task. Otherwise dispatch_task_ids is what the
    # supervisor or targeted_replan set.
    async def node(state):
        world.run("specialist_dispatch")
        send_back = state.get("send_back")
        if send_back is not None:
            return {"dispatch_task_ids": [SEND_BACK_TASK_TYPES[send_back["gate_type"]]]}
        return {}

    return node


async def _dispatch_edge(state):
    return [
        Send(_TASK_TYPE_TO_NODE[task_type], {**state, "task_id": task_type})
        for task_type in state["dispatch_task_ids"]
    ]


def _red_team(world: World):
    async def node(state):
        if world.run("red_team"):
            return {"run_ended": True}
        findings = world.red_team_results.pop(0) if world.red_team_results else []
        return {"open_critical_finding_ids": findings}

    return node


def _targeted_replan(world: World):
    async def node(state):
        world.run("targeted_replan")
        return {
            "revision_count": state["revision_count"] + 1,
            "revision_dispatch_target": "specialist_dispatch",
            "dispatch_task_ids": ["compliance_analysis"],
            "pre_revision_finding_ids": list(state["open_critical_finding_ids"]),
        }

    return node


def _readiness(world: World):
    # The real readiness_generation_node, with its two database calls
    # faked: its own return value (it clears send_back) is under test.
    async def node(state):
        world.run("readiness_generation")
        return await readiness_module.readiness_generation_node(state)

    return node


@pytest.fixture
def stubbed(monkeypatch):
    """Patch every node build_graph wires in with a stub, and return a
    factory for (graph, world). build_graph reads these module names when
    it is called, so the topology under test is the real one."""

    async def _no_status(*_args, **_kwargs):
        return None

    async def _report(_tender_id):
        return SimpleNamespace(report_id=uuid.UUID(int=7))

    monkeypatch.setattr(readiness_module, "sync_run_status", _no_status)
    monkeypatch.setattr(readiness_module, "evaluate_readiness", _report)

    def make(world: World):
        stubs = {
            "load_context_node": _step(world, "load_context"),
            "supervisor_node": _step(
                world, "supervisor", {"dispatch_task_ids": list(ALL_TASK_TYPES)}
            ),
            "requirement_extraction_node": _step(world, "requirement_extraction"),
            "requirement_gate_node": _gate(world, "requirement_review"),
            "cost_budget_gate_node": _cost_gate(world),
            "specialist_dispatch_node": _dispatch_node(world),
            "dispatch_specialists": _dispatch_edge,
            "compliance_analysis_node": _specialist(world, "compliance_analysis"),
            "talent_analysis_node": _specialist(world, "talent_analysis"),
            "commercial_analysis_node": _specialist(world, "commercial_analysis"),
            "specialist_join_node": _step(world, "specialist_join"),
            "compliance_gate_node": _gate(world, "compliance_review"),
            "resource_selection_gate_node": _gate(world, "resource_selection"),
            "commercial_approval_gate_node": _gate(world, "commercial_approval"),
            "proposal_drafting_node": _step(world, "proposal_drafting"),
            "project_graph_node": _step(world, "project_graph"),
            "red_team_node": _red_team(world),
            "targeted_replan_node": _targeted_replan(world),
            "finding_gate_node": _gate(world, "finding_resolution"),
            "readiness_generation_node": _readiness(world),
            "final_gate_node": _gate(world, "final_readiness"),
        }
        for name, stub in stubs.items():
            monkeypatch.setattr(graph_module, name, stub)
        return graph_module.build_graph(InMemorySaver())

    return make


def _initial(**overrides) -> dict:
    base = {
        # Fixed made-up UUIDs: the real readiness node parses these two.
        "tender_id": str(uuid.UUID(int=1)),
        "organization_id": str(uuid.UUID(int=2)),
        "workflow_run_id": str(uuid.UUID(int=3)),
        "langgraph_thread_id": "thread",
        "status": "queued",
        "plan_version": 1,
        "active_gate_id": None,
        "revision_count": 0,
        "max_revisions": 0,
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
    return {**base, **overrides}


async def _drive(graph, decisions: dict[str, str] | None = None, **initial):
    """Run to the end, answering each interrupt by its gate key (approve
    unless `decisions` says otherwise), resuming by interrupt id as
    jobs/workflow.py does. A send-back's number is its count in the run,
    as the decision transaction will derive it (D6)."""
    decisions = decisions or {}
    config = {"configurable": {"thread_id": "spike"}}
    await graph.ainvoke(_initial(**initial), config)
    send_backs = 0
    for _ in range(40):
        snapshot = await graph.aget_state(config)
        if not snapshot.interrupts:
            return snapshot
        assert len(snapshot.interrupts) == 1, "one review open at a time"
        (pending,) = snapshot.interrupts
        decision = decisions.get(pending.value["gate_key"], "approve")
        payload: dict = {"decision": decision}
        if decision == "request_changes":
            send_backs += 1
            payload["send_back_number"] = send_backs
        await graph.ainvoke(Command(resume={pending.id: payload}), config)
    raise AssertionError("the graph did not finish in 40 decisions")


def _normalised(trace: list[str]) -> list[str]:
    """Sort each run of consecutive specialists: they share one superstep,
    so their order within it is not fixed."""
    out: list[str] = []
    batch: list[str] = []
    for entry in trace:
        if entry in SPECIALISTS:
            batch.append(entry)
            continue
        out.extend(sorted(batch))
        batch = []
        out.append(entry)
    out.extend(sorted(batch))
    return out


HEAD = ["load_context", "supervisor", "requirement_extraction"]
FAN_OUT = ["cost_budget_gate", "specialist_dispatch", *SPECIALISTS, "specialist_join"]
TAIL = ["proposal_drafting", "project_graph", "red_team"]
END_CLEAN = ["readiness_generation", "final_readiness=approve"]
FIRST_KEYS = [
    "requirement_review:plan-1",
    "compliance_review:plan-1",
    "resource_selection:plan-1",
    "commercial_approval:plan-1",
    "final_readiness:plan-1",
]


# --- the join's wiring --------------------------------------------------------


def test_specialist_join_is_one_edge_per_branch(stubbed):
    builder = stubbed(World()).builder
    into_join = {(start, end) for start, end in builder.edges if end == "specialist_join"}
    assert into_join == {
        ("compliance_analysis", "specialist_join"),
        ("talent_analysis", "specialist_join"),
        ("commercial_analysis", "specialist_join"),
    }
    # No waiting edge (add_edge([a, b, c], join)), which would make the join
    # wait for all three branches and never fire after a single Send.
    assert not any(end == "specialist_join" for _starts, end in builder.waiting_edges)


# --- the baseline -----------------------------------------------------------


@pytest.mark.asyncio
async def test_first_pass_without_a_send_back(stubbed):
    world = World()
    snapshot = await _drive(stubbed(world))
    assert _normalised(world.trace) == [
        *HEAD,
        "requirement_review=approve",
        *FAN_OUT,
        "compliance_review=approve",
        "resource_selection=approve",
        "commercial_approval=approve",
        *TAIL,
        *END_CLEAN,
    ]
    assert world.opened == FIRST_KEYS
    assert snapshot.next == ()


# --- each send-back's loop ------------------------------------------------------


@pytest.mark.asyncio
async def test_requirements_send_back_loop(stubbed):
    world = World()
    await _drive(stubbed(world), {"requirement_review:plan-1": "request_changes"})
    assert _normalised(world.trace) == [
        *HEAD,
        "requirement_review=request_changes",
        "cost_budget_gate",
        "requirement_extraction",
        "requirement_review=approve",
        *FAN_OUT,
        "compliance_review=approve",
        "resource_selection=approve",
        "commercial_approval=approve",
        *TAIL,
        *END_CLEAN,
    ]
    assert world.opened == [
        "requirement_review:plan-1",
        "requirement_review:plan-1:sb-1",
        *FIRST_KEYS[1:],
    ]


@pytest.mark.asyncio
async def test_compliance_send_back_then_team_and_pricing(stubbed):
    world = World()
    await _drive(stubbed(world), {"compliance_review:plan-1": "request_changes"})
    assert _normalised(world.trace) == [
        *HEAD,
        "requirement_review=approve",
        *FAN_OUT,
        "compliance_review=request_changes",
        "cost_budget_gate",
        "specialist_dispatch",
        "compliance_analysis",
        "specialist_join",
        "compliance_review=approve",
        # Team and Pricing open next as on a first pass, over the first
        # pass's results: talent and commercial are not run again.
        "resource_selection=approve",
        "commercial_approval=approve",
        *TAIL,
        *END_CLEAN,
    ]
    assert world.opened == [
        "requirement_review:plan-1",
        "compliance_review:plan-1",
        "compliance_review:plan-1:sb-1",
        "resource_selection:plan-1",
        "commercial_approval:plan-1",
        "final_readiness:plan-1",
    ]


@pytest.mark.asyncio
async def test_team_send_back_loop(stubbed):
    world = World()
    await _drive(stubbed(world), {"resource_selection:plan-1": "request_changes"})
    assert _normalised(world.trace) == [
        *HEAD,
        "requirement_review=approve",
        *FAN_OUT,
        "compliance_review=approve",
        "resource_selection=request_changes",
        "cost_budget_gate",
        "specialist_dispatch",
        "talent_analysis",
        "specialist_join",
        "resource_selection=approve",
        "commercial_approval=approve",
        *TAIL,
        *END_CLEAN,
    ]
    assert "resource_selection:plan-1:sb-1" in world.opened


@pytest.mark.asyncio
async def test_pricing_send_back_loop(stubbed):
    world = World()
    await _drive(stubbed(world), {"commercial_approval:plan-1": "request_changes"})
    assert _normalised(world.trace) == [
        *HEAD,
        "requirement_review=approve",
        *FAN_OUT,
        "compliance_review=approve",
        "resource_selection=approve",
        "commercial_approval=request_changes",
        "cost_budget_gate",
        "specialist_dispatch",
        "commercial_analysis",
        "specialist_join",
        "commercial_approval=approve",
        *TAIL,
        *END_CLEAN,
    ]
    assert "commercial_approval:plan-1:sb-1" in world.opened


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("gate_key", "specialist"),
    [
        ("compliance_review:plan-1", "compliance_analysis"),
        ("resource_selection:plan-1", "talent_analysis"),
        ("commercial_approval:plan-1", "commercial_analysis"),
    ],
)
async def test_send_back_no_fan_in_replay(stubbed, gate_key, specialist):
    world = World()
    await _drive(stubbed(world), {gate_key: "request_changes"})
    # The sent-back specialist ran twice (first pass, send-back), each of
    # the other two once, and the join twice: once per Send superstep.
    for name in SPECIALISTS:
        assert world.runs[name] == (2 if name == specialist else 1), name
    assert world.runs["specialist_join"] == 2
    assert world.runs["specialist_dispatch"] == 2


@pytest.mark.asyncio
async def test_final_check_send_back_with_critical_findings_left(stubbed):
    world = World(red_team_results=[["f1"], ["f1"]])
    await _drive(stubbed(world), {"finding_resolution:plan-1": "request_changes"})
    assert _normalised(world.trace) == [
        *HEAD,
        "requirement_review=approve",
        *FAN_OUT,
        "compliance_review=approve",
        "resource_selection=approve",
        "commercial_approval=approve",
        *TAIL,
        "finding_resolution=request_changes",
        "cost_budget_gate",
        *TAIL,
        "finding_resolution=approve",
        *END_CLEAN,
    ]
    assert world.opened[-3:] == [
        "finding_resolution:plan-1",
        "finding_resolution:plan-1:sb-1",
        "final_readiness:plan-1",
    ]


@pytest.mark.asyncio
async def test_final_check_send_back_with_none_left_goes_to_readiness(stubbed):
    world = World(red_team_results=[["f1"], []])
    await _drive(stubbed(world), {"finding_resolution:plan-1": "request_changes"})
    assert _normalised(world.trace) == [
        *HEAD,
        "requirement_review=approve",
        *FAN_OUT,
        "compliance_review=approve",
        "resource_selection=approve",
        "commercial_approval=approve",
        *TAIL,
        "finding_resolution=request_changes",
        "cost_budget_gate",
        *TAIL,
        *END_CLEAN,
    ]
    assert "finding_resolution:plan-1:sb-1" not in world.opened


@pytest.mark.asyncio
async def test_final_check_send_back_after_a_red_team_revision(stubbed):
    # A revision leaves revision_dispatch_target = specialist_dispatch in
    # the state. The send-back's cost check must still go to drafting, and
    # the send-back must not move revision_count (decision 7).
    world = World(red_team_results=[["f1"], ["f2"], ["f2"]])
    snapshot = await _drive(
        stubbed(world), {"finding_resolution:plan-1": "request_changes"}, max_revisions=1
    )
    assert _normalised(world.trace) == [
        *HEAD,
        "requirement_review=approve",
        *FAN_OUT,
        "compliance_review=approve",
        "resource_selection=approve",
        "commercial_approval=approve",
        *TAIL,
        "targeted_replan",
        "cost_budget_gate",
        "specialist_dispatch",
        "compliance_analysis",
        "specialist_join",
        *TAIL,
        "finding_resolution=request_changes",
        "cost_budget_gate",
        *TAIL,
        "finding_resolution=approve",
        *END_CLEAN,
    ]
    assert snapshot.values["revision_count"] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("red_team_results", "reopened"),
    [
        # The reopened Final check approved.
        ([["f1"], ["f1"]], True),
        # A send-back pass with no critical finding left: no review reopens,
        # so no gate decision clears send_back; readiness must.
        ([["f1"], []], False),
    ],
)
async def test_send_back_is_none_when_final_gate_opens(stubbed, red_team_results, reopened):
    world = World(red_team_results=red_team_results)
    await _drive(stubbed(world), {"finding_resolution:plan-1": "request_changes"})
    assert ("finding_resolution:plan-1:sb-1" in world.opened) is reopened
    assert world.send_back_at_sign_off is None


@pytest.mark.asyncio
async def test_send_back_is_none_when_final_gate_opens_after_an_earlier_send_back(stubbed):
    world = World()
    await _drive(stubbed(world), {"compliance_review:plan-1": "request_changes"})
    assert world.send_back_at_sign_off is None


# --- numbering, keys and the cost check -------------------------------------------


@pytest.mark.asyncio
async def test_two_send_backs_each_get_their_own_keys(stubbed):
    world = World(over_budget=True)
    await _drive(
        stubbed(world),
        {
            "compliance_review:plan-1": "request_changes",
            "compliance_review:plan-1:sb-1": "request_changes",
        },
    )
    assert world.opened == [
        "requirement_review:plan-1",
        "cost_budget:plan-1:rev-0",
        "compliance_review:plan-1",
        "cost_budget:plan-1:rev-0:sb-1",
        "compliance_review:plan-1:sb-1",
        "cost_budget:plan-1:rev-0:sb-2",
        "compliance_review:plan-1:sb-2",
        "resource_selection:plan-1",
        "commercial_approval:plan-1",
        "final_readiness:plan-1",
    ]
    assert world.runs["compliance_analysis"] == 3


@pytest.mark.asyncio
async def test_a_stopped_cost_check_ends_the_send_back(stubbed):
    world = World(over_budget=True)
    snapshot = await _drive(
        stubbed(world),
        {
            "compliance_review:plan-1": "request_changes",
            "cost_budget:plan-1:rev-0:sb-1": "reject",
        },
    )
    # Nothing after the Stop: the step never ran, the review did not reopen.
    assert world.trace[-2:] == ["compliance_review=request_changes", "cost_budget=reject"]
    assert world.runs["compliance_analysis"] == 1
    assert "compliance_review:plan-1:sb-1" not in world.opened
    assert snapshot.next == ()


@pytest.mark.asyncio
async def test_reject_on_a_reopened_review_ends_the_run(stubbed):
    world = World()
    snapshot = await _drive(
        stubbed(world),
        {
            "compliance_review:plan-1": "request_changes",
            "compliance_review:plan-1:sb-1": "reject",
        },
    )
    assert world.trace[-1] == "compliance_review=reject"
    assert "resource_selection:plan-1" not in world.opened
    assert snapshot.next == ()


@pytest.mark.asyncio
async def test_sign_off_request_changes_still_ends_the_run(stubbed):
    # D14: sign-off is unchanged in PR 59.
    world = World()
    snapshot = await _drive(stubbed(world), {"final_readiness:plan-1": "request_changes"})
    assert world.trace[-1] == "final_readiness=request_changes"
    assert snapshot.values["status"] == "changes_requested"
    assert snapshot.next == ()


# --- decision 16: a step that found its run ended -----------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("end_at", "decisions", "last", "not_opened"),
    [
        (("requirement_extraction", 1), {}, "requirement_extraction", "requirement_review:plan-1"),
        (("proposal_drafting", 1), {}, "proposal_drafting", "final_readiness:plan-1"),
        (("project_graph", 1), {}, "project_graph", "final_readiness:plan-1"),
        (("red_team", 1), {}, "red_team", "final_readiness:plan-1"),
        # The three specialists share a superstep: the other two finish,
        # the join (a no-op) runs, and the graph ends there, before
        # compliance_gate.
        (("compliance_analysis", 1), {}, "specialist_join", "compliance_review:plan-1"),
        # Inside a send-back: the redo finds the run ended, so the review
        # does not reopen.
        (
            ("requirement_extraction", 2),
            {"requirement_review:plan-1": "request_changes"},
            "requirement_extraction",
            "requirement_review:plan-1:sb-1",
        ),
        (
            ("compliance_analysis", 2),
            {"compliance_review:plan-1": "request_changes"},
            "specialist_join",
            "compliance_review:plan-1:sb-1",
        ),
    ],
)
async def test_run_ended_stops_the_graph_at_the_step(stubbed, end_at, decisions, last, not_opened):
    world = World(end_at=end_at, red_team_results=[["f1"]])
    snapshot = await _drive(stubbed(world), decisions)
    assert world.trace[-1] == last
    assert not_opened not in world.opened
    assert snapshot.next == ()
    assert snapshot.values["run_ended"] is True
