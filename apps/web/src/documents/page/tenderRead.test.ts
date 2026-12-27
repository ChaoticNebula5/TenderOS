import { describe, expect, it } from "vitest";

import type { RunStep, WorkflowRunResponse } from "../../api/client";
import { bid, run } from "../../home/testBids";
import { anyHasRead, tenderRead } from "./tenderRead";
import { doc, item, replacedBy } from "./testDocs";

const unread = doc("rfp.pdf", { extraction_state: "not_read" });
const withRun = (overrides: Parameters<typeof run>[0]) => bid({ run: run(overrides) });

// Every step a run can be at, and whether one that got there has read.
const STEPS: Record<RunStep, boolean> = {
  planning: false,
  extracting_requirements: false,
  awaiting_requirement_review: true,
  awaiting_cost_budget_review: true,
  running_specialists: true,
  awaiting_compliance_review: true,
  awaiting_resource_selection: true,
  awaiting_commercial_approval: true,
  drafting: true,
  projecting_graph: true,
  red_teaming: true,
  awaiting_finding_resolution: true,
  generating_readiness: true,
  awaiting_final_approval: true,
};

describe("whether a run has read the tender", () => {
  it("is no on a bid with no run, whatever else is there", () => {
    expect(tenderRead(bid(), [doc("rfp.pdf")], [item("Form A")])).toBe(false);
  });

  it.each(["read", "partly_read"] as const)("is yes with a current file that is %s", (state) => {
    const files = [unread, doc("annexure.pdf", { extraction_state: state })];
    expect(tenderRead(withRun({ step: null }), files, [])).toBe(true);
  });

  it.each(Object.entries(STEPS) as [RunStep, boolean][])("by the run's step: %s", (step, read) => {
    expect(tenderRead(withRun({ step }), [unread], [])).toBe(read ? true : null);
  });

  it("is yes when a review was sent back, though the run is reading again", () => {
    const again = withRun({ step: "extracting_requirements", send_back_count: 1 });
    expect(tenderRead(again, [unread], [])).toBe(true);
  });

  it("is yes when the tender's list has something on it", () => {
    expect(tenderRead(withRun({ step: "planning" }), [unread], [item("Form A")])).toBe(true);
  });

  // The case the page must not get wrong: nothing here is read any more, and
  // the bid is still not one before its first run.
  it("is yes for a bid whose every file was replaced after its run", () => {
    const [old, now] = replacedBy(doc("rfp.pdf"), "rfp v2.pdf", { extraction_state: "not_read" });
    const ended = withRun({ status: "completed", step: "awaiting_final_approval" });
    expect(tenderRead(ended, [old, now], [])).toBe(true);
  });

  it("does not go by an older version's state", () => {
    const [old, now] = replacedBy(doc("rfp.pdf"), "rfp v2.pdf", { extraction_state: "not_read" });
    const files = [{ ...old, extraction_state: "read" as const }, now];
    expect(tenderRead(withRun({ status: "failed", step: "planning" }), files, [])).toBeNull();
  });

  it("cannot tell when the latest run ended before it had read, or the list is not known", () => {
    const ended = withRun({ status: "failed", step: "extracting_requirements" });
    expect(tenderRead(ended, [unread], [])).toBeNull();
    expect(tenderRead(ended, [unread], null)).toBeNull();
  });

  it("then goes by every run the bid has had", () => {
    const past = (step: RunStep | null, send_back_count = 0) =>
      ({ step, send_back_count }) as WorkflowRunResponse;
    expect(anyHasRead([past("planning"), past(null)])).toBe(false);
    expect(anyHasRead([past("planning"), past("drafting")])).toBe(true);
    expect(anyHasRead([past(null, 1)])).toBe(true);
    expect(anyHasRead([])).toBe(false);
  });
});
