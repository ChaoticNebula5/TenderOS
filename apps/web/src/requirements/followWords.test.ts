import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import type { Rich } from "../bid/wordParts";
import { checkRefused } from "../requirementList/checkWords";
import {
  changeRefused,
  changedMeanwhile,
  checkEnded,
  didWords,
  saysTheSame,
  whatFollows,
} from "./followWords";
import {
  ASHA,
  VIKRAM,
  looked,
  marked,
  needing,
  operation,
  requirement,
  review,
  setAside,
} from "./testRequirements";

const plain = (words: Rich) =>
  words.map((part) => (typeof part === "string" ? part : part.b)).join("");

// The pairs of the api's own test (tests/unit/test_requirement_text_change.py).
// A pair added there belongs here too.
const BASE = 'The bidder shall have a turnover ≥ 50% of the bid value, "audited".';

describe("whether the words changed, by the api's rule", () => {
  it.each([
    ["≥ to ≤", BASE, 'The bidder shall have a turnover ≤ 50% of the bid value, "audited".'],
    ["≥ to <", BASE, 'The bidder shall have a turnover < 50% of the bid value, "audited".'],
    ["a % removed", BASE, 'The bidder shall have a turnover ≥ 50 of the bid value, "audited".'],
    [
      "a currency sign added",
      BASE,
      'The bidder shall have a turnover ≥ 50% of the bid value, "audited" in USD $.',
    ],
    ["shall to may", BASE, 'The bidder may have a turnover ≥ 50% of the bid value, "audited".'],
    ["a typo", BASE, 'The bidder shall have a turnover ≥ 50% of the bid valeu, "audited".'],
    ["word order", BASE, 'The bidder shall have ≥ 50% a turnover of the bid value, "audited".'],
    ["a comma removed", BASE, 'The bidder shall have a turnover ≥ 50% of the bid value "audited".'],
    [
      "double quotes to single",
      BASE,
      "The bidder shall have a turnover ≥ 50% of the bid value, 'audited'.",
    ],
    ["< to >", "Delivery in < 30 days.", "Delivery in > 30 days."],
    ["a decimal point removed", "A margin of 2.5 points.", "A margin of 25 points."],
    ["a separator to a point", "A turnover of 2,500 lakh.", "A turnover of 2.500 lakh."],
    ["an Indian grouping moved", "A deposit of 1,00,000.", "A deposit of 10,00,000."],
    ["a point to a space", "Clause 4.2 applies.", "Clause 4 2 applies."],
    ["a colon added", "The bidder shall submit", "The bidder shall submit:"],
    ["? to .", "Is a site visit required?", "Is a site visit required."],
    ["a comma added", "Items A B and C.", "Items A, B and C."],
    ["a comma removed between words", "Items A, B and C.", "Items A B and C."],
  ])("%s counts", (_what, before, after) => {
    expect(saysTheSame(before, after)).toBe(false);
  });

  it.each([
    ["a final full stop removed", "See Clause 4.", "See Clause 4"],
    ["a final full stop added", "See Clause 4", "See Clause 4."],
    ["a curly apostrophe", "The bidder’s turnover.", "The bidder's turnover."],
    [
      "a full stop after a quote",
      BASE,
      'The bidder shall have a turnover ≥ 50% of the bid value, "audited"',
    ],
    ["curly quotes", BASE, "The bidder shall have a turnover ≥ 50% of the bid value, “audited”."],
    ["capitals", BASE, 'THE BIDDER SHALL HAVE A TURNOVER ≥ 50% OF THE BID VALUE, "AUDITED".'],
    [
      "spaces and a line break",
      BASE,
      'The  bidder shall have a turnover ≥ 50%\nof the bid   value, "audited". ',
    ],
    [
      "full-width marks",
      BASE,
      'The bidder shall have a turnover ≥ 50％ of the bid value， "audited"．',
    ],
    ["nothing", BASE, BASE],
    // Case folding: one word to the api.
    ["ß and ss", "Straße", "STRASSE"],
  ])("%s does not", (_what, before, after) => {
    expect(saysTheSame(before, after)).toBe(true);
  });
});

describe("what a save will do", () => {
  const one = requirement("A-1", { compliance_checked: true, requirement_text: "Two works." });
  const follows = (requirement_text: string, mandatory = true, of = one) =>
    whatFollows(of, { requirement_text, mandatory }).map(plain);

  it("asks for the compliance answer again only when the words change", () => {
    expect(follows("Three works.")).toEqual([
      "Its compliance answer is asked again. It was given for the old wording, so somebody confirms it once more.",
    ]);
    expect(follows("two  works")).toEqual([]);
  });

  it("no longer blocks, or can from now on, and both together", () => {
    expect(follows("Two works.", false)).toEqual([
      "Having no answer, or a Not met one, no longer blocks the sign-off.",
    ]);
    expect(follows("Two works.", true, { ...one, mandatory: false })).toEqual([
      "It can block the sign-off from now on, if its answer is open or Not met.",
    ]);
    expect(follows("Three works.", false)).toHaveLength(2);
  });

  it("says nothing of a requirement that has no answer", () => {
    expect(follows("Three works.", false, { ...one, compliance_checked: false })).toEqual([]);
  });
});

describe("what is read out after a change", () => {
  it("counts what is left", () => {
    const one = requirement("EXP-002");
    expect(didWords("confirmed", one, 1)).toBe("Confirmed. One still needs a look.");
    expect(didWords("saved", one, 0)).toBe("Saved. Nothing is left to look at.");
    expect(didWords("optional", one, 2)).toBe("EXP-002 is optional now. Two still need a look.");
    expect(didWords("aside", one, 0)).toBe("EXP-002 is set aside. Nothing is left to look at.");
    expect(didWords("restored", one, 2)).toBe("EXP-002 is back.");
    expect(didWords("restored", needing("EXP-002"), 2)).toBe("EXP-002 is back. It needs a look.");
    // Nobody knows while a run reads.
    expect(didWords("saved", one, null)).toBe("Saved.");
    expect(didWords("restored", needing("EXP-002"), null)).toBe("EXP-002 is back.");
  });
});

describe("who was here first", () => {
  const before = requirement("A-1");
  const by = (what: Parameters<typeof review>[0], who: { id: string; name: string | null }) => ({
    last_review: review(what, who),
  });
  const said = (now: typeof before, writing = false) =>
    changedMeanwhile(before, now, ASHA.id, writing);

  it("names them and what they did", () => {
    const changed = requirement("A-1", { mandatory: false, ...by("changed", VIKRAM) });
    expect(said(changed)).toBe("Vikram Menon changed this just now.");
    expect(said(changed, true)).toBe("Vikram Menon changed this while you were writing.");
    expect(said(setAside("A-1", by("set_aside", VIKRAM)), true)).toBe(
      "Vikram Menon set this one aside while you were writing.",
    );
    expect(
      changedMeanwhile(setAside("A-1"), looked("A-1", "brought_back", VIKRAM), null, false),
    ).toBe("Vikram Menon brought this one back just now.");
  });

  // A name can have "this" in it, so the code is never put in afterwards.
  it.each(["Sathish Kumar", "Nithish Rao"])("names another one by its code, by %s", (name) => {
    const who = { id: "u-x", name };
    const told = (now: typeof before, was = before) =>
      changedMeanwhile(was, now, ASHA.id, true, "ELIG-008");
    expect(told(requirement("A-1", { mandatory: false, ...by("changed", who) }))).toBe(
      `${name} changed ELIG-008 while you were writing.`,
    );
    expect(told(setAside("A-1", by("set_aside", who)))).toBe(
      `${name} set ELIG-008 aside while you were writing.`,
    );
    expect(told(looked("A-1", "brought_back", who), setAside("A-1"))).toBe(
      `${name} brought ELIG-008 back while you were writing.`,
    );
    expect(told(marked("A-1"))).toBe("What ELIG-008 came from changed while you were writing.");
    expect(told(needing("A-1"))).toBe("TenderOS has checked ELIG-008 since.");
  });

  it("says 'you' for this person, and 'Somebody' without a name", () => {
    const text = { requirement_text: "Other words." };
    expect(said(requirement("A-1", { ...text, ...by("changed", ASHA) }))).toBe(
      "You changed this in another window.",
    );
    expect(said(requirement("A-1", { ...text, ...by("changed", { id: "x", name: null }) }))).toBe(
      "Somebody changed this just now.",
    );
    expect(said(requirement("A-1", text))).toBe("Somebody changed this just now.");
  });

  it("a mark on its file is nobody's doing, though somebody looked before", () => {
    expect(said(marked("A-1", { ...by("confirmed", VIKRAM) }))).toBe(
      "What it came from changed just now.",
    );
  });

  it("another answer from TenderOS's own check is TenderOS's doing", () => {
    expect(said(needing("A-1"))).toBe("TenderOS has checked it since.");
    expect(said(needing("A-1", "not_checked", by("confirmed", VIKRAM)), true)).toBe(
      "TenderOS has checked it since.",
    );
  });
});

const refusal = (status: number, code: string, message = "") =>
  new ApiError(status, { error: { code, message, details: {} } });

describe("a change that was refused", () => {
  it.each([
    [403, "Your role cannot change requirements any more.", "roles"],
    [404, "This requirement is not on the bid any more.", "list"],
    [429, "TenderOS is busy. Try again in a minute. Nothing was saved.", null],
    [500, "TenderOS could not save it. What you wrote is still here. Try again.", null],
    [422, "TenderOS could not save it. What you wrote is still here. Try again.", null],
  ])("%i", (status, words, behind) => {
    expect(changeRefused(refusal(status, "X"))).toEqual({ words, behind });
  });

  it("422 with a sentence says it", () => {
    expect(changeRefused(refusal(422, "X", "Choose a group.")).words).toBe("Choose a group.");
  });
});

describe("a check that was not begun", () => {
  it.each([
    [409, "REQUIREMENT_SET_ASIDE", "Somebody set this one aside. Bring it back first.", "one"],
    [409, "BID_CLOSED", "This bid is closed now, so nothing can be checked.", "bid"],
    [409, "COST_CHECK_PENDING", "This bid is waiting for a cost check.", null],
    [
      409,
      "COMPLIANCE_STEP_RUNNING",
      "TenderOS is checking compliance for this bid now. Try again when that has finished.",
      "bid",
    ],
    [403, "FORBIDDEN", "Your role cannot ask for this check any more.", "roles"],
    [404, "NOT_FOUND", "This requirement is not on the bid any more.", "list"],
    [429, "RATE_LIMITED", "TenderOS is busy. Try again in a minute.", null],
    [500, "INTERNAL", "TenderOS could not start the check. Try again.", null],
  ])("%i %s", (status, code, words, behind) => {
    expect(checkRefused(refusal(status, code), "requirement_check")).toMatchObject({
      words,
      behind,
    });
  });

  it("the limit is of any 24 hours, so no day is named", () => {
    const limit = refusal(429, "MANUAL_ANALYSIS_LIMIT_REACHED");
    expect(checkRefused(limit, "requirement_check").words).toBe(
      "This bid has had all the checks it may have in 24 hours. Try again later, or read it against the page yourself.",
    );
    expect(checkRefused(limit, "compliance_check").words).toBe(
      "This bid has had all the checks it may have in 24 hours. Try again later.",
    );
  });

  it("only the cost check sends a person to the bid; no answer says so", () => {
    expect(checkRefused(refusal(409, "COST_CHECK_PENDING"), "requirement_check").toBid).toBe(true);
    expect(checkRefused(new TypeError("no"), "requirement_check").words).toBe(
      "TenderOS could not be reached. Try again.",
    );
  });
});

describe("a check that ended", () => {
  const ended = (
    more: Parameters<typeof operation>[1],
    one = requirement("A-1") as Parameters<typeof checkEnded>[1],
  ) => checkEnded(operation("r-A-1", { status: "succeeded", ...more }), one);

  it("says how the requirement stands now", () => {
    expect(ended({}).words).toBe("TenderOS checked it again, and it matches its page.");
    expect(ended({}, needing("A-1")).words).toBe(
      "TenderOS checked it again. It still needs a look.",
    );
    expect(ended({}, null).words).toMatch(/could not be read/);
  });

  it("a compliance answer is on its own page, and still has to be confirmed there", () => {
    expect(ended({ kind: "compliance_check" })).toEqual({
      words:
        "TenderOS has checked it. The answer is on the Compliance page, and somebody still confirms it there.",
      failed: false,
    });
  });

  it("one that failed says the api's sentence, which is written to be shown", () => {
    const failed = { status: "failed" as const, error_code: "REQUIREMENT_SOURCE_CHANGED" };
    expect(ended({ ...failed, error_message: "Its page changed." })).toEqual({
      words: "Its page changed.",
      failed: true,
    });
    expect(ended(failed).words).toBe("The check did not finish. Try again.");
    expect(ended({ status: "failed", error_code: "REQUIREMENT_GONE" }).words).toBe(
      "This requirement is not on the bid any more.",
    );
  });
});
