import uuid

from langgraph.types import Send

from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services.workflow_service import is_cancelled
from tenderos_backend.orchestration.gates import (
    SEND_BACK_TASK_TYPES,
    redo_entered_update,
    redo_task_types,
)
from tenderos_backend.orchestration.send_back import send_back_task_key
from tenderos_backend.orchestration.state import TenderState
from tenderos_backend.orchestration.supervisor import _STUB_TASK_PLAN

# task_type -> the exact node name graph.py registers it under via
# add_node(...). B3's original design zipped a fixed 3-tuple against
# dispatch_task_ids positionally, always sending all three - correct for
# B3's own always-all-3 stub plan, but wrong for B11's revision passes,
# where targeted_replan_node may dispatch only ONE task_type (e.g. just
# compliance_analysis) and re-running the other two would re-litigate
# already-approved, unrelated decisions - the opposite of "targeted." This
# dict-based lookup is a strict generalization: B3's stub still produces
# all 3 task_types every first pass, so first-pass behavior is byte-for-
# byte unchanged; only a revision pass will ever Send() fewer than 3.
_TASK_TYPE_TO_NODE = {
    "compliance_analysis": "compliance_analysis",
    "talent_analysis": "talent_analysis",
    "commercial_validation": "commercial_analysis",
}

# The agent each specialist task is assigned, as the supervisor's plan
# assigns it on the first pass.
_ASSIGNED_AGENT = dict(_STUB_TASK_PLAN)


async def specialist_dispatch_node(state: TenderState) -> dict:
    """The node in front of the specialists' Send fan-out (dispatch_
    specialists below is its conditional edge, not a node).

    The supervisor (first pass) and targeted_replan (a revision) set
    dispatch_task_ids before the run gets here, and this returns nothing.

    PR 59 (B10, D4): a Compliance, Team or Pricing send-back reaches here
    after its cost check passed. This creates the send-back's own task row
    (send_back_task_key: never the first pass's) and sets dispatch_task_ids
    to that one task, so exactly one specialist is Sent and the other two
    keep their first-pass results. Found by key first: a resume that runs
    this node again reuses the row rather than making a second one.

    PR 60 (D5): in a sign-off redo, the specialists the redo reruns
    (redo_task_types: the picked one, or compliance and talent after a
    Requirements redo), each with its own row under the redo's number, the
    same way. A redo picked at Compliance, Team or Pricing is entered here.
    A review sent back inside a redo takes the send-back branch first.
    """
    workflow_run_id = uuid.UUID(state["workflow_run_id"])
    send_back = state.get("send_back")
    if send_back is not None:
        task_type = SEND_BACK_TASK_TYPES.get(send_back["gate_type"])
        if task_type is None or task_type not in _TASK_TYPE_TO_NODE:
            # A Requirements send-back runs extraction, which is not dispatched.
            return {}
        task_id = await _own_task(workflow_run_id, task_type, "send_back", send_back["number"])
        return {"dispatch_task_ids": [task_id]}
    redo = state.get("sign_off_redo")
    task_types = redo_task_types(state)
    if redo is None or not task_types:
        return {}
    task_ids = [
        await _own_task(workflow_run_id, task_type, "sign_off_redo", redo["number"])
        for task_type in task_types
    ]
    return {"dispatch_task_ids": task_ids, **redo_entered_update(state, "specialist_dispatch")}


async def _own_task(workflow_run_id: uuid.UUID, task_type: str, reason: str, number: int) -> str:
    """The id of a send-back's or redo's own task row of `task_type`
    (send_back_task_key), made if it is not there yet."""
    task_key = send_back_task_key(task_type, workflow_run_id, number)
    async with UnitOfWork() as uow:
        task = await uow.workflow.get_task_by_key(workflow_run_id, task_key)
        if task is None:
            task = await uow.workflow.create_task(
                workflow_run_id=workflow_run_id,
                task_key=task_key,
                task_type=task_type,
                assigned_agent=_ASSIGNED_AGENT[task_type],
                priority=5,
                input_refs={"reason": reason, "send_back_number": number},
            )
        await uow.commit()
    return str(task.id)


async def dispatch_specialists(state: TenderState) -> list[Send]:
    # I6: this is the literal "prevents new tasks" enforcement point - the
    # actual moment new workflow_tasks get Send()'d to run. Returning an
    # empty list means no specialist branches run and specialist_join's
    # incoming edges never fire, so the graph simply stops making progress
    # here rather than erroring - workflow_runs.status already reads
    # "cancelled" (set by cancel_workflow_run), untouched by this branch.
    if await is_cancelled(uuid.UUID(state["workflow_run_id"])):
        return []

    task_ids = {uuid.UUID(t) for t in state["dispatch_task_ids"]}
    async with UnitOfWork() as uow:
        tasks = await uow.workflow.list_tasks(uuid.UUID(state["workflow_run_id"]))

    sends: list[Send] = []
    for task in tasks:
        if task.id not in task_ids:
            continue
        node_name = _TASK_TYPE_TO_NODE.get(task.task_type)
        if node_name is None:
            continue
        payload = {**state, "task_id": str(task.id)}
        sends.append(Send(node_name, payload))

    return sends
