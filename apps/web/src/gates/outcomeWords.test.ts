import { describe, expect, it } from "vitest";
import type { GateResponse, GateType } from "../api/client";
import { formatDate } from "../format/date";
import { outcomeWords } from "./outcomeWords";
import { SIGN_OFF_STEP_LABELS, signOffStepLabel } from "./signOffSteps";
import { closedGate, decidedGate, DECIDED_AT, decider, ME, openGate } from "./testGates";

const I = decider(ME, "Pat Person");
const ASHA = decider("u-asha", "Asha Rao");
const at = formatDate(DECIDED_AT);

const ofType = (gate_type: GateType, gate: GateResponse) =>
  ({ ...gate, gate_type }) as GateResponse;
const heading = (gate: GateResponse) => outcomeWords(gate, ME)!.title;

const TYPES = {
  requirement_review: "The requirements are confirmed.",
  // Finishing it confirms no answer.
  compliance_review: "The compliance review is finished.",
  resource_selection: "The team is confirmed.",
  commercial_approval: "The pricing is approved.",
  cost_budget: "The cost is approved and the run carries on.",
  finding_resolution: "The bid has gone to sign-off.",
  final_readiness: "The bid is signed off.",
} satisfies Record<GateType, string>;

describe("the heading of a decided review", () => {
  it.each(Object.entries(TYPES) as [GateType, string][])("%s, finished: %s", (type, words) => {
    expect(heading(ofType(type, decidedGate(I)))).toBe(words);
  });

  it("is the same wherever the bid is stopped", () => {
    for (const type of Object.keys(TYPES) as GateType[]) {
      expect(heading(ofType(type, decidedGate(I, "reject")))).toBe("This bid is stopped.");
    }
  });

  it("says where a review was sent back to", () => {
    const back = (send_back_to?: string) =>
      heading(decidedGate(I, "request_changes", "Again.", { send_back_to }));
    expect(back()).toBe("This review was sent back to TenderOS.");
    expect(back("pricing")).toBe("This review was sent back to Pricing.");
    expect(back("constructor")).toBe("This review was sent back to TenderOS.");
  });

  it("does not say a bid is stopped when its run was cancelled", () => {
    expect(outcomeWords(closedGate(), ME)).toEqual({
      title: "This review is closed.",
      by: `Its run was cancelled, ${at}.`,
      note: null,
    });
  });

  it("is not there while the review is open", () => {
    expect(outcomeWords(openGate(), ME)).toBeNull();
  });
});

describe("who decided it", () => {
  it("is not said to the person who did", () => {
    expect(outcomeWords(decidedGate(I), ME)!.by).toBeNull();
  });

  it.each([
    ["approve", "finished this review"],
    ["reject", "stopped the bid"],
    ["request_changes", "sent this review back"],
  ] as const)("is said to everyone else, for %s", (decision, did) => {
    expect(outcomeWords(decidedGate(ASHA, decision), ME)!.by).toBe(`Asha Rao ${did}, ${at}.`);
  });

  it("is said without a name when there is none, or nobody is known to be reading", () => {
    const nameless = { ...decidedGate(ASHA), decided_by_name: null } as GateResponse;
    expect(outcomeWords(nameless, ME)!.by).toBe(`Somebody else finished this review, ${at}.`);
    expect(
      outcomeWords({ ...nameless, decided_by: null } as GateResponse, null)!.by,
    ).not.toBeNull();
  });
});

describe("the note", () => {
  it("is shown after a send-back, with whose it is", () => {
    const back = (by: typeof I) => decidedGate(by, "request_changes", "Look at p. 4.");
    expect(outcomeWords(back(I), ME)!.note).toEqual({ label: "Your note:", text: "Look at p. 4." });
    expect(outcomeWords(back(ASHA), ME)!.note!.label).toBe("Asha Rao's note:");
    const nameless = { ...back(ASHA), decided_by_name: null } as GateResponse;
    expect(outcomeWords(nameless, ME)!.note!.label).toBe("The note:");
  });

  it("that is private is said to be, with no label", () => {
    const back = decidedGate(ASHA, "request_changes", null, { send_back_to: "pricing" });
    const withheld = { ...back, note_restricted_to: "pricing" } as GateResponse;
    expect(outcomeWords(withheld, ME)!.note).toEqual({
      label: null,
      text: "The reason is private to the people who decide pricing.",
    });
    // An approval shows no note, so it says nothing of one.
    const approved = { ...decidedGate(ASHA), note_restricted_to: "pricing" } as GateResponse;
    expect(outcomeWords(approved, ME)!.note).toBeNull();
  });

  it("is not shown after anything else, or when it is empty", () => {
    expect(outcomeWords(decidedGate(I, "approve", "Fine."), ME)!.note).toBeNull();
    expect(outcomeWords(decidedGate(I, "request_changes", " "), ME)!.note).toBeNull();
  });
});

describe("a sign-off step", () => {
  it("has a name, and nothing else has", () => {
    for (const [step, label] of Object.entries(SIGN_OFF_STEP_LABELS)) {
      expect(signOffStepLabel(step)).toBe(label);
    }
    for (const other of ["toString", "", null, 3]) expect(signOffStepLabel(other)).toBeNull();
  });
});
