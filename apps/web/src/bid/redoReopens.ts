import type { GateType, SignOffStep } from "../api/client";

// Which reviews open again when the sign-off sends a bid back to an earlier
// step. The api decides it (orchestration/gates.py, REDO_REOPENS and
// REDO_ALWAYS_REOPENS); this is a copy, so the Bid page can say which steps
// after the one sent back to stand and which are open again.
//
// tests/unit/test_redo_reopens_mirror.py reads the lines between the two
// markers and fails when they differ from the api's tables. One step per
// line, and the always list on one line, so that test can read them.

// redo-reopens:begin
export const REDO_REOPENS: Readonly<Record<SignOffStep, readonly GateType[]>> = {
  requirements: ["requirement_review", "compliance_review", "resource_selection"],
  compliance: ["compliance_review"],
  team: ["resource_selection"],
  pricing: ["commercial_approval"],
  proposal: [],
};
export const REDO_ALWAYS_REOPENS: readonly GateType[] = ["finding_resolution", "final_readiness"];
// redo-reopens:end

// Whether a redo from `step` opens a review of this type again.
export function redoReopens(step: SignOffStep, gateType: GateType): boolean {
  return REDO_REOPENS[step].includes(gateType) || REDO_ALWAYS_REOPENS.includes(gateType);
}
