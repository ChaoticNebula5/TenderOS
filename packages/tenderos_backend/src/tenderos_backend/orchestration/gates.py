import uuid
from typing import NamedTuple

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


# PR 59 (B10): the gates a person can send back. The cost budget gate is
# Approve or Stop only. PR 60 (D10): the sign-off too: its Request changes
# sends the bid back to a step the approver picks, needs a note, and counts
# toward the run's limit like the five reviews'. Sorted: it is read for
# membership and as an IN list, never in order.
#
# The per-type tables below (SEND_BACK_TASK_TYPES, SEND_BACK_STEPS, and
# routing's _SEND_BACK_STEP and _SEND_BACK_JOIN_GATE) have no final_readiness
# entry, on purpose: each is looked up by state["send_back"]["gate_type"] or
# by a review's own literal type, and the sign-off never sets send_back (it
# sets sign_off_redo). Its step is SIGN_OFF_REDO_STATUS[send_back_to]
# (send_back_step_for).
SEND_BACK_GATE_TYPES = (
    "commercial_approval",
    "compliance_review",
    "final_readiness",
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
    is Approve or Stop only (D5). A gate that can be sent back loses Request
    changes once its run is at its send-back limit (D6). PR 60 (D10): the
    sign-off is one of them, so at the limit it offers Approve and Reject."""
    if gate_type == "cost_budget":
        return ["approve", "reject"]
    if gate_type in SEND_BACK_GATE_TYPES and send_back_limit_reached:
        return ["approve", "reject"]
    return list(ALLOWED_DECISIONS)


# PR 60 (B10): the steps a sign-off can be sent back to, in the order the
# run takes them. The request names one (send_back_to).
SIGN_OFF_STEPS = ("requirements", "compliance", "team", "pricing", "proposal")

# The node the redo starts at, after its cost check. Read by the cost
# check's router (to enter the redo) and by redo_entered_update (so the
# node that starts it, and only that node, marks it entered): one map, so
# the two cannot disagree.
REDO_ENTRY_NODE = {
    "requirements": "requirement_extraction",
    "compliance": "specialist_dispatch",
    "team": "specialist_dispatch",
    "pricing": "specialist_dispatch",
    "proposal": "proposal_drafting",
}

# The specialist tasks a redo dispatches: the picked step's, and those that
# read its results (D5). Commercial validation reads the bid's documents
# and its own pricing tables, never requirements, so a Requirements redo
# does not run it again. Drafting is not dispatched, so Proposal has none.
REDO_TASK_TYPES = {
    "requirements": ("compliance_analysis", "talent_analysis"),
    "compliance": ("compliance_analysis",),
    "team": ("talent_analysis",),
    "pricing": ("commercial_validation",),
    "proposal": (),
}

# The reviews a redo reopens (D6): those whose step runs again, and no
# other. A review whose step did not run again keeps its approved row; the
# routers pass it by, so its gate node is never entered. On every pick the
# Final check (when critical findings remain) and the sign-off reopen too:
# REDO_ALWAYS_REOPENS.
REDO_REOPENS = {
    "requirements": ("requirement_review", "compliance_review", "resource_selection"),
    "compliance": ("compliance_review",),
    "team": ("resource_selection",),
    "pricing": ("commercial_approval",),
    "proposal": (),
}
REDO_ALWAYS_REOPENS = ("finding_resolution", "final_readiness")

# The status the run is given when the redo starts: the picked step's, as
# SEND_BACK_STEPS gives each review's. Outside the routers' halt set, so the
# final gate's router takes the redo; recorded as the sign-off's
# send_back_step.
SIGN_OFF_REDO_STATUS: dict[str, WorkflowStatus] = {
    "requirements": "extracting_requirements",
    "compliance": "running_specialists",
    "team": "running_specialists",
    "pricing": "running_specialists",
    "proposal": "drafting",
}


# The review of each step's own results: the one whose step a sign-off redo
# from that step runs with the approver's note (D7). The note reaches that
# step only; the steps after it run without it. Drafting's review is the
# Final check.
SIGN_OFF_STEP_REVIEW = {
    "requirements": "requirement_review",
    "compliance": "compliance_review",
    "team": "resource_selection",
    "pricing": "commercial_approval",
    "proposal": "finding_resolution",
}


def send_back_step_for(gate_type: str, send_back_to: str | None) -> WorkflowStatus:
    """The step a send-back runs again, as its decision payload and audit
    row record it (send_back_step): a review's own (SEND_BACK_STEPS), or for
    the sign-off the picked step's (PR 60)."""
    if gate_type == "final_readiness":
        if send_back_to is None:
            raise ValueError("a sign-off send-back names its step")
        return SIGN_OFF_REDO_STATUS[send_back_to]
    return SEND_BACK_STEPS[gate_type]


def send_back_steps_offered(gate_type: str, status: str, allowed_decisions: list[str]) -> list[str]:
    """PR 60 (D11): the steps a sign-off's Request changes may pick, in run
    order, for the picker; empty when Request changes is not offered (any
    other gate, a decided sign-off, or one at the run's limit)."""
    if gate_type != "final_readiness" or status != "pending":
        return []
    return list(SIGN_OFF_STEPS) if "request_changes" in allowed_decisions else []


def redo_reopens(from_step: str, gate_type: str) -> bool:
    """Whether a sign-off redo from `from_step` reopens reviews of
    `gate_type` (D6)."""
    return gate_type in REDO_REOPENS[from_step] or gate_type in REDO_ALWAYS_REOPENS


class Reopening(NamedTuple):
    """Why a review of one gate type is being redone (reopening)."""

    # The gate whose decision reopened it: the review's own sent-back gate,
    # or the sign-off a redo came from.
    gate_id: str
    number: int
    # Whether that gate's note is addressed to this review: always for its
    # own send-back; in a redo, only for the picked step's review
    # (SIGN_OFF_STEP_REVIEW). A review that runs again only because it uses
    # the picked step's results gets no note.
    note_is_for_it: bool


def reopening(state: TenderState, gate_type: str) -> Reopening | None:
    """Why a review of `gate_type` is being redone; None on a first opening.

    A send-back of this very review comes first (PR 59): inside a redo, a
    review sent back again reopens under its own number and its own note.
    Otherwise a sign-off redo that reopens this type gives the sign-off gate
    and the redo's number (PR 60).
    """
    send_back = state.get("send_back")
    if send_back is not None and send_back["gate_type"] == gate_type:
        return Reopening(send_back["gate_id"], send_back["number"], note_is_for_it=True)
    redo = state.get("sign_off_redo")
    if redo is not None and redo_reopens(redo["from_step"], gate_type):
        picked = SIGN_OFF_STEP_REVIEW[redo["from_step"]] == gate_type
        return Reopening(redo["gate_id"], redo["number"], note_is_for_it=picked)
    return None


def reopened_send_back_number(state: TenderState, gate_type: str) -> int | None:
    """The send-back number a gate node of `gate_type` must key its row
    with: the number when this review is being redone, else None (its first
    opening). A review is redone when it was sent back itself (PR 59), or
    when a sign-off redo reopens its type (PR 60). Every other gate keeps
    its first key, and the routers never enter it during a redo.
    """
    reopened = reopening(state, gate_type)
    return None if reopened is None else reopened.number


def reopened_payload_fields(state: TenderState, gate_type: str) -> dict:
    """PR 59 (D3): what a reopened review's payload adds to the payload the
    gate builds anyway: the gate it reopens and the send-back number. Empty
    on a first opening, so a first opening's payload is unchanged. In a
    sign-off redo the gate it reopens from is the sign-off (PR 60)."""
    reopened = reopening(state, gate_type)
    if reopened is None:
        return {}
    return {"reopened_from": reopened.gate_id, "send_back_number": reopened.number}


def sign_off_send_back_update(gate_id: uuid.UUID | str, decision_payload: dict) -> dict:
    """PR 60: what the final gate returns on Request changes. The redo
    starts not yet entered, numbered and stepped as record_decision recorded
    the decision (send_back_number, send_back_to in the payload the resume
    delivers). The status is the picked step's, outside the halt set, so
    route_after_final_gate takes the redo.
    """
    step = decision_payload["send_back_to"]
    return {
        "status": SIGN_OFF_REDO_STATUS[step],
        "sign_off_redo": {
            "gate_id": str(gate_id),
            "number": decision_payload["send_back_number"],
            "from_step": step,
            "entered": False,
        },
    }


def redo_entered_update(state: TenderState, node: str) -> dict:
    """PR 60 (D4): what the node starting a sign-off redo adds to its
    return: the redo marked entered. Empty unless `node` is the picked
    step's entry node (REDO_ENTRY_NODE) and the redo is not entered yet, so
    the same node reached again later in the redo (specialist_dispatch after
    the reopened Requirements review, extraction in a nested Requirements
    send-back) changes nothing.
    """
    redo = state.get("sign_off_redo")
    if redo is None or redo["entered"] or REDO_ENTRY_NODE[redo["from_step"]] != node:
        return {}
    return {"sign_off_redo": {**redo, "entered": True}}


def redo_task_types(state: TenderState) -> tuple[str, ...]:
    """PR 60 (D5): the specialist tasks specialist_dispatch creates for a
    sign-off redo. Empty when no redo is in progress, and when a review is
    sent back inside one: send_back comes first, and its one task is
    SEND_BACK_TASK_TYPES'."""
    redo = state.get("sign_off_redo")
    if redo is None or state.get("send_back") is not None:
        return ()
    return REDO_TASK_TYPES[redo["from_step"]]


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

    PR 60 (D4): a sign-off redo's checks carry the redo's number. A
    Requirements redo makes two, the entry and the one after the reopened
    Requirements review; the second carries ":specialists" too, or an
    over-budget second check would find the first's approved row and stick.
    Named in full, as route_after_cost_budget_gate names it.
    """
    key = f"cost_budget:plan-{state['plan_version']}:rev-{state.get('revision_count', 0)}"
    send_back = state.get("send_back")
    redo = state.get("sign_off_redo")
    if send_back is not None:
        key += f":sb-{send_back['number']}"
    elif redo is not None:
        key += f":sb-{redo['number']}"
        if redo["from_step"] == "requirements" and redo["entered"]:
            key += ":specialists"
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
