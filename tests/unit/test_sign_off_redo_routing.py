"""PR 60 (B10), build step 1: the sign-off redo's tables, keys, helpers and
routers, as pure functions over hand-built state dicts. No database, no
graph.

test_send_back_topology.py runs the same code inside the real topology with
stub nodes; this file pins each rule's own precedence, including cases a
topology run reaches only when earlier steps set the state up that way.
PR 59's own rules are pinned in test_send_back_routing.py; every state here
without sign_off_redo must still route as that file says.
"""

import pytest
from langgraph.graph import END
from tenderos_backend.domain.services import gate_service
from tenderos_backend.orchestration.gates import (
    REDO_ALWAYS_REOPENS,
    REDO_ENTRY_NODE,
    REDO_REOPENS,
    REDO_TASK_TYPES,
    SEND_BACK_TASK_TYPES,
    SIGN_OFF_REDO_STATUS,
    SIGN_OFF_STEP_REVIEW,
    SIGN_OFF_STEPS,
    Reopening,
    approved_update,
    cost_budget_gate_key,
    redo_entered_update,
    redo_task_types,
    reopened_payload_fields,
    reopened_send_back_number,
    reopening,
    send_back_step_for,
    send_back_steps_offered,
    sign_off_send_back_update,
)
from tenderos_backend.orchestration.routing import (
    _POST_JOIN_GATES,
    route_after_commercial_approval_gate,
    route_after_compliance_gate,
    route_after_cost_budget_gate,
    route_after_final_gate,
    route_after_red_team,
    route_after_resource_selection_gate,
    route_after_specialist_join,
)


def _redo(from_step: str, number: int = 1, entered: bool = True) -> dict:
    return {"gate_id": "sign-off", "number": number, "from_step": from_step, "entered": entered}


def _send_back(gate_type: str, number: int = 2) -> dict:
    return {"gate_type": gate_type, "gate_id": "review", "number": number}


def _state(**overrides) -> dict:
    base = {
        "status": "running_specialists",
        "plan_version": 1,
        "revision_count": 0,
        "max_revisions": 2,
    }
    return {**base, **overrides}


# --- the tables -------------------------------------------------------------


def test_the_sign_off_steps_and_their_tables():
    assert SIGN_OFF_STEPS == ("requirements", "compliance", "team", "pricing", "proposal")
    for table in (REDO_ENTRY_NODE, REDO_TASK_TYPES, REDO_REOPENS, SIGN_OFF_REDO_STATUS):
        assert tuple(table) == SIGN_OFF_STEPS


def test_redo_reopens_only_the_reviews_whose_step_runs_again():
    # D6(b), as approved on 11 Dec.
    assert REDO_REOPENS == {
        "requirements": ("requirement_review", "compliance_review", "resource_selection"),
        "compliance": ("compliance_review",),
        "team": ("resource_selection",),
        "pricing": ("commercial_approval",),
        "proposal": (),
    }
    assert REDO_ALWAYS_REOPENS == ("finding_resolution", "final_readiness")


def test_redo_task_types():
    # D5(c): commercial validation reads no requirements.
    assert REDO_TASK_TYPES == {
        "requirements": ("compliance_analysis", "talent_analysis"),
        "compliance": ("compliance_analysis",),
        "team": ("talent_analysis",),
        "pricing": ("commercial_validation",),
        "proposal": (),
    }


# --- reopen numbers and payloads --------------------------------------------


@pytest.mark.parametrize("from_step", SIGN_OFF_STEPS)
def test_reopened_number_in_a_redo(from_step):
    state = _state(sign_off_redo=_redo(from_step, number=3))
    for gate_type in (
        "commercial_approval",
        "compliance_review",
        "requirement_review",
        "resource_selection",
    ):
        expected = 3 if gate_type in REDO_REOPENS[from_step] else None
        assert reopened_send_back_number(state, gate_type) == expected, gate_type
    assert reopened_send_back_number(state, "finding_resolution") == 3
    assert reopened_send_back_number(state, "final_readiness") == 3
    assert reopened_send_back_number(state, "cost_budget") is None


def test_a_send_back_inside_a_redo_comes_first():
    state = _state(
        sign_off_redo=_redo("requirements", number=1),
        send_back=_send_back("compliance_review", number=2),
    )
    assert reopened_send_back_number(state, "compliance_review") == 2
    assert reopened_payload_fields(state, "compliance_review") == {
        "reopened_from": "review",
        "send_back_number": 2,
    }
    # Other reviews the redo reopens keep the redo's number.
    assert reopened_send_back_number(state, "resource_selection") == 1


def test_a_reopened_review_in_a_redo_names_the_sign_off():
    state = _state(sign_off_redo=_redo("team", number=4))
    assert reopened_payload_fields(state, "resource_selection") == {
        "reopened_from": "sign-off",
        "send_back_number": 4,
    }
    assert reopened_payload_fields(state, "commercial_approval") == {}
    assert reopened_payload_fields(_state(), "resource_selection") == {}


@pytest.mark.parametrize("from_step", SIGN_OFF_STEPS)
def test_approving_a_reopened_review_leaves_the_redo_alone(from_step):
    """Mutation 15: only the reopened sign-off ends a redo (final_gate_node).
    Approving a review the redo reopened clears send_back and returns no
    sign_off_redo key, so the checkpoint keeps the redo and the next router
    still sees it; a review sent back inside the redo ends its own loop
    only."""
    state = _state(sign_off_redo=_redo(from_step))
    for gate_type in (*REDO_REOPENS[from_step], "finding_resolution"):
        assert approved_update(state, gate_type) == {"send_back": None}, gate_type
    nested = _state(
        sign_off_redo=_redo(from_step), send_back=_send_back("compliance_review", number=2)
    )
    assert approved_update(nested, "compliance_review") == {"send_back": None}


# --- the cost check's key ---------------------------------------------------


def test_cost_budget_gate_key_in_a_redo():
    entry = _state(sign_off_redo=_redo("requirements", number=2, entered=False))
    second = _state(sign_off_redo=_redo("requirements", number=2, entered=True))
    assert cost_budget_gate_key(entry) == "cost_budget:plan-1:rev-0:sb-2"
    assert cost_budget_gate_key(second) == "cost_budget:plan-1:rev-0:sb-2:specialists"
    # Named in full: an entered redo from another step has no second check
    # and never takes the suffix.
    for step in ("compliance", "team", "pricing", "proposal"):
        assert cost_budget_gate_key(_state(sign_off_redo=_redo(step, number=2))) == (
            "cost_budget:plan-1:rev-0:sb-2"
        )
    # A send-back inside the redo keys on its own number.
    nested = _state(sign_off_redo=_redo("requirements", 1), send_back=_send_back("x", 3))
    assert cost_budget_gate_key(nested) == "cost_budget:plan-1:rev-0:sb-3"
    # No redo: the key from before PR 60, byte for byte.
    assert cost_budget_gate_key(_state(sign_off_redo=None)) == "cost_budget:plan-1:rev-0"


# --- the helpers the nodes will call ------------------------------------------


@pytest.mark.parametrize("step", SIGN_OFF_STEPS)
def test_sign_off_send_back_update(step):
    update = sign_off_send_back_update(
        "sign-off", {"decision": "request_changes", "send_back_number": 2, "send_back_to": step}
    )
    assert update == {
        "status": SIGN_OFF_REDO_STATUS[step],
        "sign_off_redo": {"gate_id": "sign-off", "number": 2, "from_step": step, "entered": False},
    }
    # Outside the halt set, so the final gate's router takes the redo.
    assert route_after_final_gate(_state(**update)) == "cost_budget_gate"


@pytest.mark.parametrize("step", SIGN_OFF_STEPS)
def test_only_the_entry_node_marks_the_redo_entered(step):
    state = _state(sign_off_redo=_redo(step, entered=False))
    for node in ("requirement_extraction", "specialist_dispatch", "proposal_drafting"):
        update = redo_entered_update(state, node)
        if node == REDO_ENTRY_NODE[step]:
            assert update == {"sign_off_redo": _redo(step, entered=True)}
        else:
            assert update == {}
    # Already entered, or no redo: nothing.
    entered = _state(sign_off_redo=_redo(step, entered=True))
    assert redo_entered_update(entered, REDO_ENTRY_NODE[step]) == {}
    assert redo_entered_update(_state(), REDO_ENTRY_NODE[step]) == {}


def test_redo_task_types_yield_to_a_send_back():
    redo = _redo("requirements")
    assert redo_task_types(_state(sign_off_redo=redo)) == (
        "compliance_analysis",
        "talent_analysis",
    )
    nested = _state(sign_off_redo=redo, send_back=_send_back("compliance_review"))
    assert redo_task_types(nested) == ()
    assert redo_task_types(_state()) == ()


# --- the routers ------------------------------------------------------------


@pytest.mark.parametrize(
    ("step", "node"),
    [
        ("requirements", "requirement_extraction"),
        ("compliance", "specialist_dispatch"),
        ("team", "specialist_dispatch"),
        ("pricing", "specialist_dispatch"),
        ("proposal", "proposal_drafting"),
    ],
)
def test_route_after_cost_budget_gate_enters_the_redo(step, node):
    # Before revision_dispatch_target, which a revision leaves set.
    state = _state(
        sign_off_redo=_redo(step, entered=False), revision_dispatch_target="proposal_drafting"
    )
    assert route_after_cost_budget_gate(state) == node


def test_route_after_cost_budget_gate_second_check_is_named_in_full():
    state = _state(
        sign_off_redo=_redo("requirements", entered=True),
        revision_dispatch_target="proposal_drafting",
    )
    assert route_after_cost_budget_gate(state) == "specialist_dispatch"
    # Another step's entered redo is not this case: today's rule applies.
    other = _state(
        sign_off_redo=_redo("compliance", entered=True),
        revision_dispatch_target="proposal_drafting",
    )
    assert route_after_cost_budget_gate(other) == "proposal_drafting"


def test_route_after_cost_budget_gate_send_back_and_halt_come_first():
    nested = _state(sign_off_redo=_redo("requirements"), send_back=_send_back("compliance_review"))
    assert route_after_cost_budget_gate(nested) == "specialist_dispatch"
    nested_req = _state(
        sign_off_redo=_redo("compliance", entered=True),
        send_back=_send_back("requirement_review"),
    )
    assert route_after_cost_budget_gate(nested_req) == "requirement_extraction"
    stopped = _state(status="rejected", sign_off_redo=_redo("requirements", entered=False))
    assert route_after_cost_budget_gate(stopped) == END


@pytest.mark.parametrize(
    ("step", "first"),
    [
        ("requirements", "compliance_gate"),
        ("compliance", "compliance_gate"),
        ("team", "resource_selection_gate"),
        ("pricing", "commercial_approval_gate"),
    ],
)
def test_route_after_specialist_join_in_a_redo(step, first):
    assert route_after_specialist_join(_state(sign_off_redo=_redo(step))) == first
    # Before revision_count.
    state = _state(sign_off_redo=_redo(step), revision_count=1)
    assert route_after_specialist_join(state) == first
    # run_ended and a specialist's send-back still come first.
    assert route_after_specialist_join(_state(sign_off_redo=_redo(step), run_ended=True)) == END
    nested = _state(sign_off_redo=_redo(step), send_back=_send_back("resource_selection"))
    assert route_after_specialist_join(nested) == "resource_selection_gate"


@pytest.mark.parametrize(
    ("step", "after_compliance"),
    [
        ("requirements", "resource_selection_gate"),
        ("compliance", "proposal_drafting"),
    ],
)
def test_route_after_compliance_gate_in_a_redo(step, after_compliance):
    assert route_after_compliance_gate(_state(sign_off_redo=_redo(step))) == after_compliance
    nested = _state(sign_off_redo=_redo(step), send_back=_send_back("compliance_review"))
    assert route_after_compliance_gate(nested) == "cost_budget_gate"
    assert route_after_compliance_gate(_state(status="rejected", sign_off_redo=_redo(step))) == END


@pytest.mark.parametrize("step", ["requirements", "team"])
def test_route_after_resource_selection_gate_in_a_redo(step):
    # Neither redo reopens Pricing: on to drafting, past commercial_approval.
    assert route_after_resource_selection_gate(_state(sign_off_redo=_redo(step))) == (
        "proposal_drafting"
    )
    nested = _state(sign_off_redo=_redo(step), send_back=_send_back("resource_selection"))
    assert route_after_resource_selection_gate(nested) == "cost_budget_gate"


def test_route_after_commercial_approval_gate_in_a_redo_is_unchanged():
    assert route_after_commercial_approval_gate(_state(sign_off_redo=_redo("pricing"))) == (
        "proposal_drafting"
    )


def test_routers_without_a_redo_are_unchanged():
    for state in (_state(), _state(sign_off_redo=None)):
        assert route_after_compliance_gate(state) == "resource_selection_gate"
        assert route_after_resource_selection_gate(state) == "commercial_approval_gate"
        assert route_after_specialist_join(state) == "compliance_gate"
        assert route_after_cost_budget_gate(state) == "specialist_dispatch"


def test_route_after_red_team_in_a_redo():
    # D9: with revisions to spare, critical findings in a redo go to the
    # Final check, never to targeted_replan.
    state = _state(sign_off_redo=_redo("proposal"), open_critical_finding_ids=["f"])
    assert route_after_red_team(state) == "finding_gate"
    none_left = _state(sign_off_redo=_redo("proposal"), open_critical_finding_ids=[])
    assert route_after_red_team(none_left) == "readiness_generation"
    assert route_after_red_team(_state(open_critical_finding_ids=["f"])) == "targeted_replan"


def test_route_after_final_gate():
    fresh = _redo("compliance", entered=False)
    assert route_after_final_gate(_state(status="running_specialists", sign_off_redo=fresh)) == (
        "cost_budget_gate"
    )
    # Approve and Reject: the redo is cleared, the run ends.
    assert route_after_final_gate(_state(status="ready", sign_off_redo=None)) == END
    assert route_after_final_gate(_state(status="rejected", sign_off_redo=None)) == END
    # An entered redo left set ends too, instead of looping.
    entered = _redo("compliance", entered=True)
    assert route_after_final_gate(_state(status="ready", sign_off_redo=entered)) == END
    # A run from before PR 60, or the final gate until step 4: Request
    # changes writes changes_requested and sets no redo.
    assert route_after_final_gate(_state(status="changes_requested")) == END
    assert route_after_final_gate(_state(status="ready")) == END


# --- the two tables agree (Stop 1 review, the user's item 1) ----------------


@pytest.mark.parametrize("from_step", SIGN_OFF_STEPS)
def test_the_post_join_reviews_a_redo_reopens_are_the_reviews_of_the_tasks_it_runs(from_step):
    """REDO_REOPENS and REDO_TASK_TYPES are two tables that must say the same
    thing after the join: a review reopens exactly when its specialist runs
    again. A review reopened with no rerun would ask a person to look again
    at unchanged results; a rerun with no review would change results nobody
    looks at before the sign-off. Requirements is the one review before the
    join, reopened by its own pick only."""
    post_join = {gate for gate, _node in _POST_JOIN_GATES}
    reopened_after_join = {gate for gate in REDO_REOPENS[from_step] if gate in post_join}
    reviews_of_tasks = {
        gate for gate in post_join if SEND_BACK_TASK_TYPES[gate] in REDO_TASK_TYPES[from_step]
    }
    assert reopened_after_join == reviews_of_tasks
    assert ("requirement_review" in REDO_REOPENS[from_step]) == (from_step == "requirements")
    # Nothing else is in the table: the post-join reviews and Requirements.
    assert set(REDO_REOPENS[from_step]) <= post_join | {"requirement_review"}


# --- whose note it is -------------------------------------------------------


def test_each_step_names_the_review_its_note_is_for():
    assert SIGN_OFF_STEP_REVIEW == {
        "requirements": "requirement_review",
        "compliance": "compliance_review",
        "team": "resource_selection",
        "pricing": "commercial_approval",
        "proposal": "finding_resolution",
    }


@pytest.mark.parametrize("from_step", SIGN_OFF_STEPS)
def test_in_a_redo_the_note_is_for_the_picked_step_only(from_step):
    """load_redo reads the sign-off's note only for the picked step's review;
    every other review the redo reopens reruns with no note (mutation 11's
    rule, pinned here as a pure function too)."""
    state = _state(sign_off_redo=_redo(from_step, number=2))
    for gate_type in (
        "commercial_approval",
        "compliance_review",
        "finding_resolution",
        "requirement_review",
        "resource_selection",
    ):
        reopened = reopening(state, gate_type)
        if reopened is None:
            assert gate_type not in REDO_REOPENS[from_step] + REDO_ALWAYS_REOPENS
            continue
        assert (reopened.gate_id, reopened.number) == ("sign-off", 2)
        assert reopened.note_is_for_it == (SIGN_OFF_STEP_REVIEW[from_step] == gate_type), gate_type


def test_a_review_sent_back_inside_a_redo_reads_its_own_note():
    state = _state(
        sign_off_redo=_redo("requirements", number=1),
        send_back=_send_back("compliance_review", number=2),
    )
    assert reopening(state, "compliance_review") == Reopening("review", 2, note_is_for_it=True)
    # Talent, reopened by the redo, still has no note.
    assert reopening(state, "resource_selection") == Reopening("sign-off", 1, note_is_for_it=False)


# --- the decision's step ----------------------------------------------------


@pytest.mark.parametrize(
    ("step", "status"),
    [
        ("requirements", "extracting_requirements"),
        ("compliance", "running_specialists"),
        ("team", "running_specialists"),
        ("pricing", "running_specialists"),
        ("proposal", "drafting"),
    ],
)
def test_send_back_step_for_the_sign_off_is_its_picks(step, status):
    assert send_back_step_for("final_readiness", step) == status


def test_send_back_step_for_a_review_is_its_own_and_the_sign_off_needs_a_pick():
    assert send_back_step_for("compliance_review", None) == "running_specialists"
    with pytest.raises(ValueError):
        send_back_step_for("final_readiness", None)


def test_send_back_steps_are_offered_on_a_pending_sign_off_with_request_changes_only():
    all_three = ["approve", "reject", "request_changes"]
    assert send_back_steps_offered("final_readiness", "pending", all_three) == list(SIGN_OFF_STEPS)
    assert send_back_steps_offered("final_readiness", "pending", ["approve", "reject"]) == []
    assert send_back_steps_offered("final_readiness", "changes_requested", all_three) == []
    assert send_back_steps_offered("compliance_review", "pending", all_three) == []


@pytest.mark.parametrize(
    ("gate_type", "decision", "send_back_to", "refused"),
    [
        ("final_readiness", "request_changes", None, gate_service.SendBackStepRequiredError),
        ("final_readiness", "request_changes", "nowhere", gate_service.SendBackStepRequiredError),
        ("final_readiness", "request_changes", "pricing", None),
        ("final_readiness", "approve", None, None),
        ("final_readiness", "approve", "pricing", gate_service.SendBackStepNotOfferedError),
        ("final_readiness", "reject", "team", gate_service.SendBackStepNotOfferedError),
        ("compliance_review", "request_changes", None, None),
        ("compliance_review", "request_changes", "team", gate_service.SendBackStepNotOfferedError),
        ("cost_budget", "request_changes", "team", gate_service.SendBackStepNotOfferedError),
    ],
)
def test_check_send_back_to(gate_type, decision, send_back_to, refused):
    if refused is None:
        gate_service.check_send_back_to(gate_type, decision, send_back_to)
    else:
        with pytest.raises(refused):
            gate_service.check_send_back_to(gate_type, decision, send_back_to)
