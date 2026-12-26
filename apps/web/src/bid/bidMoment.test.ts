import { describe, expect, it } from "vitest";

import type {
  BidOpenGate,
  PermissionAction,
  RunStep,
  TenderStatus,
  WorkflowTaskResponse,
} from "../api/client";
import type { Actions } from "../home/bidState";
import { bid, can, complianceGate, DECIDER, outcome, requirementGate, run } from "../home/testBids";
import { bidMoment, isRevising, slowOf } from "./bidMoment";
import type { MomentFacts } from "./bidMoment";

// Which moment the Bid page is in, each for a person who can make the move and
// for one who cannot. The order is the page's own: no run yet, TenderOS
// working, a review open, a run that ended, signed off, closed.

const acts = (...list: PermissionAction[]): Actions => new Set(list);

// Nothing of this tab's on its way, and no tasks read.
const QUIET: MomentFacts = { sending: false, tasks: null };
const SENDING: MomentFacts = { sending: true, tasks: null };

const momentOf = (
  item: ReturnType<typeof bid>,
  actions: Actions = can("admin"),
  facts: MomentFacts = QUIET,
) => bidMoment(item, actions, facts).moment;

function task(overrides: Partial<WorkflowTaskResponse> = {}): WorkflowTaskResponse {
  return {
    id: "task-1",
    workflow_run_id: "run-1",
    task_key: "extract",
    task_type: "extraction",
    assigned_agent: "extractor",
    status: "failed",
    priority: 0,
    attempt_count: 1,
    max_attempts: 3,
    error_code: null,
    created_at: "2026-12-10T04:30:00Z",
    started_at: null,
    completed_at: null,
    ...overrides,
  };
}

const spendGate = (overrides: Partial<BidOpenGate> = {}): BidOpenGate =>
  ({
    gate_id: "gate-2",
    requested_at: "2026-12-12T05:00:00Z",
    deciders: [DECIDER],
    can_decide: true,
    gate_type: "cost_budget",
    summary: { accumulated_cost_usd: 25.62, budget_usd: 25, overage_usd: 0.62 },
    ...overrides,
  }) as BidOpenGate;

const SUBMISSION = { number: 3, label: "Submission" } as const;
const RESPONSE = { number: 2, label: "Our response" } as const;

describe("bidMoment: no run yet", () => {
  it("is empty with no documents, and mine for a person who may add them", () => {
    expect(bidMoment(bid(), can("proposal_writer"), QUIET)).toEqual({
      holder: "no_documents",
      moment: { kind: "empty", mine: true },
    });
    expect(bidMoment(bid(), can("approver"), QUIET)).toEqual({
      holder: "no_documents",
      moment: { kind: "empty", mine: false },
    });
  });

  it("is reading while a file is unread, whoever looks", () => {
    const item = bid({ documents: { total: 3, parsed: 2, failed: 0 } });
    expect(bidMoment(item, can("admin"), QUIET)).toEqual({
      holder: "preparing",
      moment: { kind: "reading" },
    });
    expect(momentOf(item, can("approver"))).toEqual({ kind: "reading" });
  });

  it("is a failed file once one could not be read, and mine for a person who may add files", () => {
    const item = bid({ documents: { total: 3, parsed: 1, failed: 1 } });
    expect(bidMoment(item, can("solution_architect"), QUIET)).toEqual({
      holder: "file_failed",
      moment: { kind: "file_failed", mine: true },
    });
    expect(momentOf(item, can("approver"))).toEqual({ kind: "file_failed", mine: false });
  });

  it("is ready once every file is read, and mine for a person who may start the run", () => {
    const item = bid({ documents: { total: 3, parsed: 3, failed: 0 } });
    expect(bidMoment(item, can("bid_manager"), QUIET)).toEqual({
      holder: "files_in",
      moment: { kind: "ready", mine: true },
    });
    // Adding files is not starting the run.
    expect(momentOf(item, can("proposal_writer"))).toEqual({ kind: "ready", mine: false });
  });
});

describe("bidMoment: this tab is sending files", () => {
  it.each([
    ["no documents", { total: 0, parsed: 0, failed: 0 }],
    ["files being read", { total: 3, parsed: 1, failed: 0 }],
    ["a file that could not be read", { total: 3, parsed: 2, failed: 1 }],
    ["every file read", { total: 3, parsed: 3, failed: 0 }],
  ])("is sending over %s, and is nobody's move", (_, documents) => {
    const item = bid({ documents });
    expect(momentOf(item, can("admin"), SENDING)).toEqual({ kind: "sending" });
    expect(momentOf(item, can("approver"), SENDING)).toEqual({ kind: "sending" });
  });

  it("keeps Home's word for where the bid is", () => {
    const item = bid({ documents: { total: 3, parsed: 3, failed: 0 } });
    expect(bidMoment(item, can("admin"), SENDING).holder).toBe("files_in");
  });

  it("is not sending once the bid has a run", () => {
    expect(momentOf(bid({ run: run() }), can("admin"), SENDING)).toMatchObject({
      kind: "working",
    });
    const ended = bid({ run: run({ status: "failed" }), outcome: outcome("failed") });
    expect(momentOf(ended, can("admin"), SENDING)).toEqual({ kind: "ended", how: "failed" });
  });

  it("is not sending on a closed bid", () => {
    expect(momentOf(bid({ status: "withdrawn" }), can("admin"), SENDING)).toEqual({
      kind: "closed",
    });
  });
});

describe("bidMoment: TenderOS is working", () => {
  it("is working at its step, with nothing slow, whoever looks", () => {
    const item = bid({ run: run() });
    expect(bidMoment(item, can("admin"), QUIET)).toEqual({
      holder: "working",
      moment: { kind: "working", how: "step", slow: null },
    });
    expect(momentOf(item, can("approver"))).toEqual({ kind: "working", how: "step", slow: null });
  });

  it("is at its step before the run's first step", () => {
    const queued = bid({ run: run({ status: "queued", step: null }) });
    expect(momentOf(queued)).toEqual({ kind: "working", how: "step", slow: null });
  });

  it.each<RunStep>(["running_specialists", "drafting", "projecting_graph"])(
    "is revising at %s while the bid's phase is 3",
    (step) => {
      const item = bid({ phase: SUBMISSION, run: run({ step }) });
      expect(isRevising(item)).toBe(true);
      expect(momentOf(item)).toEqual({ kind: "working", how: "revising", slow: null });
    },
  );

  it.each<RunStep>(["running_specialists", "drafting", "projecting_graph"])(
    "is not revising at %s in a sign-off redo, where the phase follows the step",
    (step) => {
      const item = bid({ phase: RESPONSE, run: run({ step }) });
      expect(isRevising(item)).toBe(false);
      expect(momentOf(item)).toEqual({ kind: "working", how: "step", slow: null });
    },
  );

  it.each<RunStep>(["red_teaming", "generating_readiness"])(
    "is not revising at %s, though the phase is 3",
    (step) => {
      const item = bid({ phase: SUBMISSION, run: run({ step }) });
      expect(isRevising(item)).toBe(false);
      expect(momentOf(item)).toEqual({ kind: "working", how: "step", slow: null });
    },
  );

  it("is not revising with no run", () => {
    expect(isRevising(bid({ phase: SUBMISSION }))).toBe(false);
  });

  it.each<RunStep>([
    "awaiting_requirement_review",
    "awaiting_cost_budget_review",
    "awaiting_compliance_review",
    "awaiting_resource_selection",
    "awaiting_commercial_approval",
    "awaiting_finding_resolution",
    "awaiting_final_approval",
  ])("is moving on at %s with no review open", (step) => {
    const decided = bid({ run: run({ step }) });
    expect(momentOf(decided)).toEqual({ kind: "working", how: "moving_on", slow: null });
    // The run may still say it waits for a person.
    const waiting = bid({ run: run({ status: "waiting_for_human", step }) });
    expect(momentOf(waiting)).toEqual({ kind: "working", how: "moving_on", slow: null });
  });

  it("is moving on, not revising, at a review's step in phase 3", () => {
    const item = bid({ phase: SUBMISSION, run: run({ step: "awaiting_finding_resolution" }) });
    expect(momentOf(item)).toEqual({ kind: "working", how: "moving_on", slow: null });
  });

  it("is the review, not moving on, while the review is open", () => {
    const item = bid({
      run: run({ status: "waiting_for_human", step: "awaiting_compliance_review" }),
      open_gate: complianceGate(),
    });
    expect(momentOf(item).kind).toBe("review");
  });

  it("carries a waiting retry, in each way of working", () => {
    const tasks = [task({ retrying: true, retry_due_at: "2026-12-18T06:33:00Z" })];
    const slow = { why: "retry", dueAt: "2026-12-18T06:33:00Z" };
    const facts = { sending: false, tasks };
    expect(momentOf(bid({ run: run() }), can("admin"), facts)).toEqual({
      kind: "working",
      how: "step",
      slow,
    });
    const revising = bid({ phase: SUBMISSION, run: run({ step: "drafting" }) });
    expect(momentOf(revising, can("admin"), facts)).toEqual({
      kind: "working",
      how: "revising",
      slow,
    });
  });
});

describe("slowOf: the first waiting retry", () => {
  it("is null with no tasks read, with none, and with none waiting to try again", () => {
    expect(slowOf(null)).toBeNull();
    expect(slowOf([])).toBeNull();
    expect(slowOf([task(), task({ id: "task-2", retrying: false })])).toBeNull();
  });

  it("is a retry, with when it is due", () => {
    expect(slowOf([task({ retrying: true, retry_due_at: "2026-12-18T06:33:00Z" })])).toEqual({
      why: "retry",
      dueAt: "2026-12-18T06:33:00Z",
    });
  });

  it("has no time when the api gives none", () => {
    expect(slowOf([task({ retrying: true })])).toEqual({ why: "retry", dueAt: null });
    expect(slowOf([task({ retrying: true, retry_due_at: null })])).toEqual({
      why: "retry",
      dueAt: null,
    });
  });

  it("puts the AI provider's first, wherever it is in the list", () => {
    const tasks = [
      task({ id: "task-1" }),
      task({ id: "task-2", retrying: true, retry_due_at: "2026-12-18T06:40:00Z" }),
      task({
        id: "task-3",
        retrying: true,
        waiting_on_provider: true,
        retry_due_at: "2026-12-18T06:33:00Z",
      }),
    ];
    expect(slowOf(tasks)).toEqual({ why: "provider", dueAt: "2026-12-18T06:33:00Z" });
  });

  it("is the first retry in the list when none is the provider's", () => {
    const tasks = [
      task({ id: "task-1", retrying: true, retry_due_at: "2026-12-18T06:40:00Z" }),
      task({ id: "task-2", retrying: true, retry_due_at: "2026-12-18T06:33:00Z" }),
    ];
    expect(slowOf(tasks)).toEqual({ why: "retry", dueAt: "2026-12-18T06:40:00Z" });
  });
});

describe("bidMoment: a review is open", () => {
  const atReview = (gate: BidOpenGate) =>
    bid({
      run: run({ status: "waiting_for_human", step: "awaiting_compliance_review" }),
      open_gate: gate,
    });

  it("is mine when the review says this person can decide it, whatever their role", () => {
    const gate = complianceGate();
    const item = atReview(gate);
    expect(bidMoment(item, can("approver"), QUIET)).toEqual({
      holder: "review",
      moment: { kind: "review", gate, mine: true },
    });
    expect(momentOf(item, acts())).toEqual({ kind: "review", gate, mine: true });
  });

  it("is not mine when the review says this person cannot, whatever their role", () => {
    const gate = complianceGate(undefined, { can_decide: false });
    expect(momentOf(atReview(gate), can("admin"))).toEqual({ kind: "review", gate, mine: false });
  });

  it("carries the bid's own open review", () => {
    const gate = requirementGate();
    const moment = momentOf(atReview(gate));
    expect(moment.kind === "review" && moment.gate).toBe(gate);
  });

  it("is a review at the spend cap too, mine or not", () => {
    const mine = spendGate();
    expect(momentOf(atReview(mine))).toEqual({ kind: "review", gate: mine, mine: true });
    const theirs = spendGate({ can_decide: false });
    expect(momentOf(atReview(theirs))).toEqual({ kind: "review", gate: theirs, mine: false });
  });

  it("stays the review while this tab sends a file", () => {
    const gate = complianceGate();
    expect(momentOf(atReview(gate), can("admin"), SENDING)).toEqual({
      kind: "review",
      gate,
      mine: true,
    });
  });
});

describe("bidMoment: the run ended", () => {
  it.each([
    ["failed", "failed", "failed"],
    ["cancelled", "cancelled", "cancelled"],
    ["stopped", "stopped", "stopped"],
    ["sent_back", "completed", "changes_requested"],
  ] as const)("is ended, %s", (how, status, kind) => {
    const item = bid({ run: run({ status }), outcome: outcome(kind) });
    expect(bidMoment(item, can("admin"), QUIET)).toEqual({
      holder: how,
      moment: { kind: "ended", how },
    });
    // The same for a person who cannot start a run.
    expect(momentOf(item, can("approver"))).toEqual({ kind: "ended", how });
  });

  it("is ended, other, for a finished run with no outcome the api knows", () => {
    const item = bid({ run: run({ status: "completed" }) });
    expect(bidMoment(item, can("admin"), QUIET)).toEqual({
      holder: "other",
      moment: { kind: "ended", how: "other" },
    });
  });
});

describe("bidMoment: signed off", () => {
  const signed = bid({
    phase: SUBMISSION,
    run: run({ status: "completed" }),
    outcome: outcome("signed_off"),
  });

  it("is mine for a person who may make the pack and see it", () => {
    const both = acts("build_submission_pack", "view_submission_pack");
    expect(bidMoment(signed, both, QUIET)).toEqual({
      holder: "signed_off",
      moment: { kind: "signed", mine: true },
    });
    // One without the other: the page could not say what the pack is.
    expect(momentOf(signed, acts("build_submission_pack"))).toEqual({
      kind: "signed",
      mine: false,
    });
  });

  it("is not mine for anyone else, even one who may start a bid", () => {
    expect(momentOf(signed, acts("create_bid", "upload_client_docs"))).toEqual({
      kind: "signed",
      mine: false,
    });
    expect(momentOf(signed, acts())).toEqual({ kind: "signed", mine: false });
  });
});

describe("bidMoment: closed", () => {
  it.each<TenderStatus>(["submitted", "won", "lost", "withdrawn"])(
    "is closed once the bid is %s, whatever its run says and whoever looks",
    (status) => {
      const item = bid({
        status,
        run: run({ status: "completed" }),
        outcome: outcome("signed_off"),
      });
      expect(bidMoment(item, acts("build_submission_pack"), QUIET)).toEqual({
        holder: "closed",
        moment: { kind: "closed" },
      });
      expect(momentOf(item, acts())).toEqual({ kind: "closed" });
      expect(momentOf(bid({ status }))).toEqual({ kind: "closed" });
    },
  );
});
