"""PR 59 (B10), build step 1: the send-back routers and key formats, as
pure functions over hand-built state dicts. No database, no graph.

test_send_back_topology.py runs the same routers inside the real topology
with stub nodes; this file pins each router's own precedence rules, which a
topology run can only reach when the earlier steps happen to set the state
up that way.
"""

import pytest
from langgraph.graph import END
from tenderos_backend.orchestration.gates import (
    SEND_BACK_GATE_TYPES,
    SEND_BACK_TASK_TYPES,
    cost_budget_gate_key,
    derive_gate_key,
    reopened_send_back_number,
)
from tenderos_backend.orchestration.routing import (
    route_after_commercial_approval_gate,
    route_after_compliance_gate,
    route_after_cost_budget_gate,
    route_after_finding_gate,
    route_after_proposal_drafting,
    route_after_red_team,
    route_after_requirement_extraction,
    route_after_requirement_gate,
    route_after_resource_selection_gate,
    route_after_specialist_join,
)


def _send_back(gate_type: str, number: int = 1) -> dict:
    return {"gate_type": gate_type, "gate_id": "gate", "number": number}


def _state(**overrides) -> dict:
    base = {"status": "running_specialists", "revision_count": 0, "max_revisions": 2}
    return {**base, **overrides}


# --- keys -------------------------------------------------------------------


def test_gate_key_without_a_send_back_is_unchanged():
    # Every gate row written before PR 59 keeps its key.
    assert derive_gate_key("compliance_review", 3) == "compliance_review:plan-3"
    assert derive_gate_key("compliance_review", 3, None) == "compliance_review:plan-3"


def test_reopened_gate_key_carries_the_send_back_number():
    assert derive_gate_key("compliance_review", 3, 2) == "compliance_review:plan-3:sb-2"


def test_only_the_sent_back_review_reopens():
    state = _state(send_back=_send_back("compliance_review", 2))
    assert reopened_send_back_number(state, "compliance_review") == 2
    # Team and Pricing open next as on a first pass: their first key.
    assert reopened_send_back_number(state, "resource_selection") is None
    assert reopened_send_back_number(_state(), "compliance_review") is None
    assert reopened_send_back_number(_state(send_back=None), "compliance_review") is None


def test_cost_budget_gate_key():
    # Without a send-back: the key from before PR 59, byte for byte.
    assert cost_budget_gate_key({"plan_version": 1, "revision_count": 0}) == (
        "cost_budget:plan-1:rev-0"
    )
    assert cost_budget_gate_key({"plan_version": 1}) == "cost_budget:plan-1:rev-0"
    assert cost_budget_gate_key({"plan_version": 2, "revision_count": 1, "send_back": None}) == (
        "cost_budget:plan-2:rev-1"
    )
    # Each send-back's cost check has its own key: send-backs never move
    # revision_count, so it alone cannot tell two of them apart (D5).
    first = cost_budget_gate_key(
        {"plan_version": 1, "revision_count": 0, "send_back": _send_back("compliance_review", 1)}
    )
    second = cost_budget_gate_key(
        {"plan_version": 1, "revision_count": 0, "send_back": _send_back("compliance_review", 2)}
    )
    assert first == "cost_budget:plan-1:rev-0:sb-1"
    assert second == "cost_budget:plan-1:rev-0:sb-2"


def test_the_send_back_reviews_and_their_task_types():
    # The cost budget gate is Approve or Stop only. PR 60: the sign-off too,
    # sent back to the step its decision picks (it has no step of its own).
    assert set(SEND_BACK_GATE_TYPES) == {
        "commercial_approval",
        "compliance_review",
        "final_readiness",
        "finding_resolution",
        "requirement_review",
        "resource_selection",
    }
    # The Final check's steps (drafting, red team) have no task rows, and the
    # sign-off's tasks are its pick's (REDO_TASK_TYPES), not its own.
    assert set(SEND_BACK_TASK_TYPES) == set(SEND_BACK_GATE_TYPES) - {
        "finding_resolution",
        "final_readiness",
    }


# --- each gate's router -----------------------------------------------------


@pytest.mark.parametrize(
    ("router", "gate_type", "forward"),
    [
        (route_after_compliance_gate, "compliance_review", "resource_selection_gate"),
        (route_after_resource_selection_gate, "resource_selection", "commercial_approval_gate"),
        (route_after_commercial_approval_gate, "commercial_approval", "proposal_drafting"),
        (route_after_finding_gate, "finding_resolution", "readiness_generation"),
    ],
)
def test_a_sent_back_gate_loops_to_the_cost_check(router, gate_type, forward):
    assert router(_state(send_back=_send_back(gate_type))) == "cost_budget_gate"
    # Approved (send_back cleared, or absent on a run from before PR 59).
    assert router(_state(send_back=None)) == forward
    assert router(_state()) == forward
    # A send-back belonging to another review is not this gate's.
    other = "requirement_review"
    assert router(_state(send_back=_send_back(other))) == forward
    # Reject still ends the run, and so does today's changes_requested.
    assert router(_state(status="rejected", send_back=_send_back(gate_type))) == END
    assert router(_state(status="changes_requested")) == END


def test_requirement_gate_goes_to_the_cost_check_either_way():
    # Forward and send-back both pass the cost check first; the cost
    # router tells them apart.
    assert route_after_requirement_gate(_state()) == "cost_budget_gate"
    assert (
        route_after_requirement_gate(_state(send_back=_send_back("requirement_review")))
        == "cost_budget_gate"
    )


# --- the cost check ---------------------------------------------------------


@pytest.mark.parametrize(
    ("gate_type", "step"),
    [
        ("requirement_review", "requirement_extraction"),
        ("compliance_review", "specialist_dispatch"),
        ("resource_selection", "specialist_dispatch"),
        ("commercial_approval", "specialist_dispatch"),
        ("finding_resolution", "proposal_drafting"),
    ],
)
def test_cost_check_in_a_send_back_loop_goes_to_the_step(gate_type, step):
    assert route_after_cost_budget_gate(_state(send_back=_send_back(gate_type))) == step


def test_cost_check_send_back_comes_before_a_left_over_revision_target():
    # A red-team revision leaves revision_dispatch_target in the state for
    # the rest of the run. A Final check send-back after it must redraft,
    # not dispatch specialists.
    state = _state(
        revision_count=1,
        revision_dispatch_target="specialist_dispatch",
        send_back=_send_back("finding_resolution"),
    )
    assert route_after_cost_budget_gate(state) == "proposal_drafting"


def test_a_stopped_cost_check_ends_a_send_back_loop():
    # D5: a refused cost check is a Stop; the step never runs.
    state = _state(status="rejected", send_back=_send_back("compliance_review"))
    assert route_after_cost_budget_gate(state) == END


# --- the join ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("gate_type", "gate_node"),
    [
        ("compliance_review", "compliance_gate"),
        ("resource_selection", "resource_selection_gate"),
        ("commercial_approval", "commercial_approval_gate"),
    ],
)
def test_route_after_specialist_join_send_back_first(gate_type, gate_node):
    assert route_after_specialist_join(_state(send_back=_send_back(gate_type))) == gate_node
    # Checked before revision_count (PR 60's sign-off send-back can come
    # after red-team revisions).
    assert (
        route_after_specialist_join(_state(revision_count=1, send_back=_send_back(gate_type)))
        == gate_node
    )


def test_route_after_specialist_join_without_a_send_back_is_unchanged():
    assert route_after_specialist_join(_state()) == "compliance_gate"
    assert route_after_specialist_join(_state(send_back=None)) == "compliance_gate"
    assert route_after_specialist_join(_state(revision_count=1)) == "proposal_drafting"


# --- the red team -----------------------------------------------------------


def test_final_check_send_back_pass_reopens_the_final_check_without_a_revision():
    sent_back = _send_back("finding_resolution")
    # Critical findings left: the Final check reopens, even with revisions
    # to spare (no targeted_replan on a send-back's pass, D13).
    state = _state(revision_count=0, open_critical_finding_ids=["f"], send_back=sent_back)
    assert route_after_red_team(state) == "finding_gate"
    # None left: readiness, as on any pass.
    assert route_after_red_team(_state(open_critical_finding_ids=[], send_back=sent_back)) == (
        "readiness_generation"
    )
    # Without a send-back the revision loop is unchanged.
    assert route_after_red_team(_state(open_critical_finding_ids=["f"])) == "targeted_replan"


# --- decision 16: a step that found its run ended ---------------------------


@pytest.mark.parametrize(
    ("router", "forward"),
    [
        (route_after_requirement_extraction, "requirement_gate"),
        (route_after_proposal_drafting, "project_graph"),
    ],
)
def test_a_plain_step_that_found_its_run_ended_ends_the_graph(router, forward):
    assert router(_state(run_ended=True)) == END
    assert router(_state(run_ended=False)) == forward
    assert router(_state()) == forward


def test_the_join_ends_the_graph_on_run_ended():
    # The red team has no run-ended check: neither project_graph nor
    # red_team returns run_ended, and every step that does is followed by a
    # router that ends the graph at once.
    assert route_after_specialist_join(_state(run_ended=True)) == END
    assert (
        route_after_specialist_join(
            _state(run_ended=True, send_back=_send_back("compliance_review"))
        )
        == END
    )
