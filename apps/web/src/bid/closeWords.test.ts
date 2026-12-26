import { describe, expect, it } from "vitest";
import type { RunNow } from "./closeBid";
import { END_ACT, closeFailed, endQuestion, insteadOf, isEndAct } from "./closeWords";

// The sentences about ending a bid: the question, in the words for what the
// run is doing, and why it did not work.

const NONE: RunNow = { kind: "none" };
const WORKING: RunNow = { kind: "working", runId: "r1" };
const WAITING: RunNow = {
  kind: "waiting",
  runId: "r1",
  gateId: "g1",
  gateType: "compliance_review",
};
const ALL_STAYS = "Everything on it stays, and you can open it again.";
const STILL_WORKING =
  "TenderOS is still working on it, so this cancels the run too. Everything done so far stays on the bid.";
const AT_A_REVIEW =
  "Its run is waiting at the compliance review, so this cancels the run and closes that review. Everything done so far stays on the bid.";

describe("the question", () => {
  it.each([
    ["withdrawn", WORKING, "Withdraw this bid?", STILL_WORKING],
    ["withdrawn", WAITING, "Withdraw this bid?", AT_A_REVIEW],
    ["withdrawn", NONE, "Withdraw this bid?", ALL_STAYS],
    ["submitted", WORKING, "Mark this bid submitted?", STILL_WORKING],
    ["submitted", WAITING, "Mark this bid submitted?", AT_A_REVIEW],
    ["submitted", NONE, "Mark this bid submitted?", ALL_STAYS],
  ] as const)("%s, %o", (to, now, question, consequence) => {
    expect(endQuestion(to, now, false)).toMatchObject({ question, consequence });
    expect(endQuestion(to, now, true).consequence).toBe(
      `${consequence} What you changed above is not saved.`,
    );
  });

  it("names the run in its answers only while one is going", () => {
    const answers = (to: "withdrawn" | "submitted", now: RunNow) => {
      const { confirm, keep } = endQuestion(to, now, false);
      return [confirm, keep];
    };
    expect(answers("withdrawn", WORKING)).toEqual(["Withdraw it and cancel the run", "Keep going"]);
    expect(answers("submitted", WAITING)).toEqual([
      "Mark it submitted and cancel the run",
      "Keep going",
    ]);
    expect(answers("withdrawn", NONE)).toEqual(["Withdraw it", "Keep it open"]);
    expect(answers("submitted", NONE)).toEqual(["Mark it submitted", "Keep it open"]);
  });
});

describe("why it did not work", () => {
  const cancel = (status: number | null, retryAfter: number | null = null) =>
    closeFailed({ at: "cancel", status, retryAfter }, false, "withdrawn");
  const set = (status: number | null, cancelled: boolean, retryAfter: number | null = null) =>
    closeFailed({ at: "status", status, retryAfter }, cancelled, "withdrawn");

  it("says a cancel failed outright for a 403 and a 429 only", () => {
    expect(cancel(403)).toBe("Your role here can no longer cancel a run, so nothing is changed.");
    expect(cancel(429, 40)).toBe(
      "TenderOS is busy, so nothing is changed. Try again in 40 seconds.",
    );
    for (const status of [null, 500, 504]) {
      expect(cancel(status)).toBe(
        "TenderOS could not cancel the run just now, so the bid is not withdrawn. Try again.",
      );
    }
    expect(closeFailed({ at: "cancel_unknown" }, false, "withdrawn")).toBe(
      "It is not known whether the run was cancelled. The bid is not withdrawn yet. Trying again is safe.",
    );
  });

  it("says the half that was done", () => {
    const half = "The run is cancelled, but the bid is not withdrawn yet.";
    expect(set(500, true)).toBe(`${half} Try again.`);
    expect(set(403, true)).toBe(`${half} Your role here can no longer change it.`);
    expect(set(429, true, 40)).toBe(`${half} TenderOS is busy. Try again in 40 seconds.`);
    expect(closeFailed({ at: "status_unknown" }, true, "withdrawn")).toBe(
      "The run is cancelled. TenderOS did not answer, so it is not known whether the bid was changed. Trying again is safe.",
    );
  });

  it("names no run when there was none", () => {
    expect(set(500, false)).toBe(
      "TenderOS could not do this just now, so the bid is not withdrawn. Try again.",
    );
    expect(set(403, false)).toBe(
      "Your role here can no longer change a bid, so nothing is changed.",
    );
    expect(set(429, false)).toBe("TenderOS is busy, so nothing is changed. Try again in a minute.");
    expect(closeFailed({ at: "status_unknown" }, false, "won")).toBe(
      "TenderOS did not answer, so it is not known whether the bid was changed. Trying again is safe.",
    );
  });

  it("says a read that failed first changed nothing", () => {
    const read = (status: number | null, retryAfter: number | null) =>
      closeFailed({ at: "read", status, retryAfter }, false, "won");
    expect(read(null, null)).toBe(
      "TenderOS could not check the bid first. Nothing is changed. Try again.",
    );
    expect(read(429, 1)).toBe("TenderOS is busy, so nothing is changed. Try again in 1 second.");
    expect(closeFailed({ at: "gone" }, false, "won")).toBe("This bid is not here any more.");
  });

  it.each([
    ["submitted", "is not marked submitted"],
    ["won", "is not marked won"],
    ["lost", "is not marked lost"],
    ["withdrawn", "is not withdrawn"],
    ["created", "is not open again"],
  ] as const)("says what the bid is not: %s", (to, words) => {
    expect(closeFailed({ at: "status", status: 500, retryAfter: null }, false, to)).toBe(
      `TenderOS could not do this just now, so the bid ${words}. Try again.`,
    );
  });
});

describe("the choices and the buttons", () => {
  it("offers what the bid is not, and the way back", () => {
    const offered = (status: "won" | "lost") => insteadOf(status).map(({ words }) => words);
    expect(offered("won")).toEqual(["Submitted, no answer yet", "Lost", "Open the bid again"]);
    expect(offered("lost")).toEqual(["Submitted, no answer yet", "Won", "Open the bid again"]);
    expect(insteadOf("won").map(({ act }) => END_ACT[act].to)).toEqual([
      "submitted",
      "lost",
      "created",
    ]);
    expect(insteadOf("lost").map(({ act }) => END_ACT[act].to)).toEqual([
      "submitted",
      "won",
      "created",
    ]);
  });

  it("knows an ending from another press", () => {
    expect(isEndAct("mark_won")).toBe(true);
    expect(isEndAct("change_status")).toBe(false);
    expect(isEndAct("make_pack")).toBe(false);
  });
});
