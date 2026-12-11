"""PR 59 (B10): what a step needs to know when it runs because its review
was sent back.

The graph state carries which gate was sent back and its number in the run
(state["send_back"]); never the note. The note is free text a person typed,
so it stays on the gate row (approval_gates.decision_payload.notes) and out
of every checkpoint (D7). Each of the five steps calls load_send_back once,
at its start, and runs its send-back mode when it gets a value back.
"""

import uuid
from dataclasses import dataclass

from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.orchestration.gates import reopened_send_back_number
from tenderos_backend.orchestration.state import TenderState


@dataclass(frozen=True)
class SendBackContext:
    gate_id: uuid.UUID
    number: int
    note: str


class SendBackNoteMissingError(RuntimeError):
    """The sent-back gate holds no note. record_decision refuses a send-back
    without one (SEND_BACK_NOTE_REQUIRED), so this means the row and the
    state disagree: fail the step rather than run a send-back with no
    guidance."""


async def load_send_back(state: TenderState, gate_type: str) -> SendBackContext | None:
    """The send-back this step is redoing, or None when the step runs for
    any other reason (its first pass, a red-team revision pass). Only the
    step of the review that was sent back gets one: a Compliance send-back
    does not put Requirements into send-back mode."""
    number = reopened_send_back_number(state, gate_type)
    send_back = state.get("send_back")
    if number is None or send_back is None:
        return None
    gate_id = uuid.UUID(send_back["gate_id"])
    async with UnitOfWork() as uow:
        gate = await uow.gates.get(gate_id)
    note = ((gate.decision_payload or {}).get("notes") if gate is not None else None) or ""
    if not note.strip():
        raise SendBackNoteMissingError(f"gate {gate_id} was sent back with no note")
    return SendBackContext(gate_id=gate_id, number=number, note=note)


def send_back_task_key(task_type: str, workflow_run_id: uuid.UUID, number: int) -> str:
    """D4: a send-back's own task row, never the first pass's: a completed
    task flipped back to running would hide that the first pass finished,
    and would reuse its frozen inputs."""
    return f"{task_type}:{workflow_run_id}:send-back-{number}"
