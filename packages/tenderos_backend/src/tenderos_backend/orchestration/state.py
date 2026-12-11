from __future__ import annotations

import operator
from typing import Annotated, NotRequired, TypedDict

from tenderos_backend.core.enums import WorkflowStatus

__all__ = ["SendBack", "SignOffRedo", "SpecialistTaskState", "TenderState", "WorkflowStatus"]


class SendBack(TypedDict):
    """A review sent back (PR 59, B10): which gate, and its number in the run.

    Set by a gate node when its decision is request_changes, read by the
    routers (to loop back) and by the step (to run in send-back mode, and to
    find the gate whose note it reads), and cleared by the reopened gate's
    own decision. The note is never copied here: the step reads it from the
    gate row, so a checkpoint holds no free text a person wrote.
    """

    gate_type: str
    gate_id: str
    number: int


class SignOffRedo(TypedDict):
    """A sign-off sent back to a step (PR 60, B10): the bid is redone from
    that step, and the reviews of the steps that run again reopen, then the
    sign-off.

    Its own field, beside send_back, not inside it. A review can itself be
    sent back during the redo; that sets send_back, and the reopened
    review's approval clears it. Kept in send_back, the redo would be
    cleared with it, and the next review would open on its first, already
    approved row and wait there for good.

    Set by the final gate on Request changes; marked entered by the picked
    step's node when it starts (so the cost check after the reopened
    Requirements review goes on to the specialists, not back to extraction);
    kept through readiness; cleared by the reopened sign-off's decision.
    Like send_back, it holds no note: the step reads it from the gate row.
    """

    gate_id: str
    number: int
    # gates.SIGN_OFF_STEPS: requirements, compliance, team, pricing, proposal.
    from_step: str
    entered: bool


class TenderState(TypedDict):
    tender_id: str
    organization_id: str
    workflow_run_id: str
    langgraph_thread_id: str

    status: WorkflowStatus
    plan_version: int
    active_gate_id: str | None

    revision_count: int
    max_revisions: int
    retry_budget_remaining: int

    dispatch_task_ids: list[str]
    completed_task_ids: Annotated[list[str], operator.add]
    failed_task_ids: Annotated[list[str], operator.add]

    unverified_requirement_ids: list[str]
    open_critical_finding_ids: list[str]
    changed_knowledge_item_ids: list[str]

    # B11: extends R3's own locked schema the same way SpecialistTaskState
    # already extends it with task_id - an implementation-necessary field
    # R3's own list doesn't name. Snapshotted by targeted_replan_node from
    # open_critical_finding_ids immediately before it dispatches a
    # revision, so route_after_red_team can compare "open critical findings
    # now" against "open critical findings going into the last revision" on
    # the following pass - the real progress check B2.4 requires ("no
    # measurable progress" as its own stop condition, separate from budget).
    pre_revision_finding_ids: NotRequired[list[str]]
    # B11: set by targeted_replan_node, read once by route_after_targeted_
    # replan. Disambiguates two states that would otherwise both look like
    # "dispatch_task_ids is empty": nothing was auto-correctable at all
    # ("none" -> finding_gate) vs. the only corrective task needed is a
    # proposal redraft, which never goes through specialist_dispatch's
    # Send() mechanism at all ("proposal_drafting" -> straight there).
    # "specialist_dispatch" is the third value, used whenever at least one
    # compliance_analysis task was actually created.
    revision_dispatch_target: NotRequired[str]

    readiness_report_id: str | None
    graph_projection_version: int | None

    # proposal_drafting_node/project_graph_node have no workflow_tasks row
    # (they're plain sequential nodes, not Send()-dispatched - see their own
    # docstrings) and deliberately swallow their own exceptions so the run
    # can still reach final_gate rather than dying mid-pipeline. Without
    # this, that swallow was silent: the run could report "completed" with
    # zero proposal sections drafted or a provably-stale graph, and nothing
    # in run/task state said so. Same accumulate-don't-overwrite reducer as
    # completed_task_ids/failed_task_ids above - a later stage's success
    # must never erase an earlier stage's failure from this list. Read by
    # final_gate_node when building its gate summary (persisted into
    # approval_gates.request_payload, so it's visible to the human deciding
    # the gate and to any later reader of that row, not just this run's own
    # transient LangGraph state).
    degraded_stages: Annotated[list[str], operator.add]

    # PR 59 (B10). None, or absent on a run from before PR 59, means no
    # send-back is in progress. See SendBack.
    send_back: NotRequired[SendBack | None]
    # PR 60 (B10). None, or absent on a run from before PR 60, means no
    # sign-off redo is in progress. See SignOffRedo.
    sign_off_redo: NotRequired[SignOffRedo | None]
    # PR 59 (decision 16): a step that finds its run has ended (a cancel)
    # returns {"run_ended": True} and nothing else, and every router after a
    # step sends the graph to END on it, so no partial result reaches the
    # next node and no gate is opened. An `or` reducer, not a plain field:
    # the three specialists run in one superstep, and LangGraph refuses two
    # writes to a plain field in the same superstep.
    run_ended: NotRequired[Annotated[bool, operator.or_]]


class SpecialistTaskState(TenderState):
    # specialist_dispatch's Send(node_name, payload) hands each of the 3
    # parallel specialist nodes a payload with this one extra field beyond the
    # shared TenderState - TypedDict subclassing (not a separate unrelated
    # type) so the specialist nodes still get every ordinary TenderState field
    # typed correctly, plus this one.
    task_id: str
