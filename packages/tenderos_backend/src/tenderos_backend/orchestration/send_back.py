"""PR 59 (B10): what a step needs to know when it runs because its review
was sent back. PR 60: or because a sign-off redo runs it again.

The graph state carries which gate reopened the review and its number in
the run (state["send_back"], state["sign_off_redo"]); never the note. The
note is free text a person typed, so it stays on the gate row
(approval_gates.decision_payload.notes) and out of every checkpoint (D7).
Each of the five steps calls load_redo once, at its start, and runs its
redo mode when it gets a value back.
"""

import uuid
from dataclasses import dataclass

from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.orchestration.gates import reopening
from tenderos_backend.orchestration.state import TenderState


@dataclass(frozen=True)
class SendBackContext:
    # The gate whose decision reopened this step's review: its own sent-back
    # review, or the sign-off a redo came from.
    gate_id: uuid.UUID
    number: int
    # The person's note, when it is addressed to this step: always on a
    # send-back of its own review, and on a redo for the step that was
    # picked. None for a step a redo runs again only because it uses the
    # picked step's results: it reruns on what changed, with no guidance.
    note: str | None


class SendBackNoteMissingError(RuntimeError):
    """The reopening gate holds no note where one is addressed to this step.
    record_decision refuses a send-back without one (SEND_BACK_NOTE_REQUIRED),
    so this means the row and the state disagree: fail the step rather than
    run a send-back with no guidance."""


async def load_redo(state: TenderState, gate_type: str) -> SendBackContext | None:
    """The send-back or sign-off redo this step is running for, or None when
    it runs for any other reason (its first pass, a red-team revision pass).

    A step gets one when its review is being redone (orchestration.gates
    .reopening): a Compliance send-back does not put Requirements into
    send-back mode, and a Pricing redo does not put Compliance into one.
    Its number and gate come from the same place the gate node's key and
    payload do, so the step's task row and its review always agree.

    PR 60: before this, the number could come from the redo while the gate
    always came from state["send_back"]. In a redo that is unset (the step
    would have run as a first pass), or names another review sent back
    inside the redo (the step would have read that review's note).
    """
    reopened = reopening(state, gate_type)
    if reopened is None:
        return None
    gate_id = uuid.UUID(reopened.gate_id)
    if not reopened.note_is_for_it:
        return SendBackContext(gate_id=gate_id, number=reopened.number, note=None)
    async with UnitOfWork() as uow:
        gate = await uow.gates.get(gate_id)
    note = ((gate.decision_payload or {}).get("notes") if gate is not None else None) or ""
    if not note.strip():
        raise SendBackNoteMissingError(f"gate {gate_id} was sent back with no note")
    return SendBackContext(gate_id=gate_id, number=reopened.number, note=note)


def send_back_task_key(task_type: str, workflow_run_id: uuid.UUID, number: int) -> str:
    """D4: a send-back's own task row, never the first pass's: a completed
    task flipped back to running would hide that the first pass finished,
    and would reuse its frozen inputs. A sign-off redo's tasks use it too,
    under the redo's number, which no send-back in the run shares."""
    return f"{task_type}:{workflow_run_id}:send-back-{number}"
