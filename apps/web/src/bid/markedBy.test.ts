import { describe, expect, it } from "vitest";
import type { BidHistoryEntry } from "../api/client";
import { beforeDeadline, markedWhen, markingOf, reopenedSince } from "./markedBy";
import type { Marking } from "./markedBy";
import { ASHA, GONE, MEERA, entry } from "./testHistory";

// Who marked a bid, and when, and what is left out when the history does not
// say. Days are India's: the suite runs in UTC, where they turn at 18:30.

// Noon in India on 18 Dec 2026.
const VIEW = { now: new Date("2026-12-18T06:30:00Z"), viewerZone: "Asia/Kolkata" };
// 15:00 in India on 8 Jan 2027.
const DUE = "2027-01-08T15:00:00+05:30";

const AT = "2026-12-16T05:35:00Z";
const once = (overrides: Partial<BidHistoryEntry> = {}) =>
  entry({ bid_marked_submitted: 1 }, { at: AT, ...overrides });

describe("who marked it", () => {
  it("is this person, somebody by name, or nobody named", () => {
    expect(markingOf([once({ actor: ASHA })], "submitted", "u1")?.by).toBe("you");
    expect(markingOf([once({ actor: MEERA })], "submitted", "u1")?.by).toEqual({
      name: "Meera Iyer",
    });
    expect(markingOf([once({ actor: GONE })], "submitted", "u1")?.by).toBeNull();
    // With nobody signed in, nobody is "you", an entry with no person least.
    const nobody = once({ actor: { kind: "person", user_id: null, display_name: null } });
    expect(markingOf([nobody], "submitted", null)?.by).toBeNull();
  });

  it("is taken from the newest entry that holds this status, and no other", () => {
    const entries = [
      entry({ bid_details_edited: 1 }, { actor: MEERA, at: "2026-12-18T05:00:00Z" }),
      once({ actor: ASHA }),
      once({ actor: MEERA, at: "2026-12-10T05:00:00Z" }),
    ];
    expect(markingOf(entries, "submitted", null)).toEqual({
      by: { name: "Asha Rao" },
      day: AT,
      at: AT,
    });
    for (const status of ["won", "lost", "withdrawn"] as const) {
      expect(markingOf(entries, status, "u1")).toBeNull();
    }
    expect(markingOf([], "submitted", "u1")).toBeNull();
  });

  it("is not known when two people's entries overlap: neither says whose row was later", () => {
    const mine = entry(
      { bid_marked_won: 1, bid_details_edited: 1 },
      { actor: ASHA, first_at: "2026-12-16T05:30:00Z", at: "2026-12-16T05:39:00Z" },
    );
    const theirs = entry({ bid_marked_won: 1 }, { actor: MEERA, at: "2026-12-16T05:35:00Z" });
    expect(markingOf([mine, theirs], "won", "u1")).toBeNull();
    const before = { ...theirs, at: "2026-12-16T05:29:00Z", first_at: "2026-12-16T05:29:00Z" };
    expect(markingOf([mine, before], "won", "u1")?.by).toBe("you");
  });
});

describe("when", () => {
  const whenOf = (one: BidHistoryEntry, view = VIEW) =>
    markedWhen(markingOf([one], "submitted", "u1")!, view);

  it("has the time only when the entry holds that one row", () => {
    expect(whenOf(once())).toBe(" on 16 Dec at 11:05");
    expect(whenOf(once({ at: "2026-12-18T05:35:00Z" }))).toBe(" at 11:05 today");
    // Outside India the time says whose it is.
    expect(whenOf(once(), { ...VIEW, viewerZone: "UTC" })).toBe(" on 16 Dec at 11:05 IST");
    expect(whenOf(once({ at: "2025-12-16T05:35:00Z" }))).toBe(" on 16 Dec 2025 at 11:05");
  });

  it("has the day alone when the entry holds more rows", () => {
    const several = (first_at: string, at: string) =>
      entry({ bid_marked_submitted: 1, bid_details_edited: 1 }, { first_at, at });
    expect(whenOf(several("2026-12-16T05:30:00Z", AT))).toBe(" on 16 Dec");
    expect(whenOf(several("2026-12-18T05:30:00Z", "2026-12-18T05:35:00Z"))).toBe(" today");
    // 23:59 and 00:01 in India, one day in UTC: not even the day is known.
    expect(whenOf(several("2026-12-16T18:29:00Z", "2026-12-16T18:31:00Z"))).toBe("");
    // 23:51 and 23:59 in India are one day, and so are 00:01 and 00:05.
    expect(whenOf(several("2026-12-16T18:21:00Z", "2026-12-16T18:29:00Z"))).toBe(" on 16 Dec");
    expect(whenOf(several("2026-12-16T18:31:00Z", "2026-12-16T18:35:00Z"))).toBe(" on 17 Dec");
  });
});

describe("how long before the deadline", () => {
  const exact = (at: string): Marking => ({ by: "you", day: at, at });
  const dayOnly = (day: string): Marking => ({ by: "you", day, at: null });

  it.each([
    ["2027-01-06T05:35:00Z", ", two days before the deadline"],
    ["2027-01-07T05:35:00Z", ", one day before the deadline"],
    ["2026-12-20T05:35:00Z", ", 19 days before the deadline"],
    // 23:59 in India on 6 Jan, and 00:01 on 7 Jan: UTC calls both the 6th.
    ["2027-01-06T18:29:00Z", ", two days before the deadline"],
    ["2027-01-06T18:31:00Z", ", one day before the deadline"],
    ["2027-01-08T09:29:00Z", ", on the day it was due"],
    ["2027-01-08T09:30:00Z", ", after the deadline"],
    ["2027-01-09T05:00:00Z", ", after the deadline"],
  ])("%s: %s", (at, words) => {
    expect(beforeDeadline(exact(at), DUE, true)).toBe(words);
  });

  it("says only the day when one of the two times is not known", () => {
    const late = "2027-01-08T12:00:00Z";
    expect(beforeDeadline(dayOnly(late), DUE, true)).toBe(", on the day it was due");
    // A due date with no time is stored as the end of its day.
    const noTime = "2027-01-08T23:59:59+05:30";
    expect(beforeDeadline(exact(late), noTime, false)).toBe(", on the day it was due");
  });

  it("says nothing with no deadline, or no day", () => {
    expect(beforeDeadline(exact(AT), null, false)).toBe("");
    expect(beforeDeadline({ by: "you", day: null, at: null }, DUE, true)).toBe("");
  });

  it("can be the bid's own", () => {
    expect(beforeDeadline(exact("2027-01-03T04:35:00Z"), DUE, true, "its")).toBe(
      ", five days before its deadline",
    );
    expect(beforeDeadline(exact("2027-01-09T04:35:00Z"), DUE, true, "its")).toBe(
      ", after its deadline",
    );
  });
});

describe("a bid opened again after it", () => {
  const sent = once();
  const opened = entry({ bid_reopened: 1 }, { at: "2026-12-17T05:00:00Z" });

  it("is one whose reopening is newer, or in the same entry", () => {
    expect(reopenedSince([opened, sent], "submitted")).toBe(true);
    expect(reopenedSince([entry({ bid_marked_submitted: 1, bid_reopened: 1 })], "submitted")).toBe(
      true,
    );
    expect(reopenedSince([sent, opened], "submitted")).toBe(false);
    expect(reopenedSince([sent], "submitted")).toBe(false);
  });
});
