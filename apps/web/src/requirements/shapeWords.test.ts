import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import { plain } from "../bid/wordParts";
import {
  bothWords,
  conflictWords,
  crossedWords,
  joinFollows,
  joinSaid,
  joinedInWords,
  moreMatch,
  otherWords,
  partProblems,
  partsWords,
  splitFollows,
  splitSaid,
  splitSays,
  splitTitle,
  takeAwayName,
} from "./shapeWords";
import { marked, place, requirement } from "./testRequirements";

// Every sentence of "Split it" and "Join it". None may be false in some case:
// three parts, several pages, a Word file, one answer or two.

const says = (rich: ReturnType<typeof splitFollows>) => rich.map(plain);

describe("the form that splits", () => {
  it("counts its parts and names them", () => {
    expect([2, 3, 5].map(splitTitle)).toEqual([
      "Make two of it?",
      "Make three of it?",
      "Make five of it?",
    ]);
    expect(takeAwayName(2)).toBe("Take it away, the third part");
  });

  it.each([
    ["one page", [place()], "page"],
    ["one page in two places", [place(), place({ chunk_id: "c-2" })], "page"],
    ["two pages", [place(), place({ page_num: 18 })], "pages"],
    ["one page of two files", [place(), place({ document_id: "id-2" })], "pages"],
    ["a Word file", [place({ page_num: null })], "place"],
    ["a page and a Word file", [place(), place({ page_num: null })], "places"],
    ["nothing", [], "place"],
  ])("says what each part keeps: %s", (_what, citations, word) => {
    expect(splitSays(requirement("A-1", { citations }))).toBe(
      `Each part becomes a requirement of its own, and keeps the ${word} it came from. ` +
        "Cut each down to its own part.",
    );
  });

  it("says what becomes of the compliance answer, and that a new part has none", () => {
    const answered = requirement("A-1", { compliance_checked: true });
    expect(says(splitFollows(requirement("A-1"), 2, false))).toEqual([]);
    expect(says(splitFollows(answered, 2, true))).toEqual([
      "The first part's compliance answer is asked again. It was given for the old wording, so somebody confirms it once more.",
      "The other part has no compliance answer yet. It can be checked once this is split.",
    ]);
    expect(says(splitFollows(requirement("A-1"), 3, true))).toEqual([
      "The other parts have no compliance answer yet. They can be checked once this is split.",
    ]);
  });

  it("finds a part that is empty, says all of it, or says what another does", () => {
    const one = requirement("A-1", { requirement_text: "Give security as a guarantee." });
    const all = "This part still says all of it. Cut it down to its own part.";
    expect(partProblems(one, ["Give security.", "A guarantee."])).toEqual([null, null]);
    expect(partProblems(one, [" ", "give  security as a guarantee"])).toEqual([
      "Write what this part asks for.",
      all,
    ]);
    expect(partProblems(one, ["Give security.", "Other.", "give security"])).toEqual([
      null,
      null,
      "This says the same as the first part.",
    ]);
  });
});

describe("the form that joins", () => {
  const one = requirement("ELIG-002", { requirement_text: "Turnover." });
  const other = requirement("ELIG-008", { requirement_text: "Net worth. " });
  const follows = (a = one, b = other, words = "New.") => says(joinFollows(a, b, words));
  const UNDONE =
    "This cannot be undone. ELIG-008 is deleted. ELIG-002 stays, and shows where both came from.";
  const ASKED =
    "Its compliance answer is asked again. It was given for the old wording, so somebody confirms it once more.";
  const MAYBE = "Its compliance answer may be asked again.";

  it("starts from both sentences, and always says which one is deleted", () => {
    expect(bothWords(one, other)).toBe("Turnover. Net worth.");
    expect(follows()).toEqual([UNDONE]);
  });

  it("starts from the first one's words, once, when both say the same", () => {
    const same = { ...other, requirement_text: " TURNOVER " };
    expect(bothWords(one, same)).toBe("Turnover.");
    expect(bothWords(same, one)).toBe("TURNOVER");
    expect(bothWords(one, { ...other, requirement_text: "Turnover, too." })).toBe(
      "Turnover. Turnover, too.",
    );
  });

  it("says that it is mandatory, and where it stays, only when they differ", () => {
    const optional = { ...one, mandatory: false };
    expect(follows(optional)[0]).toBe("It is mandatory, because ELIG-008 is.");
    expect(follows(one, { ...other, mandatory: false })[0]).toBe(
      "It is mandatory, because ELIG-002 is.",
    );
    const legal = { ...other, category: "legal" };
    expect(follows(one, legal)[0]).toBe("It stays in Who may bid.");
    expect(follows(optional, legal)[0]).toBe(
      "It is mandatory, because ELIG-008 is. It stays in Who may bid.",
    );
    // Two categories the page has one group for.
    expect(follows({ ...one, category: "x" }, { ...other, category: "y" })).toEqual([UNDONE]);
  });

  it("says what becomes of the compliance answer", () => {
    const a = { ...one, compliance_checked: true };
    const b = { ...other, compliance_checked: true };
    expect(follows(a, b)).toEqual([ASKED, UNDONE]);
    expect(follows(a, b, "turnover")).toEqual([MAYBE, UNDONE]);
    expect(follows(a, { ...b, requirement_text: "TURNOVER" }, "Turnover.")).toEqual([UNDONE]);
    // Only one has an answer: it is that one's words that count.
    expect(follows(one, b, "Turnover.")).toEqual([ASKED, UNDONE]);
    expect(follows(one, b, "Net worth.")).toEqual([UNDONE]);
  });

  it("counts what it does not show", () => {
    expect(moreMatch(12)).toBe("12 more match. Type more to see them.");
    expect(moreMatch(1)).toBe("One more matches. Type more to see it.");
  });

  it("says why the chosen one cannot be joined", () => {
    expect(
      (["gone", "aside", "look", "checking", "unsaved"] as const).map((why) =>
        otherWords("ELIG-008", why),
      ),
    ).toEqual([
      "ELIG-008 is not on the bid any more. Choose another.",
      "ELIG-008 is set aside now. Choose another.",
      "ELIG-008 needs a look now. Settle that first, or choose another.",
      "ELIG-008 is being checked now. Wait until that is done, or choose another.",
      "ELIG-008 has words that are not saved. Save them first, or choose another.",
    ]);
    expect(crossedWords("ELIG-002", "ELIG-008")).toBe(
      "ELIG-008 is not on the bid any more, and ELIG-002 says something else now.",
    );
  });
});

describe("two compliance answers that differ", () => {
  const conflict = (details?: unknown) =>
    conflictWords(new ApiError(409, { error: { code: "MERGE_COMPLIANCE_CONFLICT", details } }));
  const END = "Make them the same on the Compliance page first.";

  it.each([
    ["fully_compliant", "Met"],
    ["partially_compliant", "Partly met"],
    ["clarification_required", "Clarification needed"],
    ["evidence_unavailable", "No evidence"],
    ["not_reviewed", "Not reviewed"],
  ])("%s is said as the Compliance page says it", (status, label) => {
    const details = {
      "A-1": `${status}, decided by reviewer, approved`,
      "A-2": "non_compliant, decided by analysis, not approved",
    };
    expect(conflict(details)!.more).toBe(
      `A-1: ${label}, confirmed. A-2: Not met, not confirmed yet. ${END}`,
    );
  });

  it.each([
    ["another sentence", { "A-1": "fully_compliant by reviewer", "A-2": "x" }],
    [
      "one that cannot be read",
      { "A-1": "fully_compliant, decided by reviewer, approved", "A-2": "?" },
    ],
    ["a status nobody knows", { "A-1": "new_one, decided by reviewer, approved" }],
    ["no details", undefined],
    ["a list", ["fully_compliant"]],
  ])("the api's own words are never shown: %s", (_what, details) => {
    expect(conflict(details)!.more).toBe(END);
  });

  it("is nothing else than that refusal", () => {
    expect(conflictWords(new ApiError(409, { error: { code: "BID_CLOSED" } }))).toBeNull();
    expect(conflictWords(new ApiError(500, null))).toBeNull();
  });
});

describe("after it", () => {
  const nine = requirement("EXP-009");
  const ten = requirement("EXP-010");

  it("names the new parts, and where they are only when they are there", () => {
    expect(partsWords([], true)).toBeNull();
    expect(partsWords([nine], true)).toBe("The new part is EXP-009, right under it.");
    expect(partsWords([nine, ten], true)).toBe(
      "The new parts are EXP-009 and EXP-010, right under it.",
    );
    expect(partsWords([nine], false)).toBe("The new part is EXP-009.");
    expect(joinedInWords([])).toBeNull();
    expect(joinedInWords(["ELIG-008"])).toBe("ELIG-008 is part of it now.");
    expect(joinedInWords(["ELIG-008", "ELIG-009"])).toBe(
      "ELIG-008 and ELIG-009 are part of it now.",
    );
  });

  it("is read out once, with a new part that needs a look", () => {
    expect(splitSaid([nine])).toBe("Split in two. The new part is EXP-009.");
    expect(splitSaid([nine, ten])).toBe("Split in three. The new parts are EXP-009 and EXP-010.");
    expect(splitSaid([marked("EXP-009")])).toBe(
      "Split in two. The new part is EXP-009. EXP-009 needs a look: its file was replaced.",
    );
    expect(splitSaid([marked("EXP-009"), marked("EXP-010")])).toMatch(
      /EXP-009 and EXP-010 need a look: their file was replaced\.$/,
    );
    expect(splitSaid([marked("EXP-009", { source_mark_reason: null })])).toMatch(
      /EXP-009 needs a look\.$/,
    );
    expect(joinSaid("ELIG-002", "ELIG-008")).toBe("Joined. ELIG-008 is part of ELIG-002 now.");
  });
});
