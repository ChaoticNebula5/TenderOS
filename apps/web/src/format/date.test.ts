import { afterEach, describe, expect, it, vi } from "vitest";
import {
  daysLeft,
  formatClock,
  formatDate,
  formatDay,
  formatDayInFull,
  formatDayOf,
  formatDaysLeft,
  formatDue,
  formatDueInFull,
  formatLetterDate,
  formatWhen,
} from "./date";

// Fake dates. Every case passes `now`, and the zone where it matters, so no
// result depends on the day or the machine the tests run on.
const NOW = new Date("2026-11-30T06:00:00Z"); // 30 Nov 2026, 11:30 IST
const INDIA = { now: NOW, viewerZone: "Asia/Kolkata" };

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the unit tests' own time zone", () => {
  // vite.config.ts sets it. Without it a laptop in India and CI, which is on
  // UTC, would test two different sets of words.
  it("is UTC on every machine", () => {
    expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe("UTC");
    expect(new Date("2026-07-01T00:00:00Z").getTimezoneOffset()).toBe(0);
  });
});

describe("formatDate", () => {
  it("shows IST in the canvas's short form", () => {
    expect(formatDate("2026-12-18T09:30:00Z", INDIA)).toBe("18 Dec, 15:00");
  });

  it("accepts an offset and a Date object", () => {
    expect(formatDate("2026-12-18T15:00:00+05:30", INDIA)).toBe("18 Dec, 15:00");
    expect(formatDate(new Date("2026-12-18T09:30:00Z"), INDIA)).toBe("18 Dec, 15:00");
  });

  it("writes September as Sep, as the server does", () => {
    expect(formatDate("2026-09-05T09:30:00Z", INDIA)).toBe("5 Sep, 15:00");
    expect(formatDate("2027-09-05T09:30:00Z", INDIA)).toBe("5 Sep 2027, 15:00");
  });

  // 31 Aug, 18:30 UTC is 1 Sep, 00:00 in India.
  it("takes the month from the calendar in India, not in UTC", () => {
    expect(formatDate("2026-08-31T18:29:00Z", INDIA)).toBe("31 Aug, 23:59");
    expect(formatDate("2026-08-31T18:30:00Z", INDIA)).toBe("1 Sep, 00:00");
  });

  it("uses a 24-hour clock, with midnight as 00", () => {
    expect(formatDate("2026-12-18T18:30:00Z", INDIA)).toBe("19 Dec, 00:00");
    expect(formatDate("2026-12-18T18:25:00Z", INDIA)).toBe("18 Dec, 23:55");
  });

  it.each([null, undefined, "", "not a date", "2026-13-45T99:99:00Z"])("%s -> -", (value) => {
    expect(formatDate(value, INDIA)).toBe("-");
    expect(formatDate(value, { now: NOW, viewerZone: "UTC" })).toBe("-");
  });
});

describe("formatDate for a viewer outside India", () => {
  it.each(["America/New_York", "UTC", "Asia/Singapore"])(
    "%s: the same time, marked IST",
    (zone) => {
      expect(formatDate("2026-12-18T09:30:00Z", { now: NOW, viewerZone: zone })).toBe(
        "18 Dec, 15:00 IST",
      );
    },
  );

  it("puts IST after the time when the year shows too", () => {
    expect(formatDate("2027-01-22T09:30:00Z", { now: NOW, viewerZone: "UTC" })).toBe(
      "22 Jan 2027, 15:00 IST",
    );
  });

  it.each(["Asia/Kolkata", "Asia/Calcutta"])("%s is India: no mark", (zone) => {
    expect(formatDate("2026-12-18T09:30:00Z", { now: NOW, viewerZone: zone })).toBe(
      "18 Dec, 15:00",
    );
  });

  it.each([
    ["Asia/Calcutta", "18 Dec, 15:00"],
    ["Europe/London", "18 Dec, 15:00 IST"],
  ])("asks the browser for its zone when none is passed: %s", (zone, expected) => {
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
      this: Intl.DateTimeFormat,
    ) {
      return { ...real.call(this), timeZone: zone };
    });
    expect(formatDate("2026-12-18T09:30:00Z", { now: NOW })).toBe(expected);
  });
});

describe("formatDate's year", () => {
  // New Year 2027 in India is 31 Dec 2026, 18:30 UTC.
  const LAST_MINUTE = "2026-12-31T18:29:00Z";
  const FIRST_MINUTE = "2026-12-31T18:30:00Z";

  it("is left out in the current year and shown in any other", () => {
    expect(formatDate("2026-01-01T00:00:00Z", INDIA)).toBe("1 Jan, 05:30");
    expect(formatDate("2027-03-31T09:30:00Z", INDIA)).toBe("31 Mar 2027, 15:00");
    expect(formatDate("2025-03-31T09:30:00Z", INDIA)).toBe("31 Mar 2025, 15:00");
  });

  it("is the year in India, not in UTC, for the date shown", () => {
    expect(formatDate(LAST_MINUTE, INDIA)).toBe("31 Dec, 23:59");
    expect(formatDate(FIRST_MINUTE, INDIA)).toBe("1 Jan 2027, 00:00");
  });

  it("is the year in India, not in UTC, for today", () => {
    const before = { now: new Date(LAST_MINUTE), viewerZone: "Asia/Kolkata" };
    const after = { now: new Date(FIRST_MINUTE), viewerZone: "Asia/Kolkata" };
    expect(formatDate("2026-12-18T09:30:00Z", before)).toBe("18 Dec, 15:00");
    expect(formatDate("2026-12-18T09:30:00Z", after)).toBe("18 Dec 2026, 15:00");
    expect(formatDate("2027-01-22T09:30:00Z", before)).toBe("22 Jan 2027, 15:00");
    expect(formatDate("2027-01-22T09:30:00Z", after)).toBe("22 Jan, 15:00");
  });

  it("compares with the clock when no day is passed", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-06-01T00:00:00Z") });
    expect(formatDate("2026-12-18T09:30:00Z", { viewerZone: "Asia/Kolkata" })).toBe(
      "18 Dec 2026, 15:00",
    );
    expect(formatDue("2026-12-18T18:29:59Z", false)).toBe("18 Dec 2026, time not set");
  });
});

describe("formatDue", () => {
  it("shows the time when one was given", () => {
    expect(formatDue("2026-12-18T15:00:00+05:30", true, INDIA)).toBe("18 Dec, 15:00");
    expect(formatDue("2026-12-18T15:00:00+05:30", true, { now: NOW, viewerZone: "UTC" })).toBe(
      "18 Dec, 15:00 IST",
    );
  });

  // The server stores a date alone as 23:59:59 IST of that day.
  it("says the time is not set, and never shows the stored 23:59", () => {
    expect(formatDue("2026-12-18T23:59:59+05:30", false, INDIA)).toBe("18 Dec, time not set");
    expect(formatDue("2027-03-31T23:59:59+05:30", false, INDIA)).toBe("31 Mar 2027, time not set");
  });

  it("writes September as Sep, with a time or without", () => {
    expect(formatDue("2026-09-05T15:00:00+05:30", true, INDIA)).toBe("5 Sep, 15:00");
    expect(formatDue("2026-09-05T23:59:59+05:30", false, INDIA)).toBe("5 Sep, time not set");
  });

  it("judges the year against the day it is given, with a time or without", () => {
    const nextYear = { now: new Date("2031-01-05T06:00:00Z"), viewerZone: "Asia/Kolkata" };
    expect(formatDue("2030-12-18T23:59:59+05:30", false, nextYear)).toBe(
      "18 Dec 2030, time not set",
    );
    expect(formatDue("2031-03-31T23:59:59+05:30", false, nextYear)).toBe("31 Mar, time not set");
    expect(formatDue("2031-03-31T15:00:00+05:30", true, nextYear)).toBe("31 Mar, 15:00");
  });

  it("adds no IST where there is no time", () => {
    expect(
      formatDue("2026-12-18T23:59:59+05:30", false, { now: NOW, viewerZone: "America/New_York" }),
    ).toBe("18 Dec, time not set");
  });

  it("does not show an hour when the answer does not say one was set", () => {
    expect(formatDue("2026-12-18T23:59:59+05:30", undefined, INDIA)).toBe("18 Dec, time not set");
  });

  it("is - with no due date, whatever the flag", () => {
    expect(formatDue(null, false, INDIA)).toBe("-");
    expect(formatDue(null, true, INDIA)).toBe("-");
    expect(formatDue(undefined, undefined, INDIA)).toBe("-");
  });
});

describe("formatDueInFull", () => {
  it("gives the weekday, the day, the year and the time in IST", () => {
    expect(formatDueInFull("2026-12-31T15:00:00+05:30", true)).toBe(
      "Thursday, 31 Dec 2026, 15:00 IST",
    );
    expect(formatDueInFull("2026-12-31T09:30:00Z", true)).toBe("Thursday, 31 Dec 2026, 15:00 IST");
  });

  it("says the time is not set, and never shows the stored 23:59", () => {
    expect(formatDueInFull("2026-12-31T23:59:59+05:30", false)).toBe(
      "Thursday, 31 Dec 2026, time not set",
    );
    expect(formatDueInFull("2026-12-31T23:59:59+05:30", undefined)).toBe(
      "Thursday, 31 Dec 2026, time not set",
    );
  });

  // 31 Dec, 18:30 UTC is 1 Jan, 00:00 in India: the weekday, the day, the
  // month and the year all change together there, and nowhere else.
  it("takes the weekday and the day from the calendar in India, across midnight", () => {
    expect(formatDueInFull("2026-12-31T18:29:00Z", true)).toBe("Thursday, 31 Dec 2026, 23:59 IST");
    expect(formatDueInFull("2026-12-31T18:30:00Z", true)).toBe("Friday, 1 Jan 2027, 00:00 IST");
    // Midnight in UTC is half past five in the morning in India, the same day.
    expect(formatDueInFull("2026-12-31T00:00:00Z", true)).toBe("Thursday, 31 Dec 2026, 05:30 IST");
    expect(formatDueInFull("2026-12-30T23:59:00Z", true)).toBe("Thursday, 31 Dec 2026, 05:29 IST");
  });

  it("names every weekday", () => {
    // 30 Nov 2026 is a Monday.
    const shown = Array.from({ length: 7 }, (_, i) =>
      formatDueInFull(`2026-12-${String(i + 1).padStart(2, "0")}T12:00:00+05:30`, true),
    );
    expect(shown.map((words) => words.split(",")[0])).toEqual([
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
      "Monday",
    ]);
  });

  it("writes September as Sep, and always the year, this year or not", () => {
    expect(formatDueInFull("2026-09-05T15:00:00+05:30", true)).toBe(
      "Saturday, 5 Sep 2026, 15:00 IST",
    );
    expect(formatDueInFull("2031-09-05", false)).toBe("Friday, 5 Sep 2031, time not set");
  });

  it.each([null, undefined, "", "not a date"])("%s -> -", (value) => {
    expect(formatDueInFull(value, true)).toBe("-");
    expect(formatDueInFull(value, false)).toBe("-");
  });
});

describe("formatDayOf", () => {
  it("is the day in India, with no time and no zone", () => {
    expect(formatDayOf("2026-11-30T06:00:00Z", INDIA)).toBe("30 Nov");
    expect(formatDayOf("2026-11-30T06:00:00Z", { now: NOW, viewerZone: "Europe/London" })).toBe(
      "30 Nov",
    );
    // 20:00 UTC on the 30th is already 1 Dec in India.
    expect(formatDayOf("2026-11-30T20:00:00Z", INDIA)).toBe("1 Dec");
  });

  it("adds the year when it is not this year in India, and is - with nothing", () => {
    expect(formatDayOf("2025-12-09T06:00:00Z", INDIA)).toBe("9 Dec 2025");
    expect(formatDayOf(null, INDIA)).toBe("-");
  });
});

describe("formatClock", () => {
  it("is the time in India alone, on a 24-hour clock", () => {
    expect(formatClock("2026-11-30T09:03:00Z", INDIA)).toBe("14:33");
    expect(formatClock("2026-11-30T14:33:00+05:30", INDIA)).toBe("14:33");
    expect(formatClock(new Date("2026-11-30T09:03:00Z"), INDIA)).toBe("14:33");
    // 18:30 UTC is midnight in India.
    expect(formatClock("2026-11-30T18:30:00Z", INDIA)).toBe("00:00");
    expect(formatClock("2026-11-30T03:35:00Z", INDIA)).toBe("09:05");
  });

  it.each(["America/New_York", "UTC", "Asia/Singapore"])(
    "%s: the same time, marked IST",
    (zone) => {
      expect(formatClock("2026-11-30T09:03:00Z", { now: NOW, viewerZone: zone })).toBe("14:33 IST");
    },
  );

  it.each(["Asia/Kolkata", "Asia/Calcutta"])("%s is India: no mark", (zone) => {
    expect(formatClock("2026-11-30T09:03:00Z", { now: NOW, viewerZone: zone })).toBe("14:33");
  });

  it.each([null, undefined, "", "not a date"])("%s -> -", (value) => {
    expect(formatClock(value, INDIA)).toBe("-");
    expect(formatClock(value, { now: NOW, viewerZone: "UTC" })).toBe("-");
  });
});

describe("formatWhen", () => {
  // 24 Dec 2026, 14:00 IST.
  const TODAY = { now: new Date("2026-12-24T08:30:00Z"), viewerZone: "Asia/Kolkata" };
  const ABROAD = { now: TODAY.now, viewerZone: "Europe/London" };

  it("is the time on the same day in India", () => {
    expect(formatWhen("2026-12-24T04:42:00Z", "since", TODAY)).toBe("10:12 today");
    expect(formatWhen("2026-12-24T04:42:00Z", "at", TODAY)).toBe("at 10:12 today");
    expect(formatWhen(new Date("2026-12-24T04:42:00Z"), "at", TODAY)).toBe("at 10:12 today");
    // Later the same day is today too.
    expect(formatWhen("2026-12-24T15:00:00Z", "since", TODAY)).toBe("20:30 today");
  });

  it("is the day alone on any other day", () => {
    expect(formatWhen("2026-12-19T04:42:00Z", "since", TODAY)).toBe("19 Dec");
    expect(formatWhen("2026-12-19T04:42:00Z", "at", TODAY)).toBe("on 19 Dec");
    expect(formatWhen("2026-12-23T04:42:00Z", "at", TODAY)).toBe("on 23 Dec");
    expect(formatWhen("2026-12-25T04:42:00Z", "since", TODAY)).toBe("25 Dec");
  });

  it("has the year when the day is not in this year", () => {
    expect(formatWhen("2025-12-19T04:42:00Z", "since", TODAY)).toBe("19 Dec 2025");
    expect(formatWhen("2025-12-19T04:42:00Z", "at", TODAY)).toBe("on 19 Dec 2025");
    expect(formatWhen("2027-01-08T09:30:00Z", "at", TODAY)).toBe("on 8 Jan 2027");
  });

  // Midnight in India is 18:30 UTC.
  it("takes today from the calendar in India, not in UTC", () => {
    const justAfter = { now: new Date("2026-12-24T19:00:00Z"), viewerZone: "Asia/Kolkata" };
    // 23:59 on the 24th in India: the same UTC date as now, and yesterday.
    expect(formatWhen("2026-12-24T18:29:00Z", "since", justAfter)).toBe("24 Dec");
    expect(formatWhen("2026-12-24T18:30:00Z", "since", justAfter)).toBe("00:00 today");

    const lateEvening = { now: new Date("2026-12-24T17:00:00Z"), viewerZone: "Asia/Kolkata" };
    // 00:30 on the 24th in India: the 23rd in UTC, and today.
    expect(formatWhen("2026-12-23T19:00:00Z", "at", lateEvening)).toBe("at 00:30 today");
    expect(formatWhen("2026-12-23T18:29:00Z", "at", lateEvening)).toBe("on 23 Dec");
  });

  // The Documents page: after a person's name in a file's row, and the day alone.
  it("has a form for a file's row, and one for the day alone", () => {
    expect(formatWhen("2026-12-24T05:10:00Z", "row", TODAY)).toBe("today at 10:40");
    expect(formatWhen("2026-12-24T05:10:00Z", "row", ABROAD)).toBe("today at 10:40 IST");
    expect(formatWhen("2026-12-19T05:10:00Z", "row", TODAY)).toBe("19 Dec");
    expect(formatWhen("2025-12-19T05:10:00Z", "row", TODAY)).toBe("19 Dec 2025");
    expect(formatWhen("2026-12-24T05:10:00Z", "day", TODAY)).toBe("today");
    expect(formatWhen("2026-12-19T05:10:00Z", "day", TODAY)).toBe("on 19 Dec");
    expect(formatWhen(null, "row", TODAY)).toBe("-");
    expect(formatWhen(null, "day", TODAY)).toBe("-");
  });

  it("changes both at midnight in India", () => {
    const lastMinute = { now: new Date("2026-12-24T18:29:30Z"), viewerZone: "Asia/Kolkata" };
    const firstMinute = { now: new Date("2026-12-24T18:30:30Z"), viewerZone: "Asia/Kolkata" };
    expect(formatWhen("2026-12-24T18:29:00Z", "row", lastMinute)).toBe("today at 23:59");
    expect(formatWhen("2026-12-24T18:29:00Z", "row", firstMinute)).toBe("24 Dec");
    expect(formatWhen("2026-12-24T18:30:00Z", "row", firstMinute)).toBe("today at 00:00");
    expect(formatWhen("2026-12-24T18:29:00Z", "day", lastMinute)).toBe("today");
    expect(formatWhen("2026-12-24T18:29:00Z", "day", firstMinute)).toBe("on 24 Dec");
  });

  it("takes this year from the calendar in India too", () => {
    // 1 Jan 2027, 00:00 in India.
    const newYear = { now: new Date("2026-12-31T18:30:00Z"), viewerZone: "Asia/Kolkata" };
    expect(formatWhen("2026-12-31T06:00:00Z", "since", newYear)).toBe("31 Dec 2026");
    expect(formatWhen("2026-12-31T06:00:00Z", "at", newYear)).toBe("on 31 Dec 2026");
  });

  it("marks the time IST for a viewer outside India, and leaves a day as it is", () => {
    expect(formatWhen("2026-12-24T04:42:00Z", "since", ABROAD)).toBe("10:12 IST today");
    expect(formatWhen("2026-12-24T04:42:00Z", "at", ABROAD)).toBe("at 10:12 IST today");
    expect(formatWhen("2026-12-19T04:42:00Z", "since", ABROAD)).toBe("19 Dec");
    expect(formatWhen("2026-12-19T04:42:00Z", "at", ABROAD)).toBe("on 19 Dec");
    expect(formatWhen("2025-12-19T04:42:00Z", "at", ABROAD)).toBe("on 19 Dec 2025");
  });

  it.each([null, undefined, "", "not a date"])("%s -> -", (value) => {
    expect(formatWhen(value, "since", TODAY)).toBe("-");
    expect(formatWhen(value, "at", TODAY)).toBe("-");
    expect(formatWhen(value, "at", ABROAD)).toBe("-");
  });
});

describe("days left", () => {
  const DUE = "2026-12-18T15:00:00+05:30";
  const at = (ist: string) => new Date(`${ist}+05:30`);

  it.each([
    ["2026-11-30T11:30:00", 18, "18 days"],
    ["2026-12-16T09:00:00", 2, "2 days"],
    ["2026-12-17T09:00:00", 1, "1 day"],
    ["2026-12-18T09:00:00", 0, "due today"],
    ["2026-12-19T09:00:00", -1, "deadline passed"],
    ["2027-01-18T09:00:00", -31, "deadline passed"],
  ])("at %s IST: %d, %s", (now, days, words) => {
    expect(daysLeft(DUE, at(now))).toBe(days);
    expect(formatDaysLeft(DUE, true, at(now))).toBe(words);
  });

  // Midnight in India is 18:30 UTC: the UTC date is the same on both sides.
  it("changes at midnight in India, not in UTC and not every 24 hours", () => {
    expect(daysLeft(DUE, new Date("2026-12-16T18:29:59Z"))).toBe(2);
    expect(daysLeft(DUE, new Date("2026-12-16T18:30:00Z"))).toBe(1);
    expect(daysLeft(DUE, new Date("2026-12-17T00:00:00Z"))).toBe(1);
    // Due just after midnight on the 18th in India, still the 17th in UTC.
    expect(daysLeft("2026-12-18T00:30:00+05:30", at("2026-12-17T23:59:00"))).toBe(1);
  });

  it("on the last day: due today until the time comes, then deadline passed", () => {
    expect(formatDaysLeft(DUE, true, at("2026-12-18T00:00:00"))).toBe("due today");
    expect(formatDaysLeft(DUE, true, at("2026-12-18T14:59:59"))).toBe("due today");
    expect(formatDaysLeft(DUE, true, at("2026-12-18T15:00:00"))).toBe("deadline passed");
    expect(formatDaysLeft(DUE, true, at("2026-12-18T23:59:59"))).toBe("deadline passed");
  });

  it("with no time set, the whole day is due today", () => {
    const dateOnly = "2026-12-18T23:59:59+05:30";
    expect(formatDaysLeft(dateOnly, false, at("2026-12-18T00:00:00"))).toBe("due today");
    expect(formatDaysLeft(dateOnly, false, at("2026-12-18T23:59:59"))).toBe("due today");
    expect(formatDaysLeft(dateOnly, undefined, at("2026-12-18T23:59:59"))).toBe("due today");
    expect(formatDaysLeft(dateOnly, false, at("2026-12-19T00:00:00"))).toBe("deadline passed");
  });

  it("never says overdue: nobody can tell whether the bid went in elsewhere", () => {
    for (const now of ["2026-12-18T15:00:00", "2026-12-19T09:00:00", "2027-06-01T09:00:00"]) {
      expect(formatDaysLeft(DUE, true, at(now))).not.toMatch(/overdue/i);
    }
  });

  it("is null with no due date, so a screen shows nothing", () => {
    for (const none of [null, undefined, "", "not a date"]) {
      expect(daysLeft(none, NOW)).toBeNull();
      expect(formatDaysLeft(none, true, NOW)).toBeNull();
    }
  });

  it("counts from the clock when no day is passed", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: at("2026-12-15T09:00:00") });
    expect(daysLeft(DUE)).toBe(3);
    expect(formatDaysLeft(DUE, true)).toBe("3 days");
  });
});

describe("formatLetterDate", () => {
  it("is the day in India, with its year", () => {
    expect(formatLetterDate(NOW)).toBe("30 Nov 2026");
    // 31 Dec, 18:30 UTC is 1 Jan, 00:00 in India.
    expect(formatLetterDate(new Date("2026-12-31T18:29:59Z"))).toBe("31 Dec 2026");
    expect(formatLetterDate(new Date("2026-12-31T18:30:00Z"))).toBe("1 Jan 2027");
  });
});

// Batch 6. Fake dates.
describe("formatDay", () => {
  it("formats a date-only value with no clock time", () => {
    expect(formatDay("2025-03-31")).toBe("31 Mar 2025");
    expect(formatDay("2026-01-01")).toBe("1 Jan 2026");
  });

  // The bug it exists to avoid: formatDate reads "2025-03-31" as midnight
  // UTC, so it prints a clock time the value never had.
  it("shows the stored day alone where formatDate would add a time", () => {
    expect(formatDate("2025-03-31", INDIA)).toBe("31 Mar 2025, 05:30");
    expect(formatDay("2025-03-31")).toBe("31 Mar 2025");
  });

  it("writes September as Sep, as the server does", () => {
    expect(formatDay("2026-09-05")).toBe("5 Sep 2026");
  });

  it("has the server's three letters for every month", () => {
    const shown = Array.from({ length: 12 }, (_, i) =>
      formatDay(`2026-${String(i + 1).padStart(2, "0")}-15`),
    );
    const names = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
    expect(shown).toEqual(names.map((name) => `15 ${name} 2026`));
  });

  it.each([
    null,
    undefined,
    "",
    "not a date",
    "2025-02-30",
    "2025-13-01",
    "2025-3-31",
    "2025-03-31T00:00:00Z",
  ])("%s -> -", (value) => {
    expect(formatDay(value)).toBe("-");
    // A sentence stands on this one, so there is none.
    expect(formatDayInFull(value)).toBeNull();
  });
});

describe("formatDayInFull", () => {
  it("has the month's whole name, and always the year", () => {
    const shown = Array.from({ length: 12 }, (_, i) =>
      formatDayInFull(`2026-${String(i + 1).padStart(2, "0")}-30`.replace("02-30", "02-28")),
    );
    expect(shown).toEqual([
      "30 January 2026",
      "28 February 2026",
      "30 March 2026",
      "30 April 2026",
      "30 May 2026",
      "30 June 2026",
      "30 July 2026",
      "30 August 2026",
      "30 September 2026",
      "30 October 2026",
      "30 November 2026",
      "30 December 2026",
    ]);
  });
});
