import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type {
  BidListItemResponse,
  TenderResponse,
  TenderStatus,
  WorkflowRunResponse,
} from "../api/client";
import { bid, complianceGate, outcome, requirementGate, run } from "../home/testBids";
import { closeBid, runNow } from "./closeBid";
import type { CloseEnd, CloseParts } from "./closeBid";

// Ending a bid, request by request: the order, what each answer leads to, and
// what is never sent after a failure.

const OPEN = bid({ id: "b1", run: null });
const WORKING = bid({ id: "b1", run: run({ id: "r1" }) });
const WAITING = bid({
  id: "b1",
  run: run({ id: "r1", status: "waiting_for_human", step: "awaiting_compliance_review" }),
  open_gate: complianceGate(undefined, { gate_id: "g1" }),
});
const CANCELLED = bid({
  id: "b1",
  run: run({ id: "r1", status: "cancelled" }),
  outcome: outcome("cancelled"),
});

const NO_ANSWER = new TypeError("Failed to fetch");
const refused = (status: number, retryAfter: number | null = null) =>
  new ApiError(status, null, retryAfter);

interface Given {
  reads: (BidListItemResponse | Error)[];
  // What the cancel answers with: the run's status, or a failure.
  cancel?: string | Error;
  write?: Error;
}

async function close(asked: BidListItemResponse, to: TenderStatus, given: Given) {
  const sent: string[] = [];
  const reads = [...given.reads];
  const parts: CloseParts = {
    getTender: vi.fn(async () => {
      sent.push("read");
      const next = reads.shift();
      if (next === undefined) throw new Error("one read too many");
      if (next instanceof Error) throw next;
      return next;
    }),
    cancelWorkflowRun: vi.fn(async (runId: string) => {
      sent.push(`cancel ${runId}`);
      if (given.cancel instanceof Error) throw given.cancel;
      return { id: runId, status: given.cancel ?? "cancelled" } as WorkflowRunResponse;
    }),
    updateTender: vi.fn(async (_id: string, body: { status?: string }) => {
      expect(Object.keys(body)).toEqual(["status"]);
      sent.push(`set ${body.status}`);
      if (given.write) throw given.write;
      return {} as TenderResponse;
    }),
  };
  const end = await closeBid(asked, to, parts);
  expect(reads).toEqual([]);
  return { end, sent };
}

const trouble = (end: CloseEnd) => (end.kind === "failed" ? end.trouble : null);

describe("what the run is doing", () => {
  it("is going, waiting at a review, or neither", () => {
    expect(runNow(OPEN)).toEqual({ kind: "none" });
    expect(runNow(CANCELLED)).toEqual({ kind: "none" });
    expect(runNow(WORKING)).toEqual({ kind: "working", runId: "r1" });
    expect(runNow(WAITING)).toEqual({
      kind: "waiting",
      runId: "r1",
      gateId: "g1",
      gateType: "compliance_review",
    });
  });
});

describe("a bid with no run going", () => {
  it.each<[BidListItemResponse, TenderStatus]>([
    [OPEN, "withdrawn"],
    [CANCELLED, "submitted"],
    [bid({ id: "b1", status: "submitted" }), "won"],
    [bid({ id: "b1", status: "won" }), "lost"],
    [bid({ id: "b1", status: "withdrawn" }), "created"],
  ])("is read, and then its status is set", async (asked, to) => {
    const { end, sent } = await close(asked, to, { reads: [asked] });
    expect(end).toEqual({ kind: "done" });
    expect(sent).toEqual(["read", `set ${to}`]);
  });

  it("is left as a colleague marked it", async () => {
    const { end, sent } = await close(OPEN, "submitted", {
      reads: [{ ...OPEN, status: "withdrawn" }],
    });
    expect(end).toEqual({ kind: "moved" });
    expect(sent).toEqual(["read"]);
    // The same mark, too: theirs stands, and is said as theirs.
    const same = await close(OPEN, "submitted", { reads: [{ ...OPEN, status: "submitted" }] });
    expect(same.end).toEqual({ kind: "moved" });
  });

  it.each([
    [NO_ANSWER, { at: "read", status: null, retryAfter: null }],
    [refused(429, 40), { at: "read", status: 429, retryAfter: 40 }],
    [refused(404), { at: "gone" }],
  ])("sends nothing when it cannot be read first: %s", async (failure, why) => {
    const { end, sent } = await close(OPEN, "withdrawn", { reads: [failure] });
    expect(end).toEqual({ kind: "failed", trouble: why, cancelled: false, latest: null });
    expect(sent).toEqual(["read"]);
  });
});

describe("a bid whose run is going", () => {
  it.each([WORKING, WAITING])("has its run cancelled before its status is set", async (asked) => {
    const { end, sent } = await close(asked, "withdrawn", { reads: [asked] });
    expect(end).toEqual({ kind: "done" });
    expect(sent).toEqual(["read", "cancel r1", "set withdrawn"]);
  });

  it.each<[string, BidListItemResponse, BidListItemResponse]>([
    ["a run began", OPEN, WORKING],
    ["the run ended", WORKING, CANCELLED],
    ["the run reached a review", WORKING, WAITING],
    ["another review opened", WAITING, { ...WAITING, open_gate: requirementGate() }],
    ["another run is there", WORKING, { ...WORKING, run: run({ id: "r2" }) }],
  ])("is asked about again when %s meanwhile", async (_what, asked, latest) => {
    const { end, sent } = await close(asked, "withdrawn", { reads: [latest] });
    expect(end).toEqual({ kind: "ask_again", latest });
    expect(sent).toEqual(["read"]);
  });

  it("is not asked about again when the run only took its next step", async () => {
    const next = { ...WORKING, run: run({ id: "r1", step: "drafting" }), state_version: 9 };
    const { end } = await close(WORKING, "withdrawn", { reads: [next] });
    expect(end).toEqual({ kind: "done" });
  });

  it("keeps its run when it is closed already: that has a button of its own", async () => {
    const closed: BidListItemResponse = { ...WORKING, status: "submitted" };
    for (const to of ["won", "created"] as const) {
      const { end, sent } = await close(closed, to, { reads: [closed] });
      expect(end).toEqual({ kind: "done" });
      expect(sent).toEqual(["read", `set ${to}`]);
    }
  });
});

describe("a cancel that did not work", () => {
  it("stops when the run had just finished: it may have been signed off", async () => {
    const signed = bid({
      id: "b1",
      run: run({ id: "r1", status: "completed" }),
      outcome: outcome("signed_off"),
    });
    const { end, sent } = await close(WAITING, "withdrawn", {
      reads: [WAITING, signed],
      cancel: "completed",
    });
    expect(end).toEqual({ kind: "ask_again", latest: signed });
    expect(sent).toEqual(["read", "cancel r1", "read"]);

    const unread = await close(WAITING, "withdrawn", {
      reads: [WAITING, NO_ANSWER],
      cancel: "completed",
    });
    expect(trouble(unread.end)).toEqual({ at: "read", status: null, retryAfter: null });
  });

  it.each([
    [refused(403), { at: "cancel", status: 403, retryAfter: null }],
    [refused(429, 40), { at: "cancel", status: 429, retryAfter: 40 }],
  ])("failed outright only for a 403 and a 429: %s", async (failure, why) => {
    const { end, sent } = await close(WORKING, "withdrawn", { reads: [WORKING], cancel: failure });
    expect(end).toEqual({ kind: "failed", trouble: why, cancelled: false, latest: WORKING });
    expect(sent).toEqual(["read", "cancel r1"]);
  });

  describe.each([
    ["no answer", NO_ANSWER, null],
    ["a 500", refused(500), 500],
    ["a 504", refused(504), 504],
  ])("%s", (_name, failure, status) => {
    it("goes on when the bid says the run is cancelled", async () => {
      const { end, sent } = await close(WORKING, "withdrawn", {
        reads: [WORKING, CANCELLED],
        cancel: failure,
      });
      expect(end).toEqual({ kind: "done" });
      expect(sent).toEqual(["read", "cancel r1", "read", "set withdrawn"]);
    });

    it("says it could not when the run is still going", async () => {
      const { end, sent } = await close(WORKING, "withdrawn", {
        reads: [WORKING, WAITING],
        cancel: failure,
      });
      expect(end).toEqual({
        kind: "failed",
        trouble: { at: "cancel", status, retryAfter: null },
        cancelled: false,
        latest: WAITING,
      });
      expect(sent).toEqual(["read", "cancel r1", "read"]);
    });

    it("says it is not known when the bid cannot be read either", async () => {
      const { end, sent } = await close(WORKING, "withdrawn", {
        reads: [WORKING, NO_ANSWER],
        cancel: failure,
      });
      expect(end).toEqual({
        kind: "failed",
        trouble: { at: "cancel_unknown" },
        cancelled: false,
        latest: WORKING,
      });
      expect(sent).toEqual(["read", "cancel r1", "read"]);
    });

    it("asks again when the run ended by itself, or another began", async () => {
      const ended = { ...WORKING, run: run({ id: "r1", status: "failed" }) };
      const other = { ...WORKING, run: run({ id: "r2", status: "cancelled" }) };
      for (const latest of [ended, other]) {
        const { end } = await close(WORKING, "withdrawn", {
          reads: [WORKING, latest],
          cancel: failure,
        });
        expect(end).toEqual({ kind: "ask_again", latest });
      }
    });

    it("leaves the bid as a colleague marked it meanwhile", async () => {
      const { end } = await close(WORKING, "withdrawn", {
        reads: [WORKING, { ...CANCELLED, status: "submitted" }],
        cancel: failure,
      });
      expect(end).toEqual({ kind: "moved" });
    });
  });
});

describe("a status that was not set", () => {
  it("leaves an open bid with a cancelled run, and a second press only sets it", async () => {
    const first = await close(WAITING, "withdrawn", { reads: [WAITING], write: refused(403) });
    expect(first.end).toMatchObject({
      kind: "failed",
      trouble: { at: "status", status: 403 },
      cancelled: true,
      latest: { status: "created", run: { id: "r1", status: "cancelled" }, open_gate: null },
    });
    if (first.end.kind !== "failed" || first.end.latest === null) throw new Error("no bid");
    const second = await close(first.end.latest, "withdrawn", { reads: [CANCELLED] });
    expect(second.end).toEqual({ kind: "done" });
    expect(second.sent).toEqual(["read", "set withdrawn"]);
  });

  it("is not looked into when the api refused it", async () => {
    for (const status of [403, 422, 429]) {
      const { sent } = await close(OPEN, "won", { reads: [OPEN], write: refused(status) });
      expect(sent).toEqual(["read", "set won"]);
    }
  });

  it.each([NO_ANSWER, refused(500)])("may have worked: the bid says so (%s)", async (failure) => {
    const again = (last: BidListItemResponse | Error) =>
      close(OPEN, "withdrawn", { reads: [OPEN, last], write: failure });
    expect((await again({ ...OPEN, status: "withdrawn" })).end).toEqual({ kind: "done" });
    expect((await again({ ...OPEN, status: "submitted" })).end).toEqual({ kind: "moved" });
    expect((await again(OPEN)).end).toMatchObject({
      kind: "failed",
      trouble: { at: "status" },
      cancelled: false,
      latest: OPEN,
    });
    expect(trouble((await again(NO_ANSWER)).end)).toEqual({ at: "status_unknown" });
  });

  it("is said of a bid that has gone", async () => {
    const { end } = await close(OPEN, "withdrawn", { reads: [OPEN], write: refused(404) });
    expect(trouble(end)).toEqual({ at: "gone" });
  });
});
