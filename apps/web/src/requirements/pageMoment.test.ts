import { describe, expect, it } from "vitest";
import type { BidRunSummary, GateResponse, RunStep } from "../api/client";
import { bid, run } from "../home/testBids";
import { complianceIsChecked } from "./pageMoment";
import { decidedReview, openReview, otherReview, signOffSentBack } from "./testRequirements";

// Whether the run has checked compliance and will not do it again by itself. The
// moments are held by their words (titleWords.test.ts).

const FIRST = decidedReview("approve", { at: "2026-12-21T06:00:00Z" });
// Asked for at 06:10, after that yes.
const COMPLIANCE = otherReview("compliance_review");
const AGAIN = { gate_id: "g-2", send_back_number: 1 };

const checked = (
  gates: GateResponse[],
  step: RunStep = "awaiting_compliance_review",
  status: BidRunSummary["status"] = "waiting_for_human",
) => complianceIsChecked({ bid: bid({ run: run({ status, step }) }), gates });

describe("compliance has been checked, and is not checked again by itself", () => {
  it("once its review has opened after this one's yes, and at every later step", () => {
    expect(checked([FIRST])).toBe(false);
    expect(checked([FIRST, COMPLIANCE])).toBe(true);
    expect(checked([FIRST, COMPLIANCE], "drafting", "running")).toBe(true);
  });

  it("not while the step works", () => {
    expect(checked([FIRST, COMPLIANCE], "running_specialists", "running")).toBe(false);
  });

  it("not while this review is open again, or sent back, after the sign-off", () => {
    const signOff = signOffSentBack("x", { decided_at: "2026-12-21T06:20:00Z" });
    const waits = "awaiting_requirement_review";
    const all = [FIRST, COMPLIANCE, signOff];
    expect(checked([...all, openReview(AGAIN)], waits)).toBe(false);
    const back = decidedReview("request_changes", { ...AGAIN, at: "2026-12-21T06:30:00Z" });
    expect(checked([...all, back], "extracting_requirements", "running")).toBe(false);
    // Said yes to again: the compliance review of before is of the old list.
    const yes = decidedReview("approve", { ...AGAIN, at: "2026-12-21T06:30:00Z" });
    expect(checked([...all, yes], waits, "running")).toBe(false);
    const next = otherReview("compliance_review", {
      gate_id: "g-c2",
      send_back_number: 1,
      requested_at: "2026-12-21T06:40:00Z",
    });
    expect(checked([...all, yes, next])).toBe(true);
  });

  it("on a run that is over: nothing checks it by itself, whatever waited then", () => {
    const over = [FIRST, COMPLIANCE, openReview(AGAIN)];
    expect(checked(over, "awaiting_requirement_review", "cancelled")).toBe(true);
    expect(checked([FIRST], "running_specialists", "failed")).toBe(false);
  });
});
