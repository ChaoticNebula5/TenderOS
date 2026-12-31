import { describe, expect, it } from "vitest";

import type { GateResponse, RunStep } from "../api/client";
import { bid, outcome, run } from "../home/testBids";
import { otherReview, signOffSentBack } from "../requirements/testRequirements";
import { answerMode, hasList, pageMoment } from "./pageMoment";
import type { PageMoment } from "./pageMoment";
import { decidedCompliance, openCompliance, signOffBackToCompliance } from "./testCompliance";

// Which moment it is, for every step of a run and every state of its reviews.

const LATER = "2026-12-21T06:20:00Z";

function at(
  step: RunStep | null,
  gates: GateResponse[] = [],
  { status = "running", hasAnswers = false }: { status?: string; hasAnswers?: boolean } = {},
): PageMoment["is"] {
  const own = bid({ run: run({ step, status } as never) });
  return pageMoment({ bid: own, gates, hasAnswers }).is;
}

const OPEN = () => [openCompliance()];
const YES = () => [decidedCompliance()];
const BACK = () => [decidedCompliance("request_changes")];

describe("on the way to the review", () => {
  it.each<[RunStep | null, PageMoment["is"], PageMoment["is"]]>([
    // step, with nothing answered, with the answers of an earlier check
    [null, "before", "before_again"],
    ["planning", "before", "before_again"],
    ["extracting_requirements", "before", "before_again"],
    ["awaiting_requirement_review", "before", "before_again"],
    ["awaiting_cost_budget_review", "held", "held"],
    ["running_specialists", "checking", "checking"],
    // The review opens a moment after the checks are done.
    ["awaiting_compliance_review", "checking", "checking"],
  ])("%s", (step, first, again) => {
    expect(at(step)).toBe(first);
    expect(at(step, [], { hasAnswers: true })).toBe(again);
  });

  it("is before anything with no run at all", () => {
    expect(pageMoment({ bid: bid(), gates: [], hasAnswers: false }).is).toBe("before");
  });
});

describe("the review itself", () => {
  it("is open while it waits, and decided after it", () => {
    expect(at("awaiting_compliance_review", OPEN())).toBe("open");
    expect(at("awaiting_compliance_review", YES())).toBe("decided");
    for (const step of ["awaiting_resource_selection", "drafting", "red_teaming"] as const) {
      expect(at(step, YES(), { hasAnswers: true })).toBe("decided");
    }
  });

  it("stands while TenderOS does the team once more: one step covers both", () => {
    // The sign-off sent back to the team opens no compliance review.
    const toTheTeam = signOffSentBack("Another lead.", {
      decision_payload: { decision: "request_changes", notes: null, send_back_to: "team" },
    } as never);
    expect(at("running_specialists", [...YES(), toTheTeam])).toBe("decided");
  });

  it("says whether the run still goes", () => {
    const gates = YES();
    const of = (status: string) =>
      pageMoment({
        bid: bid({ run: run({ step: "drafting", status } as never) }),
        gates,
        hasAnswers: true,
      });
    expect(of("running")).toMatchObject({ is: "decided", runIsGoing: true });
    expect(of("failed")).toMatchObject({ is: "decided", runIsGoing: false });
  });
});

describe("sent back", () => {
  it("is checking again, and knows which review sent it back", () => {
    const own = pageMoment({
      bid: bid({ run: run({ step: "running_specialists" }) }),
      gates: BACK(),
      hasAnswers: true,
    });
    expect(own).toMatchObject({
      is: "checking",
      again: { gate_type: "compliance_review", status: "changes_requested" },
    });
    const signOff = pageMoment({
      bid: bid({ run: run({ step: "running_specialists" }) }),
      gates: [...YES(), signOffBackToCompliance()],
      hasAnswers: true,
    });
    expect(signOff).toMatchObject({ is: "checking", again: { gate_type: "final_readiness" } });
  });

  it("goes back to before when the sign-off was sent back to the requirements", () => {
    const gates = [...YES(), signOffSentBack()];
    expect(at("extracting_requirements", gates, { hasAnswers: true })).toBe("before_again");
    expect(at("running_specialists", gates, { hasAnswers: true })).toBe("checking");
  });

  it("is open again once TenderOS has checked, and is not sent back any more", () => {
    const gates = [
      ...BACK(),
      openCompliance({ gate_id: "g-2", requested_at: LATER, send_back_number: 1 }),
    ];
    expect(at("awaiting_compliance_review", gates, { hasAnswers: true })).toBe("open");
    expect(at("running_specialists", gates, { hasAnswers: true })).toBe("open");
  });

  it("is decided when the run ended before it had checked again", () => {
    expect(at("running_specialists", BACK(), { status: "failed" })).toBe("decided");
  });
});

describe("the run is over", () => {
  it.each(["failed", "cancelled", "completed"])("%s", (status) => {
    expect(at("running_specialists", [], { status })).toBe("not_opened");
    expect(at("awaiting_compliance_review", OPEN(), { status })).toBe("lapsed");
    expect(at("awaiting_final_approval", YES(), { status })).toBe("decided");
  });
});

it("is between when the run is past it and this review is not there", () => {
  expect(at("drafting")).toBe("between");
});

describe("the bid is over", () => {
  it.each(["submitted", "won", "lost", "withdrawn"] as const)("%s", (status) => {
    const closed = bid({ status, run: run({ step: "awaiting_compliance_review" }) });
    expect(pageMoment({ bid: closed, gates: OPEN(), hasAnswers: true }).is).toBe("closed");
  });

  it("is signed off, and its review stays decided behind that", () => {
    const signedOff = bid({
      run: run({ step: "awaiting_final_approval", status: "completed" }),
      outcome: outcome("signed_off", { gate_type: "final_readiness" }),
    });
    const facts = { gates: [...YES(), otherReview("final_readiness")], hasAnswers: true };
    expect(pageMoment({ bid: signedOff, ...facts }).is).toBe("signed_off");
  });
});

describe("what the page is to a person then", () => {
  const moment = (is: PageMoment["is"]) => ({ is }) as PageMoment;

  it("is only a list to read where nothing can be answered any more, or yet", () => {
    for (const is of ["closed", "signed_off", "before_again"] as const) {
      expect(answerMode(moment(is), true)).toBe("kept");
      expect(answerMode(moment(is), false)).toBe("kept");
    }
  });

  it("lets those who may answer do so in every other moment, the review over or not", () => {
    for (const is of ["open", "decided", "lapsed", "not_opened", "between"] as const) {
      expect(answerMode(moment(is), true)).toBe("change");
      expect(answerMode(moment(is), false)).toBe("look");
    }
  });

  it("has no list while the answers are being written, or none is there", () => {
    const all: PageMoment["is"][] = [
      "closed",
      "held",
      "checking",
      "signed_off",
      "before",
      "before_again",
      "not_opened",
      "lapsed",
      "open",
      "decided",
      "between",
    ];
    expect(all.filter((is) => !hasList(moment(is)))).toEqual(["held", "checking", "before"]);
  });
});
