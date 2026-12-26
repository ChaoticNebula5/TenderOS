import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import { readDue } from "../bidform/bidForm";
import { STILL_SAVED, dueReadBack, readBackSaid, valueReadBack } from "../bidform/fieldWords";
import { readBidValue } from "./bidValue";
import { holdFiles } from "./heldFiles";
import { cannotCreate, createButton, createFailed, heldSaid } from "./newBidWords";

// Made-up bids, files and answers. Every case passes `now`, so no result
// depends on the day the tests run.

const NOW = new Date("2026-11-30T08:30:00Z"); // Monday 30 Nov 2026, 14:00 IST

const due = (date: string, time = "") => dueReadBack(readDue(date, time), NOW);

describe("the date read back", () => {
  it("gives the days left as the figure and the date in full beside it", () => {
    expect(due("2026-12-31", "15:00")).toEqual({
      figure: "31 days from now",
      full: "Thursday, 31 Dec 2026, 15:00 IST",
    });
  });

  it("says the time is not set for a date alone", () => {
    expect(due("2026-12-18")).toEqual({
      figure: "18 days from now",
      full: "Friday, 18 Dec 2026, time not set",
    });
  });

  it("says one day in the singular, and today as today", () => {
    expect(due("2026-12-01")?.figure).toBe("1 day from now");
    expect(due("2026-11-30")?.figure).toBe("Due today");
    expect(due("2026-11-30", "18:00")?.figure).toBe("Due today");
  });

  it("says a date already passed plainly, marks it, and says the bid can still be created", () => {
    expect(due("2026-11-29")).toEqual({
      figure: "Already passed",
      full: "Sunday, 29 Nov 2026, time not set. The bid can still be created.",
      passed: true,
    });
    // Today, with a time that has come.
    expect(due("2026-11-30", "13:59")?.figure).toBe("Already passed");
    expect(due("2026-11-30", "14:00")?.figure).toBe("Already passed");
    expect(due("2026-11-30", "14:01")?.figure).toBe("Due today");
  });

  it("says on Edit details that the bid can still be saved", () => {
    expect(dueReadBack(readDue("2026-11-29", ""), NOW, STILL_SAVED)?.full).toBe(
      "Sunday, 29 Nov 2026, time not set. It can still be saved.",
    );
  });

  // Only a date already passed is marked: it is the one figure drawn in alarm.
  it("does not mark a date due today, tomorrow or any day after", () => {
    for (const [date, time] of [
      ["2026-11-30", ""],
      ["2026-11-30", "14:01"],
      ["2026-12-01", ""],
      ["2026-12-03", "09:00"],
      ["2026-12-31", "15:00"],
    ]) {
      expect(due(date, time), `${date} ${time}`).not.toHaveProperty("passed");
    }
    expect(due("2026-11-30", "13:59")).toHaveProperty("passed", true);
  });

  // 18:30 UTC is midnight in India. One minute before it, India is still on
  // 30 Dec; at it, India is on 31 Dec. UTC, and a browser west of India, are
  // on 30 Dec at both moments.
  it("counts the days from today in India, across midnight there", () => {
    const before = new Date("2026-12-30T18:29:00Z");
    const after = new Date("2026-12-30T18:30:00Z");
    expect(dueReadBack(readDue("2026-12-31", ""), before)?.figure).toBe("1 day from now");
    expect(dueReadBack(readDue("2026-12-31", ""), after)?.figure).toBe("Due today");
    expect(dueReadBack(readDue("2027-01-02", "00:15"), before)?.figure).toBe("3 days from now");
    expect(dueReadBack(readDue("2027-01-02", "00:15"), after)?.figure).toBe("2 days from now");
  });

  // Early morning in India is still the day before in UTC.
  it("counts the days from today in India when UTC is a day behind", () => {
    const earlyInIndia = new Date("2026-12-30T19:30:00Z"); // 31 Dec, 01:00 IST
    expect(dueReadBack(readDue("2026-12-31", "15:00"), earlyInIndia)?.figure).toBe("Due today");
    expect(dueReadBack(readDue("2026-12-30", ""), earlyInIndia)?.figure).toBe("Already passed");
  });

  it("is nothing with no date, a time alone, or a date still being typed", () => {
    expect(due("")).toBeNull();
    expect(due("", "15:00")).toBeNull();
    expect(due("0002-12-31")).toBeNull();
  });
});

describe("the value read back", () => {
  const value = (typed: string) => valueReadBack(readBidValue(typed));

  it("gives the amount in figures, grouped the Indian way, and in words", () => {
    expect(value("38.4 crore")).toEqual({
      figure: "₹38,40,00,000",
      full: "thirty-eight crore forty lakh rupees",
    });
    expect(value("50 lakh")).toEqual({ figure: "₹50,00,000", full: "fifty lakh rupees" });
    expect(value("3,84,00,000")).toEqual({
      figure: "₹3,84,00,000",
      full: "three crore eighty-four lakh rupees",
    });
  });

  it("keeps the paise in both", () => {
    expect(value("1234.5")).toEqual({
      figure: "₹1,234.50",
      full: "one thousand two hundred thirty-four rupees and fifty paise",
    });
    expect(value("0.01")).toEqual({ figure: "₹0.01", full: "one paisa" });
  });

  it("reads the api's largest value to the paisa", () => {
    const read = value("99999999999999.99");
    expect(read?.figure).toBe("₹9,99,99,99,99,99,999.99");
    expect(read?.full).toMatch(/ rupees and ninety-nine paise$/);
  });

  it("is nothing with no value, or one that is refused", () => {
    expect(value("")).toBeNull();
    expect(value("38,4 crore")).toBeNull();
  });
});

describe("what a screen reader is told once a field is left", () => {
  it("is the field, the figure and the rest, as one sentence", () => {
    expect(
      readBackSaid("Estimated value", { figure: "₹50,00,000", full: "fifty lakh rupees" }),
    ).toBe("Estimated value read as ₹50,00,000, fifty lakh rupees.");
    expect(
      readBackSaid("Due date", {
        figure: "Already passed",
        full: "Sunday, 29 Nov 2026, time not set. The bid can still be created.",
      }),
    ).toBe(
      "Due date read as Already passed, Sunday, 29 Nov 2026, time not set. The bid can still be created.",
    );
  });
});

describe("the button", () => {
  it.each([
    [0, "Create bid"],
    [1, "Create bid and send 1 document"],
    [3, "Create bid and send 3 documents"],
    [12, "Create bid and send 12 documents"],
  ])("with %i files to send: %s", (files, label) => {
    expect(createButton(files)).toBe(label);
  });
});

describe("what is said as files are added", () => {
  const pdf = (name: string) => new File(["%PDF-1.7"], name);

  it("says one file by its name, and several by their count", () => {
    expect(heldSaid(holdFiles([], [pdf("rfp.pdf")]))).toBe(
      "rfp.pdf will be sent once the bid is created.",
    );
    expect(heldSaid(holdFiles([], [pdf("rfp.pdf"), pdf("scope.pdf"), pdf("boq.pdf")]))).toBe(
      "3 files will be sent once the bid is created.",
    );
  });

  it("says a refused file with its reason first, then what will go", () => {
    const added = holdFiles([], [pdf("rfp.pdf"), new File(["x"], "photo.png")]);
    expect(heldSaid(added)).toBe(
      "photo.png: TenderOS takes PDF, Word (.docx) and Excel (.xlsx) files. This one will not be sent. rfp.pdf will be sent once the bid is created.",
    );
  });

  it("says only the reason when nothing will go", () => {
    expect(heldSaid(holdFiles([], [new File([], "empty.pdf")]))).toBe(
      "empty.pdf: This file is empty. It will not be sent.",
    );
  });
});

describe("creating failed", () => {
  const envelope = (code: string, message = "The api's own words.") => ({
    error: { code, message },
  });

  it("with no answer: not known whether it was created, and a second try is safe", () => {
    expect(createFailed(new TypeError("Failed to fetch"), 0)).toBe(
      "TenderOS did not answer, so it is not known whether the bid was created. What you typed is still here. Try again: the same details will not make a second bid.",
    );
  });

  it("says the files are still here when there are any", () => {
    expect(createFailed(new TypeError("Failed to fetch"), 2)).toContain(
      "What you typed and the files you added are still here.",
    );
  });

  it("while the first try is still running: wait, by the api's own count", () => {
    const busy = new ApiError(409, envelope("IDEMPOTENCY_IN_PROGRESS"), 2);
    expect(createFailed(busy, 0)).toBe(
      "TenderOS is still working on your first try. What you typed is still here. Wait 2 seconds, then try again: it will not make a second bid.",
    );
    const noCount = new ApiError(409, envelope("IDEMPOTENCY_IN_PROGRESS"));
    expect(createFailed(noCount, 0)).toContain("Wait a few seconds, then try again");
    const one = new ApiError(409, envelope("IDEMPOTENCY_IN_PROGRESS"), 1);
    expect(createFailed(one, 0)).toContain("Wait 1 second, then try again");
  });

  it("refused for the role: none was created, and who to ask", () => {
    expect(createFailed(new ApiError(403, envelope("ROLE_NOT_PERMITTED")), 0)).toBe(
      "TenderOS refused this: your role here can no longer create a bid, so none was created. What you typed is still here. Ask an admin of your organisation.",
    );
  });

  it("too many requests: not created, and when to try again", () => {
    expect(createFailed(new ApiError(429, envelope("RATE_LIMITED"), 30), 0)).toBe(
      "TenderOS is busy, so the bid was not created. What you typed is still here. Try again in 30 seconds.",
    );
    expect(createFailed(new ApiError(429, envelope("RATE_LIMITED")), 0)).toContain(
      "Try again in a minute.",
    );
  });

  it("details the api does not take: its own reason, with one full stop", () => {
    const refused = new ApiError(422, { detail: [{ msg: "String should match pattern" }] });
    expect(createFailed(refused, 0)).toBe(
      "TenderOS did not take these details, so the bid was not created. It said: String should match pattern. What you typed is still here.",
    );
    const withStop = new ApiError(422, { detail: "The due date is not a date." });
    expect(createFailed(withStop, 0)).toContain("It said: The due date is not a date. What you");
  });

  it("a problem at TenderOS: the status, and a second try is safe", () => {
    expect(createFailed(new ApiError(500, envelope("INTERNAL_ERROR")), 1)).toBe(
      "TenderOS had a problem creating the bid (500). What you typed and the files you added are still here. Try again: the same details will not make a second bid.",
    );
    expect(createFailed(new ApiError(502, "<html>"), 0)).toContain("(502)");
  });

  it("anything else: the status", () => {
    expect(createFailed(new ApiError(409, envelope("IDEMPOTENCY_CONFLICT")), 0)).toBe(
      "TenderOS could not create the bid (409). What you typed is still here. Try again: the same details will not make a second bid.",
    );
  });
});

describe("a role that cannot create a bid", () => {
  it("is told who can, and what to ask of them", () => {
    expect(cannotCreate("Kaveri Infra", "Only a bid manager or an admin can start a bid.")).toBe(
      "Your role in Kaveri Infra cannot start a bid. Only a bid manager or an admin can start a bid. Ask one of them to start it. Once it is created, it is on Home for you too.",
    );
  });

  it("is told to ask an admin while the role table is not to hand", () => {
    expect(cannotCreate("Kaveri Infra", null)).toBe(
      "Your role in Kaveri Infra cannot start a bid. Ask an admin of the organisation to start it. Once it is created, it is on Home for you too.",
    );
    expect(cannotCreate(null, null)).toMatch(
      /^Your role in this organisation cannot start a bid\./,
    );
  });
});
