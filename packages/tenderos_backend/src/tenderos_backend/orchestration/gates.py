import uuid

from tenderos_backend.core.enums import WorkflowStatus
from tenderos_backend.orchestration.state import TenderState

# R5's canonical gate list, transcribed verbatim, PLUS "cost_budget" - a
# real addition, not part of R5's own transcription. I5 (Build Guide
# :2755-2763) names a real cost-budget gate that was never built; the old
# MAX_TENDER_COST_USD env var sat in .env.example for 16 blocks reading
# like it was wired. A spec deviation now closed, same shape as the
# preview_impact/USED_IN gap - spec names a behaviour, code never built
# it, nothing recorded the deviation until now. Also the CHECK constraint's
# allowed values on approval_gates.gate_type (migration 018_approval_gate_
# cost_budget, extending 002_workflow's original 6).
GATE_TYPES = (
    "requirement_review",
    "compliance_review",
    "resource_selection",
    "commercial_approval",
    "finding_resolution",
    "final_readiness",
    "cost_budget",
)

# Part H's RBAC matrix, one row per gate type. Only "requirement_review" and
# "final_readiness" have a real producer in B3 (the other four gate types are
# valid rows in this table with no caller yet - same "table is locked and
# small, later blocks reference it" precedent as B2's rbac.ACTION_ROLES).
# "cost_budget" is not in Part H's matrix at all (I5 postdates it) - added
# with its own reasoning on record, matching rbac.py's own precedent for
# "cancel_workflow_run".
GATE_TYPE_ACTIONS: dict[str, str] = {
    "requirement_review": "review_requirements",
    "compliance_review": "approve_compliance",
    "resource_selection": "select_resource",
    "commercial_approval": "resolve_commercial_finding",
    # Plan item 73, decision 2: its own action, narrower than resolving
    # one finding (rbac.py).
    "finding_resolution": "decide_finding_resolution_gate",
    "final_readiness": "final_readiness_approval",
    "cost_budget": "approve_cost_budget",
}

ALLOWED_DECISIONS = ("approve", "reject", "request_changes")

_DECISION_TO_STATUS = {
    "approve": "approved",
    "reject": "rejected",
    "request_changes": "changes_requested",
}


def action_for_gate_type(gate_type: str) -> str:
    return GATE_TYPE_ACTIONS[gate_type]


def status_for_decision(decision: str) -> str:
    return _DECISION_TO_STATUS[decision]


def derive_gate_key(gate_type: str, plan_version: int, send_back_number: int | None = None) -> str:
    # R5 example: "compliance_review:plan-3" - deterministic per workflow stage
    # and revision, so re-opening the same logical gate on a replan reuses the
    # same key instead of creating a duplicate row (uq_gate_key is on
    # (workflow_run_id, gate_key)).
    #
    # PR 59 (D3): a review reopened by send-back n is a new row keyed
    # "...:sb-n". With no send-back the key is byte-for-byte the old one, so
    # every gate row and test written before PR 59 keeps its key.
    key = f"{gate_type}:plan-{plan_version}"
    if send_back_number is not None:
        key += f":sb-{send_back_number}"
    return key


# PR 59 (B10): the reviews a person can send back. The cost budget gate is
# Approve or Stop only, and sign-off's pick-a-step is PR 60: Request changes
# there still ends the run. Sorted: it is read for membership and as an IN
# list, never in order.
SEND_BACK_GATE_TYPES = (
    "commercial_approval",
    "compliance_review",
    "finding_resolution",
    "requirement_review",
    "resource_selection",
)

# The task type each send-back redoes, for the reviews whose step has a task
# row (D4: a new row per send-back, keyed "{task_type}:{run}:send-back-{n}").
# A Final check send-back redrafts and runs the red team, which have no
# task rows, so it is absent here.
SEND_BACK_TASK_TYPES = {
    "requirement_review": "requirement_extraction",
    "compliance_review": "compliance_analysis",
    "resource_selection": "talent_analysis",
    "commercial_approval": "commercial_validation",
}


# The step each send-back runs again, as recorded in its audit row and its
# decision payload ("the chosen step", B10). The names are core/enums.py
# RUN_STEPS values where one exists; "drafting" is the Final check's redo
# (redraft, graph projection, red team). Typed as WorkflowStatus because each
# is also the status the run is given while its step runs again
# (sync_run_status).
SEND_BACK_STEPS: dict[str, WorkflowStatus] = {
    "requirement_review": "extracting_requirements",
    "compliance_review": "running_specialists",
    "resource_selection": "running_specialists",
    "commercial_approval": "running_specialists",
    "finding_resolution": "drafting",
}


def allowed_decisions_for(gate_type: str, send_back_limit_reached: bool = False) -> list[str]:
    """PR 59: the decisions a gate of this type offers. The cost budget gate
    is Approve or Stop only (D5). A review that can be sent back loses
    Request changes once its run is at its send-back limit (D6). Sign-off
    keeps all three: Request changes there still ends the run (D14, until
    PR 60)."""
    if gate_type == "cost_budget":
        return ["approve", "reject"]
    if gate_type in SEND_BACK_GATE_TYPES and send_back_limit_reached:
        return ["approve", "reject"]
    return list(ALLOWED_DECISIONS)


def reopened_send_back_number(state: TenderState, gate_type: str) -> int | None:
    """The send-back number a gate node of `gate_type` must key its row
    with: the number when this very review is the one being redone, else
    None (its first opening). Only the sent-back review reopens; every other
    gate a send-back loop passes keeps its first key.
    """
    send_back = state.get("send_back")
    if send_back is None or send_back["gate_type"] != gate_type:
        return None
    return send_back["number"]


def reopened_payload_fields(state: TenderState, gate_type: str) -> dict:
    """PR 59 (D3): what a reopened review's payload adds to the payload the
    gate builds anyway: the gate it reopens and the send-back number. Empty
    on a first opening, so a first opening's payload is unchanged."""
    number = reopened_send_back_number(state, gate_type)
    send_back = state.get("send_back")
    if number is None or send_back is None:
        return {}
    return {"reopened_from": send_back["gate_id"], "send_back_number": number}


def send_back_update(gate_type: str, gate_id: uuid.UUID, decision_payload: dict) -> dict:
    """PR 59 (D2): what a review's gate node returns on Request changes.

    send_back names this gate and the number record_decision gave the
    send-back (it is in the decision payload the resume delivers). The
    status is the step the review runs again (SEND_BACK_STEPS), which is
    outside the routers' halt set, so the router takes the loop; the node
    also writes it to the run, since the cost check after it writes nothing
    when the run is under budget. The plan's section 3 says "running", which
    is not a WorkflowStatus; the step is the status the loop is in.
    """
    return {
        "status": SEND_BACK_STEPS[gate_type],
        "send_back": {
            "gate_type": gate_type,
            "gate_id": str(gate_id),
            "number": decision_payload["send_back_number"],
        },
    }


def approved_update(state: TenderState, gate_type: str) -> dict:
    """PR 59: what a review's gate node returns on Approve. When this is the
    review a send-back reopened, the loop is over and send_back is cleared;
    otherwise nothing, as before PR 59 (each node's own docstring says why
    it writes no status on approve)."""
    if reopened_send_back_number(state, gate_type) is None:
        return {}
    return {"send_back": None}


def cost_budget_gate_key(state: TenderState) -> str:
    """The cost budget gate's key, built from plan version, revision count
    and, inside a send-back loop, the send-back number.

    Not derive_gate_key: plan_version is bumped once, by supervisor_node, so
    two checks on one plan need more than it to differ (see the cost gate
    node's own note on the "permanently stuck" bug). revision_count tells the
    red team's revision passes apart; the send-back number tells apart every
    check a send-back makes (PR 59, D5), which revision_count cannot, since a
    send-back never moves it. Without a send-back the key is the old one,
    byte for byte.
    """
    key = f"cost_budget:plan-{state['plan_version']}:rev-{state.get('revision_count', 0)}"
    send_back = state.get("send_back")
    if send_back is not None:
        key += f":sb-{send_back['number']}"
    return key


def build_gate_payload(
    gate_id: uuid.UUID,
    gate_type: str,
    workflow_run_id: uuid.UUID,
    targets: list[dict],
    summary: dict,
) -> dict:
    # Matches R5's gate payload JSON shape exactly. Takes raw fields, not a
    # persisted ApprovalGate, so callers can build this before the row exists
    # (gate_id is caller-generated - see GateRepository.create) and reuse it
    # unchanged as the row's own request_payload.
    return {
        "gate_id": str(gate_id),
        "gate_type": gate_type,
        "workflow_run_id": str(workflow_run_id),
        "targets": targets,
        "summary": summary,
        # PR 59: by type (the cost gate has no Request changes). The gate
        # response recomputes it with the run's send-back limit; this stored
        # copy is what the gate offered when it opened.
        "allowed_decisions": allowed_decisions_for(gate_type),
    }
