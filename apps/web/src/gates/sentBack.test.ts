import { describe, expect, it } from "vitest";

import type { GateResponse } from "../api/client";
import { keepDecided } from "./latestGate";
import { comesAfter, signOffBehind } from "./sentBack";
import { decidedGate, decider, openGate } from "./testGates";

// Which sign-off a review was opened again for, and which reviews still come after it.

const signOff = (to: string): GateResponse =>
  ({
    ...openGate({ gate_id: "sign-off" }),
    gate_type: "final_readiness",
    status: "changes_requested",
    decision_payload: { decision: "request_changes", notes: "Again.", send_back_to: to },
  }) as unknown as GateResponse;

const first = openGate({ gate_id: "first" });
const again = openGate({ gate_id: "again", reopened_from_gate_id: "sign-off" });
const once = openGate({ gate_id: "once", reopened_from_gate_id: "again" });

describe("the sign-off behind a review", () => {
  it("is none for the first of its kind, or one sent back from itself", () => {
    expect(signOffBehind(first, [first])).toBeNull();
    const own = openGate({ gate_id: "own", reopened_from_gate_id: "first" });
    expect(signOffBehind(own, [first, own])).toBeNull();
  });

  it("is the one that sent it back, also through one more send back here", () => {
    const all = [first, signOff("compliance"), again, once];
    expect(signOffBehind(again, all)?.gate_id).toBe("sign-off");
    expect(signOffBehind(once, all)?.gate_id).toBe("sign-off");
  });

  it("ends where a review is missing or points at itself", () => {
    expect(signOffBehind(once, [once])).toBeNull();
    const round = openGate({ gate_id: "round", reopened_from_gate_id: "round" });
    expect(signOffBehind(round, [round])).toBeNull();
  });
});

describe("whether the team's review is still to come", () => {
  it("on the first round it is", () => {
    expect(comesAfter("resource_selection", first, [first])).toBe(true);
  });

  it("not when the sign-off asked for compliance again, and yes when it went further back", () => {
    const to = (step: string) => comesAfter("resource_selection", again, [signOff(step), again]);
    expect(to("compliance")).toBe(false);
    expect(to("requirements")).toBe(true);
    // A step this app does not know yet opens nothing that it could name.
    expect(to("something_new")).toBe(false);
  });
});

it("a review that was seen decided stays decided, whatever an older read says", () => {
  const PAT = decider("u-pat", "Pat Person");
  const decided = decidedGate(PAT);
  const pending = { ...decided, status: "pending" } as GateResponse;
  expect(keepDecided([pending], [decided])).toEqual([decided]);
  // One that this page never saw, and one that was open before too.
  expect(keepDecided([pending], [])).toEqual([pending]);
  expect(keepDecided([decided], [pending])).toEqual([decided]);
});
