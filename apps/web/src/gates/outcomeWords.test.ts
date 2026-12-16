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
const heading = (gate: GateResponse) => {
  const { plain, italic } = outcomeWords(gate, ME)!.title;
  return italic === null ? plain : `${plain} *${italic}*`;
};

const TYPES = {
  requirement_review: "Requirements *confirmed.*",
  compliance_review: "Compliance *confirmed.*",
  resource_selection: "Team *confirmed.*",
  commercial_approval: "Pricing *approved.*",
  cost_budget: "Approved. *Carrying on.*",
  finding_resolution: "Sent to *sign-off.*",
  final_readiness: "Signed *off.*",
} satisfies Record<GateType, string>;

describe("the heading of a decided review", () => {
  it.each(Object.entries(TYPES) as [GateType, string][])("%s, finished: %s", (type, words) => {
    expect(heading(ofType(type, decidedGate(I)))).toBe(words);
  });

  it("is the same wherever the bid is stopped, with nothing in italic", () => {
    for (const type of Object.keys(TYPES) as GateType[]) {
      expect(heading(ofType(type, decidedGate(I, "reject")))).toBe("This bid is stopped.");
    }
  });

  it("says where a review was sent back to", () => {
    const back = (send_back_to?: string) =>
      heading(decidedGate(I, "request_changes", "Again.", { send_back_to }));
    expect(back()).toBe("Sent back to *TenderOS.*");
    expect(back("pricing")).toBe("Sent back to *Pricing.*");
    expect(back("constructor")).toBe("Sent back to *TenderOS.*");
  });

  it("does not say a bid is stopped when its run was cancelled", () => {
    expect(outcomeWords(closedGate(), ME)).toEqual({
      title: { plain: "This review is closed.", italic: null },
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
