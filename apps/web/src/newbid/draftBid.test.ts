import { describe, expect, it } from "vitest";
import { EMPTY_FORM, readDue, readForm } from "../bidform/bidForm";
import type { BidForm } from "../bidform/bidForm";
import { formatDue, formatDueInFull } from "../format/date";
import { draftBid } from "./draftBid";

// Made-up bids. The date and time are the texts a browser's date and time
// fields give.

const form = (typed: Partial<BidForm> = {}): BidForm => ({ ...EMPTY_FORM, ...typed });
const NOW = new Date("2026-11-30T08:30:00Z"); // 30 Nov 2026, 14:00 IST

describe("the due date and time", () => {
  it("is nothing with neither", () => {
    expect(readDue("", "")).toEqual({ kind: "none" });
  });

  it("sends a date alone as the date, due at the last second of its day in India", () => {
    expect(readDue("2026-12-31", "")).toEqual({
      kind: "read",
      sent: "2026-12-31",
      at: "2026-12-31T23:59:59+05:30",
      timeSet: false,
    });
  });

  it("sends a time as IST, with its offset written out", () => {
    expect(readDue("2026-12-31", "15:00")).toEqual({
      kind: "read",
      sent: "2026-12-31T15:00:00+05:30",
      at: "2026-12-31T15:00:00+05:30",
      timeSet: true,
    });
  });

  // 00:15 IST on 1 Jan is 18:45 UTC on 31 Dec: the day typed is the day in
  // India, and no reading through the browser's zone may move it.
  it("keeps the day typed across midnight in India", () => {
    const early = readDue("2027-01-01", "00:15");
    expect(early).toMatchObject({ kind: "read", sent: "2027-01-01T00:15:00+05:30" });
    if (early.kind !== "read") return;
    expect(new Date(early.at).toISOString()).toBe("2026-12-31T18:45:00.000Z");
    expect(formatDueInFull(early.at, early.timeSet)).toBe("Friday, 1 Jan 2027, 00:15 IST");

    const late = readDue("2026-12-31", "23:45");
    if (late.kind !== "read") throw new Error("not read");
    expect(formatDueInFull(late.at, late.timeSet)).toBe("Thursday, 31 Dec 2026, 23:45 IST");
  });

  it("shows a date alone on the day typed, whatever the hour kept for it", () => {
    const due = readDue("2026-12-31", "");
    if (due.kind !== "read") throw new Error("not read");
    expect(formatDueInFull(due.at, due.timeSet)).toBe("Thursday, 31 Dec 2026, time not set");
    expect(formatDue(due.at, due.timeSet, { now: NOW })).toBe("31 Dec, time not set");
  });

  it("drops seconds a browser adds to the time", () => {
    expect(readDue("2026-12-31", "15:00:30")).toMatchObject({ sent: "2026-12-31T15:00:00+05:30" });
  });

  it("says a time has no date to go on", () => {
    expect(readDue("", "15:00")).toEqual({ kind: "time-alone" });
  });

  it.each([
    ["a year still being typed", "0002-12-31", ""],
    ["a year of three digits", "0202-12-31", "15:00"],
    ["a year of five digits", "20260-12-31", ""],
    ["a day the month does not have", "2026-02-30", ""],
    ["a month that is not one", "2026-13-01", ""],
    ["words", "next week", ""],
    ["a time that is not one", "2026-12-31", "3pm"],
  ])("does not read %s", (_what, date, time) => {
    expect(readDue(date, time)).toEqual({ kind: "unfinished" });
  });

  it("reads a year of four digits, long past or far off", () => {
    expect(readDue("1999-12-31", "")).toMatchObject({ kind: "read" });
    expect(readDue("9999-12-31", "")).toMatchObject({ kind: "read" });
    expect(readDue("2028-02-29", "")).toMatchObject({ kind: "read" });
  });
});

describe("the body sent", () => {
  it("has the name alone when nothing else is typed", () => {
    expect(readForm(form({ name: "Port operations platform" })).body).toEqual({
      name: "Port operations platform",
      client_name: null,
      tender_number: null,
      estimated_value: null,
      submission_due_at: null,
    });
  });

  it("has every fact, trimmed, the value as the api's text and the due in IST", () => {
    const read = readForm(
      form({
        name: "  Port operations platform ",
        client: " Kaveri Port Trust  ",
        tenderNumber: "  KPT/2026/114 ",
        date: "2026-12-31",
        time: "15:00",
        value: " 38.4 crore ",
      }),
    );
    expect(read.body).toEqual({
      name: "Port operations platform",
      client_name: "Kaveri Port Trust",
      tender_number: "KPT/2026/114",
      estimated_value: "384000000.00",
      submission_due_at: "2026-12-31T15:00:00+05:30",
    });
  });

  it("is the same text for the same fields, so a second try carries the same key", () => {
    const typed = form({ name: "Port operations platform", value: "50 lakh", date: "2026-12-31" });
    expect(JSON.stringify(readForm(typed).body)).toBe(JSON.stringify(readForm({ ...typed }).body));
  });

  it.each<[string, Partial<BidForm>]>([
    ["no name", { name: "" }],
    ["a name of spaces", { name: "   " }],
    ["a name that is too long", { name: "B".repeat(301) }],
    ["a client that is too long", { name: "A bid", client: "K".repeat(301) }],
    ["a value that is refused", { name: "A bid", value: "38,4 crore" }],
    ["a value finer than a paisa", { name: "A bid", value: "0.005" }],
    ["a time with no date", { name: "A bid", time: "15:00" }],
    ["a date not finished", { name: "A bid", date: "0002-12-31" }],
  ])("is not made with %s", (_what, typed) => {
    expect(readForm(form(typed)).body).toBeNull();
  });

  it("is made with a date already passed: that does not stop the form", () => {
    expect(readForm(form({ name: "A bid", date: "2020-01-01" })).body).toMatchObject({
      submission_due_at: "2020-01-01",
    });
  });
});

describe("the bid the preview draws", () => {
  it("is an open bid with no run, as the list serves one just created", () => {
    const bid = draftBid(readForm(form({ name: "A bid" })), 0, "org-1", NOW);
    expect(bid).toMatchObject({
      id: "",
      organization_id: "org-1",
      name: "A bid",
      client_name: null,
      estimated_value: null,
      submission_due_at: null,
      due_time_set: false,
      status: "created",
      documents: { total: 0, parsed: 0, failed: 0 },
      run: null,
      open_gate: null,
      outcome: null,
    });
  });

  it("carries what the body carries: the client, the value and the due", () => {
    const read = readForm(
      form({
        name: "A bid",
        client: "Kaveri Port Trust",
        value: "38.4 crore",
        date: "2026-12-31",
        time: "15:00",
      }),
    );
    const bid = draftBid(read, 0, "org-1", NOW);
    expect(bid.client_name).toBe(read.body?.client_name);
    expect(bid.estimated_value).toBe(read.body?.estimated_value);
    expect(bid.submission_due_at).toBe(read.body?.submission_due_at);
    expect(bid.submission_due_date).toBe("2026-12-31");
    expect(bid.due_time_set).toBe(true);
  });

  it("holds a date alone as the api will: the end of its day, the time not set", () => {
    const bid = draftBid(readForm(form({ name: "A bid", date: "2026-12-31" })), 0, "org-1", NOW);
    expect(bid.submission_due_at).toBe("2026-12-31T23:59:59+05:30");
    expect(bid.due_time_set).toBe(false);
  });

  it("counts the files held to be sent as its documents, none read yet", () => {
    const bid = draftBid(readForm(form({ name: "A bid" })), 3, "org-1", NOW);
    expect(bid.documents).toEqual({ total: 3, parsed: 0, failed: 0 });
  });

  it("leaves out a value or a date that would not be sent", () => {
    const read = readForm(form({ name: "A bid", value: "38,4 crore", time: "15:00" }));
    const bid = draftBid(read, 0, "org-1", NOW);
    expect(bid.estimated_value).toBeNull();
    expect(bid.submission_due_at).toBeNull();
  });
});
