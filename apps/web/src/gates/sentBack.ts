import type { GateResponse, GateType, SignOffStep } from "../api/client";
import { REDO_REOPENS, redoReopens } from "../bid/redoReopens";
import { latestGate } from "./latestGate";
import { privateNote } from "./privateNote";
import { signOffStepLabel } from "./signOffSteps";

// A review whose step is done once more: who sent it back, and the words for it
// once it is open again. A step can be sent back from its own review or from
// the sign-off, and a bid that came back from the sign-off can be sent back
// here again. Two pages ask it, Requirements and Compliance.

const at = (gate: GateResponse) => Date.parse(gate.decided_at ?? gate.requested_at);

// A step this app does not know yet is taken to open nothing again.
const isStep = (to: unknown): to is SignOffStep =>
  typeof to === "string" && Object.hasOwn(REDO_REOPENS, to);

// The review that sent the step back: the later of the two. Null when neither
// has, and once the step's own review is open or decided again. A sign-off sent
// back to an earlier step opens this one again too (bid/redoReopens.ts).
export function sentBackBy(gates: readonly GateResponse[], kind: GateType): GateResponse | null {
  const own = latestGate(gates, kind);
  const signOff = latestGate(gates, "final_readiness");
  const to = signOff?.decision_payload?.send_back_to;
  const both: (GateResponse | null)[] = [
    own?.status === "changes_requested" ? own : null,
    signOff?.status === "changes_requested" &&
    isStep(to) &&
    redoReopens(to, kind) &&
    // The review it opened again has not been decided since.
    (own === null || at(own) <= at(signOff))
      ? signOff
      : null,
  ];
  return both.reduce(
    (last, gate) => (gate !== null && (last === null || at(gate) > at(last)) ? gate : last),
    null,
  );
}

// The sign-off this review was opened again for, or null. One that came back from
// the sign-off can be sent back here once more, and is for that sign-off still.
export function signOffBehind(
  gate: GateResponse,
  gates: readonly GateResponse[],
): GateResponse | null {
  const seen = new Set<string>();
  let from = gate.reopened_from_gate_id ?? null;
  while (from !== null && !seen.has(from)) {
    seen.add(from);
    const before = gates.find((one) => one.gate_id === from);
    if (before === undefined) return null;
    if (before.gate_type === "final_readiness") return before;
    from = before.reopened_from_gate_id ?? null;
  }
  return null;
}

// Whether a review of this kind is still to come after this one. A sign-off sent
// back to one step does not open those after it (bid/redoReopens.ts).
export function comesAfter(
  kind: GateType,
  gate: GateResponse,
  gates: readonly GateResponse[],
): boolean {
  const signOff = signOffBehind(gate, gates);
  if (signOff === null) return true;
  const to = signOff.decision_payload?.send_back_to;
  return isStep(to) && redoReopens(to, kind);
}

// Who opened this review again, and what they wrote. Null for a first opening.
export function openedAgain(
  gates: readonly GateResponse[],
  now: GateResponse,
  myId: string | null,
  // This review's own, "Compliance", for a sign-off that names none. It can have
  // gone further back than that: to Requirements, and then this one opens too.
  step: string,
): { words: string; note: string | null } | null {
  const from = gates.find((one) => one.gate_id === now.reopened_from_gate_id);
  if (from === undefined) return null;
  const by = from.decided_by_name ? ` by ${from.decided_by_name}` : "";
  const withheld = privateNote(from);
  const written = from.decision_payload?.notes;
  const note = withheld ?? (typeof written === "string" && written.trim() !== "" ? written : null);
  const what =
    from.gate_type === "final_readiness"
      ? `The sign-off was sent back to ${signOffStepLabel(from.decision_payload?.send_back_to) ?? step}${by}`
      : from.decided_by !== null && from.decided_by === myId
        ? "You sent this review back"
        : `This review was sent back${by}`;
  return {
    words: note === null || withheld !== null ? `${what}.` : `${what} with this note:`,
    note,
  };
}
