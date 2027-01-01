import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RolePermissionsResponse } from "../api/client";
import { bidState } from "./bidState";
import {
  clientAndValue,
  complianceTally,
  deadlineWords,
  homeTitle,
  newCardWords,
  newsLines,
  openLine,
  bidsLine,
  reviewButton,
  reviewSentence,
  reviewThe,
  rowWords,
  tallyOf,
  waitingOn,
  whoCanDecide,
  whoStartsRuns,
  workingWords,
} from "./homeWords";
import { bid, can, complianceGate, DECIDER, outcome, requirementGate, run } from "./testBids";

// Noon in India on 18 Dec 2026. A due date given without a time is stored as
// the last second of its IST day.
const NOW = new Date("2026-12-18T06:30:00Z");
const dueOn = (day: number) => `2026-12-${day}T23:59:59+05:30`;

describe("homeTitle", () => {
  // The greeting goes by the browser's own clock, so these are local times.
  const at = (hour: number, minute = 0) => new Date(2026, 11, 18, hour, minute);

  it.each([
    [1, "One thing needs you"],
    [2, "Two things need you"],
    [9, "Nine things need you"],
    [10, "10 things need you"],
  ])("marks the count and what it needs, never today: %i", (count, marked) => {
    expect(homeTitle(count, "Asha", at(14))).toEqual({
      greeting: "Good afternoon, Asha.",
      marked,
      rest: " today.",
    });
  });

  it("marks nothing when nothing needs the person", () => {
    expect(homeTitle(0, "Asha", at(14))).toEqual({
      greeting: "Good afternoon, Asha.",
      marked: null,
      rest: "Nothing needs you today.",
    });
  });

  it.each([
    ["Good morning, Asha.", at(0)],
    ["Good morning, Asha.", at(11, 59)],
    ["Good afternoon, Asha.", at(12)],
    ["Good afternoon, Asha.", at(16, 59)],
    ["Good evening, Asha.", at(17)],
    ["Good evening, Asha.", at(23, 59)],
  ])("says %s at %s", (greeting, now) => {
    expect(homeTitle(1, "Asha", now).greeting).toBe(greeting);
  });

  it("greets with the time of day alone when there is no name to give", () => {
    expect(homeTitle(2, null, at(14)).greeting).toBe("Good afternoon.");
  });
});

describe("deadlineWords: which deadlines are near", () => {
  const open = (due: string | null, timeSet = false) =>
    bid({
      submission_due_at: due,
      due_time_set: timeSet,
      documents: { total: 1, parsed: 1, failed: 0 },
    });

  it("is near on an open bid due today", () => {
    const words = deadlineWords(open(dueOn(18)), "files_in", NOW);
    expect(words).toEqual({
      days: "Due today",
      date: "18 Dec, time not set",
      near: true,
      quiet: false,
    });
  });

  it("is near at three IST calendar days, and not at four", () => {
    expect(deadlineWords(open(dueOn(21)), "files_in", NOW)).toMatchObject({
      days: "3 days",
      near: true,
    });
    expect(deadlineWords(open(dueOn(22)), "files_in", NOW)).toMatchObject({
      days: "4 days",
      near: false,
    });
  });

  it("is never near on a signed-off bid, however close its deadline", () => {
    const signed = bid({ submission_due_at: dueOn(18), outcome: outcome("signed_off") });
    expect(deadlineWords(signed, "signed_off", NOW)).toMatchObject({
      days: "Due today",
      near: false,
    });
    expect(deadlineWords(signed, "signed_off", NOW).quiet).toBe(false);
  });

  it("says Deadline passed, quietly and never near, once the deadline has gone", () => {
    expect(deadlineWords(open(dueOn(17)), "files_in", NOW)).toEqual({
      days: "Deadline passed",
      date: "17 Dec, time not set",
      near: false,
      quiet: true,
    });
  });

  it("counts a deadline with a time as passed once that time has come, on the day itself", () => {
    const morning = open("2026-12-18T10:00:00+05:30", true);
    expect(deadlineWords(morning, "working", NOW)).toMatchObject({
      days: "Deadline passed",
      near: false,
      quiet: true,
    });
    const evening = open("2026-12-18T18:00:00+05:30", true);
    expect(deadlineWords(evening, "working", NOW)).toMatchObject({ days: "Due today", near: true });
  });

  it("never says overdue", () => {
    const words = deadlineWords(open("2026-11-02T23:59:59+05:30"), "failed", NOW);
    expect(JSON.stringify(words)).not.toMatch(/overdue/i);
  });

  it("shows only the date on a closed bid, and says quietly when there is no deadline", () => {
    const closed = bid({ status: "submitted", submission_due_at: dueOn(19) });
    expect(deadlineWords(closed, "closed", NOW)).toEqual({
      days: null,
      date: "19 Dec, time not set",
      near: false,
      quiet: false,
    });
    const none = { days: "No deadline set", date: null, near: false, quiet: true };
    expect(deadlineWords(open(null), "files_in", NOW)).toEqual(none);
    expect(deadlineWords(bid({ status: "won" }), "closed", NOW)).toEqual(none);
  });
});

describe("the review card's words", () => {
  it("counts a compliance review from its snapshot, and names what is left", () => {
    const gate = complianceGate({ fully_compliant: 30, partially_compliant: 3, non_compliant: 1 });
    expect(reviewSentence(gate)).toBe(
      "When this review opened, 30 of 34 requirements were met and 4 needed your judgement.",
    );
    // A count up to nine is a word, as in Home's title and on the Bid page.
    expect(reviewButton(gate)).toBe("Review the four");
    expect(complianceTally(gate)).toEqual([
      { label: "met", count: 30, tone: "amber" },
      { label: "partly met", count: 3, tone: "slate" },
      { label: "not met", count: 1, tone: "alarm" },
    ]);
  });

  it("says the answer when one is left, a word up to nine, then a figure", () => {
    expect(reviewThe(1)).toBe("Review the answer");
    expect(reviewThe(2)).toBe("Review the two");
    expect(reviewThe(9)).toBe("Review the nine");
    expect(reviewThe(10)).toBe("Review the 10");
    const one = complianceGate({ fully_compliant: 33, non_compliant: 1 });
    expect(reviewButton(one)).toBe("Review the answer");
    // Every answer met: there is no count to put on the button.
    expect(reviewButton(complianceGate({ fully_compliant: 34 }))).toBe("Open the review");
  });

  it("takes the api's own count of what needs a person, when the review has one", () => {
    // Four are not met. When the review opened again one of them was approved
    // already, and two met ones needed a person.
    const counts = { fully_compliant: 30, partially_compliant: 3, non_compliant: 1 };
    const again = (needs_judgement_count: number | null) => {
      const gate = complianceGate(counts);
      return { ...gate, summary: { ...gate.summary, needs_judgement_count } };
    };
    expect(reviewSentence(again(5))).toBe(
      "When this review opened, 30 of 34 requirements were met and 5 needed your judgement.",
    );
    expect(reviewButton(again(5))).toBe("Review the five");
    expect(reviewSentence(again(0))).toBe(
      "When this review opened, 30 of 34 requirements were met and none needed your judgement.",
    );
    expect(reviewButton(again(0))).toBe("Open the review");
    // A review from before the count: every answer not met, as before.
    expect(reviewSentence(again(null))).toBe(
      "When this review opened, 30 of 34 requirements were met and 4 needed your judgement.",
    );
  });

  describe("when some answers are closed to this person", () => {
    const COUNTS = { fully_compliant: 30, partially_compliant: 3, non_compliant: 1 };
    const waiting = (
      closed_needs_judgement_count: number,
      counts: Record<string, number> | null = COUNTS,
    ) => complianceGate(counts, { closed_needs_judgement_count });

    // The stored count is everybody's and from when the review opened, and this one is
    // this person's and of now. So neither is taken from the other.
    it("says how many wait for somebody else, beside the count and not out of it", () => {
      expect(reviewSentence(waiting(2))).toBe(
        "When this review opened, 30 of 34 requirements were met and 4 needed somebody's judgement. Two answers wait for somebody else.",
      );
      expect(reviewSentence(waiting(1))).toBe(
        "When this review opened, 30 of 34 requirements were met and 4 needed somebody's judgement. One answer waits for somebody else.",
      );
    });

    it("also where none did when the review opened, or nobody counted", () => {
      expect(reviewSentence(waiting(1, { fully_compliant: 34 }))).toBe(
        "When this review opened, 34 of 34 requirements were met and none needed anybody's judgement. One answer waits for somebody else.",
      );
      expect(reviewSentence(waiting(2, null))).toBe(
        "When this review opened, TenderOS had answered 34 requirements. Two answers wait for somebody else.",
      );
    });

    it("puts no number on the button, because theirs is not known there", () => {
      expect(reviewButton(waiting(0))).toBe("Review the four");
      expect(reviewButton(waiting(2))).toBe("Open the review");
      expect(reviewButton(waiting(4))).toBe("Open the review");
    });
  });

  it("makes the same tally from any count by status, in the status map's order", () => {
    // The Bid page gives it the live counts, not a card's snapshot.
    expect(
      tallyOf({ not_reviewed: 2, non_compliant: 1, fully_compliant: 30, partially_compliant: 0 }),
    ).toEqual([
      { label: "met", count: 30, tone: "amber" },
      { label: "not met", count: 1, tone: "alarm" },
      { label: "not checked", count: 2, tone: "neutral" },
    ]);
    expect(tallyOf({})).toEqual([]);
    // A status the map does not know is left out, not drawn without a colour.
    expect(tallyOf({ something_new: 3 })).toEqual([]);
  });

  it("has no tally and no count on a compliance review opened before the counts by status", () => {
    const gate = complianceGate(null);
    expect(complianceTally(gate)).toBeNull();
    expect(reviewSentence(gate)).toBe(
      "When this review opened, TenderOS had answered 34 requirements.",
    );
    expect(reviewButton(gate)).toBe("Open the review");
  });

  it("opens any other review by its own name", () => {
    const gate = requirementGate();
    expect(reviewSentence(gate)).toBe(
      "When this review opened, TenderOS had found 42 requirements, 18 of them mandatory.",
    );
    expect(reviewButton(gate)).toBe("Open the review");
    expect(complianceTally(gate)).toBeNull();
  });

  it("says who can decide, with this person first as You", () => {
    const gate = complianceGate(undefined, {
      deciders: [DECIDER, { user_id: "u1", display_name: "Pat Person", role: "admin" }],
    });
    expect(whoCanDecide(gate, "u1")).toBe("You or Meera Iyer can confirm compliance.");
    expect(waitingOn(gate, "u9")).toBe(
      "Waiting on Meera Iyer or Pat Person to confirm compliance.",
    );
    expect(waitingOn(complianceGate(undefined, { deciders: [] }), "u1")).toBe(
      "Waiting for someone who can confirm compliance.",
    );
  });
});

describe("rowWords: the pill and the line", () => {
  // A day of another year is said with its year, so these are read on a day of
  // theirs.
  beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  const words = (item: ReturnType<typeof bid>, role: Parameters<typeof can>[0] = "admin") =>
    rowWords(item, bidState(item, can(role)), "u1");

  it("says Approved with who signed it off, and when", () => {
    const signed = bid({
      run: run({ status: "completed" }),
      phase: { number: 3, label: "Submission" },
      outcome: outcome("signed_off", {
        decided_by_name: "Meera Iyer",
        decided_at: "2026-12-09T06:00:00Z",
      }),
    });
    expect(words(signed)).toMatchObject({
      pill: "Approved",
      tone: "amber",
      line: "Signed off by Meera Iyer on 9 Dec",
    });
  });

  it("says Needs you only when the card is this person's", () => {
    const item = bid({ run: run({ status: "waiting_for_human" }), open_gate: complianceGate() });
    expect(words(item)).toMatchObject({
      pill: "Needs you",
      tone: "ink",
      line: "Confirm compliance",
    });
    const theirs = bid({
      run: run({ status: "waiting_for_human" }),
      open_gate: complianceGate(undefined, { can_decide: false }),
    });
    expect(words(theirs)).toMatchObject({ pill: "In review", tone: "neutral" });
  });

  it("shows TenderOS at work, and how far the reading has come", () => {
    const item = bid({ run: run({ extraction: { done: 12, total: 30 } }) });
    expect(words(item)).toMatchObject({
      pill: "TenderOS",
      tone: "slate",
      working: true,
      line: "Reading the tender, 12 of 30 parts",
      phase: "1 of 3 · The tender",
    });
    expect(workingWords(bid({ run: run({ step: null }) }))).toBe("Starting the run");
    expect(workingWords(bid({ run: run({ step: "awaiting_compliance_review" }) }))).toBe(
      "Opening a review",
    );
  });

  it("says how a run failed, in words", () => {
    const failed = bid({
      run: run({ status: "failed" }),
      outcome: outcome("failed", {
        reason: { code: "TIMED_OUT", message: "Timed out taking requirements" },
      }),
    });
    expect(words(failed)).toMatchObject({
      pill: "Run failed",
      tone: "alarm",
      line: "Timed out while taking the requirements",
    });
  });

  it("names the review a bid was stopped at, and who stopped it", () => {
    const stopped = bid({
      run: run({ status: "stopped" }),
      outcome: outcome("stopped", {
        gate_type: "compliance_review",
        decided_by_name: "Meera Iyer",
      }),
    });
    expect(words(stopped)).toMatchObject({
      pill: "Stopped",
      line: "Stopped at the compliance review by Meera Iyer",
    });
  });

  it("asks for the documents only of someone who can add them", () => {
    expect(words(bid(), "proposal_writer")).toMatchObject({
      pill: "Needs you",
      line: "Add the tender documents",
      phase: "Not started",
    });
    expect(words(bid(), "approver")).toMatchObject({
      pill: "Not started",
      line: "Waiting for the tender documents",
    });
  });

  it("counts the files being prepared, and the ones that could not be read", () => {
    expect(words(bid({ documents: { total: 5, parsed: 3, failed: 0 } }))).toMatchObject({
      pill: "TenderOS",
      line: "Preparing the files, 3 of 5 done",
    });
    expect(words(bid({ documents: { total: 5, parsed: 4, failed: 1 } }))).toMatchObject({
      pill: "Needs you",
      line: "1 of 5 files could not be read",
    });
  });

  it("gives a closed bid its status word in the pill, with no line, and says it once", () => {
    expect(words(bid({ status: "won" }))).toMatchObject({
      pill: "Won",
      line: null,
      phase: "Closed",
    });
    expect(words(bid({ status: "withdrawn" }))).toMatchObject({
      pill: "Withdrawn",
      phase: "Closed",
    });
  });

  it("shows the client and the value in words, or that the value is not set", () => {
    expect(
      clientAndValue(
        bid({ client_name: "Kaveri Metro Rail Corporation", estimated_value: "960000000.00" }),
      ),
    ).toBe("Kaveri Metro Rail Corporation · ₹96 crore");
    expect(clientAndValue(bid())).toBe("value not set");
  });
});

describe("the lines under the headings", () => {
  it("counts the open bids, and every bid of a chip", () => {
    expect(openLine(1)).toBe("1 open");
    expect(openLine(5)).toBe("5 open, closest deadline first");
    expect(bidsLine(1, "closed")).toBe("1 bid");
  });

  it("names each chip's order: closest open, latest closed, earliest of all", () => {
    expect(bidsLine(12, "open")).toBe("12 bids, closest deadline first");
    expect(bidsLine(12, "closed")).toBe("12 bids, latest deadline first");
    expect(bidsLine(12, "all")).toBe("12 bids, earliest deadline first");
  });
});

describe("newsLines: news that is not a card", () => {
  const roles: RolePermissionsResponse[] = [
    { role: "bid_manager", actions: ["create_bid"] },
    { role: "admin", actions: ["create_bid"] },
    { role: "approver", actions: [] },
  ] as RolePermissionsResponse[];

  const failed = bid({
    name: "Kaveri Metro",
    run: run({ status: "failed" }),
    outcome: outcome("failed", { reason: { code: "TIMED_OUT", message: "Timed out" } }),
  });
  const signed = bid({
    name: "Port Trust",
    submission_due_at: dueOn(30),
    outcome: outcome("signed_off"),
  });

  const news = (
    bids: ReturnType<typeof bid>[],
    role: "admin" | "approver" = "admin",
    starters: string | null = null,
  ) =>
    newsLines(
      bids,
      bids.map((b) => bidState(b, can(role))),
      can(role),
      starters,
      NOW,
    );

  it("gives a failed run and a signed-off bid the pill of their own rows", () => {
    expect(news([failed, signed])).toEqual([
      {
        id: failed.id,
        pill: "Run failed",
        tone: "alarm",
        words:
          "The run on Kaveri Metro timed out while taking the requirements. You can start it again from the bid.",
      },
      {
        id: signed.id,
        pill: "Approved",
        tone: "amber",
        words: "Port Trust is signed off, 12 days before its deadline.",
      },
    ]);
  });

  it("tells a person who cannot start a run who can, once the role table is in", () => {
    const starters = whoStartsRuns(roles);
    expect(starters).toBe("A bid manager or an admin");
    expect(news([failed], "approver", starters)[0].words).toBe(
      "The run on Kaveri Metro timed out while taking the requirements. A bid manager or an admin can start it again.",
    );
    expect(news([failed], "approver", null)[0].words).toBe(
      "The run on Kaveri Metro timed out while taking the requirements.",
    );
  });

  it("tells of two bids at most, closest deadline first", () => {
    const third = bid({ name: "Third", outcome: outcome("signed_off") });
    expect(news([signed, failed, third]).map(({ id }) => id)).toEqual([signed.id, failed.id]);
  });

  it("makes each line whole: two failed runs each say how to start them again", () => {
    const other = bid({
      name: "Canal works",
      run: run({ status: "failed" }),
      outcome: outcome("failed", { reason: { code: "WORKER_LOST", message: "Lost" } }),
    });
    expect(news([failed, other]).map(({ words }) => words)).toEqual([
      "The run on Kaveri Metro timed out while taking the requirements. You can start it again from the bid.",
      "The run on Canal works stopped when the machine running it was lost. You can start it again from the bid.",
    ]);
  });
});

describe("newCardWords: what the status region says", () => {
  it("names the review and the bid", () => {
    const item = bid({
      name: "Kaveri Metro",
      run: run({ status: "waiting_for_human" }),
      open_gate: complianceGate(),
    });
    expect(newCardWords(item, bidState(item, can("admin")))).toBe(
      "Confirm compliance is waiting for you on Kaveri Metro.",
    );
  });

  it("says a bid's files are all in without calling it ready", () => {
    const item = bid({ name: "Port Trust", documents: { total: 2, parsed: 2, failed: 0 } });
    const words = newCardWords(item, bidState(item, can("admin")));
    expect(words).toBe("Every file on Port Trust is in, and its run can start.");
    expect(words).not.toMatch(/ready/i);
  });
});
