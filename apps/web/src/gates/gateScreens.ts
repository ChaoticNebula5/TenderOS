import type { GateType } from "../api/client";

// Plan item 73: where each gate is decided. One entry per gate type, so no
// gate can pause a run without a screen:
//
// - `Record<GateType, ...>`: a gate type in client.ts's GateResponse union
//   with no entry here fails `tsc -b`, and so does an entry that does not say
//   what its screen shows;
// - tests/unit/test_every_gate_has_a_screen.py reads the keys between the
//   two marker lines below and fails CI when they differ from the backend's
//   GATE_TYPES, or from the gate types the graph's nodes open;
// - gateScreens.test.tsx renders each entry's route with a pending gate of
//   that type and fails when what it shows is missing.
//
// `path` is relative to /tenders/:tenderId. "" is the Bid page itself.
// `label` names the gate in a sentence ("Waiting for review at Compliance
// review", plan item 74).
//
// `shows` is how the screen asks for the decision:
// - "bar": a rebuilt screen, with the review's bar under it (GateReviewBar.tsx);
// - "panel": an old one. `heading` is the <h2> it renders right before the
//   panel's <section>, the shape the end-to-end run's gatePanel() finds;
// - "bid": on the Bid page, beside what the run has spent.
export type GateScreen = { path: string; label: string } & (
  { shows: "panel"; heading: string } | { shows: "bar" | "bid" }
);

export const GATE_SCREENS: Readonly<Record<GateType, GateScreen>> = {
  // gate-screens:begin (one key per line; read by test_every_gate_has_a_screen.py)
  requirement_review: { path: "requirements", label: "Requirement review", shows: "bar" },
  cost_budget: { path: "", label: "Cost budget", shows: "bid" },
  compliance_review: {
    path: "compliance",
    label: "Compliance review",
    shows: "panel",
    heading: "Compliance review gate",
  },
  resource_selection: {
    path: "team",
    label: "Resource selection",
    shows: "panel",
    heading: "Resource selection gate",
  },
  commercial_approval: {
    path: "commercial",
    label: "Commercial approval",
    shows: "panel",
    heading: "Commercial approval gate",
  },
  finding_resolution: {
    path: "redteam",
    label: "Finding resolution",
    shows: "panel",
    heading: "Finding resolution gate",
  },
  final_readiness: {
    path: "readiness",
    label: "Final readiness",
    shows: "panel",
    heading: "Final readiness gate",
  },
  // gate-screens:end
};

// The gate's screen, as a path from the app's root.
export function gateScreenPath(tenderId: string, gateType: GateType): string {
  const { path } = GATE_SCREENS[gateType];
  return path ? `/tenders/${tenderId}/${path}` : `/tenders/${tenderId}`;
}
