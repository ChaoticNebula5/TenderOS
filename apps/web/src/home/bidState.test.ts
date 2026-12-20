import { describe, expect, it } from "vitest";
import { bidState, isUnfinished } from "./bidState";
import { bid, can, complianceGate, outcome, run } from "./testBids";

// Who holds each bid, the card it gives this person, and its phase bar. The
// order of the cases is the order bidState checks them in.

describe("bidState: who holds the bid", () => {
  it.each([
    [
      "closed",
      bid({ status: "submitted", outcome: outcome("signed_off"), open_gate: complianceGate() }),
    ],
    ["signed_off", bid({ outcome: outcome("signed_off"), open_gate: complianceGate() })],
    ["review", bid({ run: run({ status: "waiting_for_human" }), open_gate: complianceGate() })],
    ["working", bid({ run: run(), outcome: outcome("failed") })],
    ["failed", bid({ run: run({ status: "failed" }), outcome: outcome("failed") })],
    ["stopped", bid({ run: run({ status: "stopped" }), outcome: outcome("stopped") })],
    ["cancelled", bid({ run: run({ status: "cancelled" }), outcome: outcome("cancelled") })],
    [
      "sent_back",
      bid({ run: run({ status: "completed" }), outcome: outcome("changes_requested") }),
    ],
    ["other", bid({ run: run({ status: "completed" }) })],
    ["no_documents", bid()],
    ["file_failed", bid({ documents: { total: 3, parsed: 1, failed: 1 } })],
    ["preparing", bid({ documents: { total: 3, parsed: 2, failed: 0 } })],
    ["files_in", bid({ documents: { total: 3, parsed: 3, failed: 0 } })],
  ])("%s", (holder, item) => {
    expect(bidState(item, can("admin")).holder).toBe(holder);
  });
});

describe("bidState: the card, only for a person who can act on it", () => {
  it("gives a review card only when the review says this person can decide it", () => {
    const mine = bid({ run: run({ status: "waiting_for_human" }), open_gate: complianceGate() });
    const theirs = bid({
      run: run({ status: "waiting_for_human" }),
      open_gate: complianceGate(undefined, { can_decide: false }),
    });
    // The role does not decide it: the review's own answer does.
    expect(bidState(mine, can("approver")).card).toBe("review");
    expect(bidState(theirs, can("admin")).card).toBeNull();
  });

  it.each([
    ["proposal_writer", "add_documents"],
    ["commercial_reviewer", "add_documents"],
    ["talent_reviewer", null],
    ["approver", null],
  ] as const)("a bid with no documents: %s gets %s", (role, card) => {
    expect(bidState(bid(), can(role)).card).toBe(card);
  });

  it("a file that could not be read is for whoever can upload", () => {
    const item = bid({ documents: { total: 2, parsed: 1, failed: 1 } });
    expect(bidState(item, can("solution_architect")).card).toBe("fix_file");
    expect(bidState(item, can("approver")).card).toBeNull();
  });

  it("starting the run is for whoever can start a bid, not whoever uploaded", () => {
    const item = bid({ documents: { total: 2, parsed: 2, failed: 0 } });
    expect(bidState(item, can("bid_manager")).card).toBe("start_run");
    expect(bidState(item, can("proposal_writer")).card).toBeNull();
  });

  it("gives no card while files are still being prepared, or once a run exists", () => {
    expect(
      bidState(bid({ documents: { total: 2, parsed: 1, failed: 0 } }), can("admin")).card,
    ).toBeNull();
    expect(bidState(bid({ run: run() }), can("admin")).card).toBeNull();
  });
});

describe("bidState: the phase bar", () => {
  const at = (number: 1 | 2 | 3) => ({
    number,
    label: (["The tender", "Our response", "Signed off"] as const)[number - 1],
  });

  it("is all done on a signed-off bid, open or closed, and all later before any run", () => {
    expect(bidState(bid({ outcome: outcome("signed_off") }), can("admin")).phases).toEqual([
      "done",
      "done",
      "done",
    ]);
    const wonSigned = bid({
      status: "won",
      run: run({ status: "completed" }),
      outcome: outcome("signed_off"),
      phase: at(3),
    });
    expect(bidState(wonSigned, can("admin")).phases).toEqual(["done", "done", "done"]);
    expect(bidState(bid(), can("admin")).phases).toEqual(["later", "later", "later"]);
  });

  it("shows how far a closed bid's run got, and nothing as now", () => {
    // Closed with no run: nothing was done.
    expect(bidState(bid({ status: "submitted" }), can("admin")).phases).toEqual([
      "later",
      "later",
      "later",
    ]);
    // Withdrawn while its run was in the response: the phase it reached is not now.
    const withdrawn = bid({ status: "withdrawn", run: run(), phase: at(2) });
    expect(bidState(withdrawn, can("admin")).phases).toEqual(["done", "later", "later"]);
    // Lost after its run failed in the tender: the failure stays.
    const lostFailed = bid({
      status: "lost",
      run: run({ status: "failed" }),
      outcome: outcome("failed"),
      phase: at(1),
    });
    expect(bidState(lostFailed, can("admin")).phases).toEqual(["failed", "later", "later"]);
  });

  it("marks the bid's phase now while it moves, and failed where it stopped", () => {
    expect(bidState(bid({ run: run(), phase: at(2) }), can("admin")).phases).toEqual([
      "done",
      "now",
      "later",
    ]);
    const failed = bid({
      run: run({ status: "failed" }),
      outcome: outcome("failed"),
      phase: at(2),
    });
    expect(bidState(failed, can("admin")).phases).toEqual(["done", "failed", "later"]);
    const sentBack = bid({
      run: run({ status: "completed" }),
      outcome: outcome("changes_requested"),
      phase: at(1),
    });
    expect(bidState(sentBack, can("admin")).phases).toEqual(["failed", "later", "later"]);
  });

  it("does not mark a cancelled run's phase as failed", () => {
    const cancelled = bid({
      run: run({ status: "cancelled" }),
      outcome: outcome("cancelled"),
      phase: at(3),
    });
    expect(bidState(cancelled, can("admin")).phases).toEqual(["done", "done", "later"]);
  });

  it("marks nothing as now when a finished run's outcome is not one the list knows", () => {
    const finished = bid({ run: run({ status: "completed" }), phase: at(2) });
    expect(bidState(finished, can("admin"))).toEqual({
      holder: "other",
      card: null,
      phases: ["done", "later", "later"],
    });
  });
});

describe("isUnfinished: what keeps the list being read", () => {
  it.each([
    ["a working run", bid({ run: run() }), true],
    [
      "an open review",
      bid({ run: run({ status: "waiting_for_human" }), open_gate: complianceGate() }),
      true,
    ],
    ["files being prepared", bid({ documents: { total: 2, parsed: 1, failed: 0 } }), true],
    ["a failed run", bid({ run: run({ status: "failed" }), outcome: outcome("failed") }), false],
    ["no documents", bid(), false],
    ["every file in", bid({ documents: { total: 2, parsed: 2, failed: 0 } }), false],
    ["a closed bid", bid({ status: "lost", run: run() }), false],
  ])("%s: %s", (_, item, unfinished) => {
    expect(isUnfinished(item)).toBe(unfinished);
  });
});
