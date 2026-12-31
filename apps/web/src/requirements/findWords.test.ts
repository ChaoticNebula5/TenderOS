import { describe, expect, it } from "vitest";
import { prefixesOf, readTyped } from "../requirementList/find";
import { clearedWords, foundLine, hintWords, linePlain, nothingFound, wayOut } from "./findWords";
import type { FoundFacts } from "./findWords";
import { place, requirement } from "./testRequirements";
import type { Filter } from "./useFilter";

const CODES = prefixesOf([requirement("EXP-001")]);

const facts = (
  typed: string,
  filter: Filter,
  of: number,
  found: Partial<Record<Filter, number>> = {},
  again = false,
): FoundFacts => ({
  query: readTyped(typed, CODES)!,
  filter,
  again,
  of,
  found: { all: 0, look: 0, mandatory: 0, optional: 0, aside: 0, ...found },
});
const line = (...args: Parameters<typeof facts>) => linePlain(foundLine(facts(...args)));

describe("the line, by the chip", () => {
  it.each<[Filter, number, number, string]>([
    ["all", 6, 207, "6 of 207 say “turnover”."],
    ["all", 1, 207, "1 of 207 says “turnover”."],
    ["all", 0, 207, "0 of 207 say “turnover”."],
    ["all", 1, 1, "1 of 1 says “turnover”."],
    ["all", 0, 1, "0 of 1 say “turnover”."],
    ["look", 1, 2, "1 of the 2 that need a look says “turnover”."],
    ["look", 1, 1, "The one that needs a look says “turnover”."],
    ["look", 0, 1, "The one that needs a look does not say “turnover”."],
    ["mandatory", 5, 168, "5 of 168 mandatory ones say “turnover”."],
    ["mandatory", 1, 1, "The only mandatory one says “turnover”."],
    ["optional", 1, 39, "1 of 39 optional ones says “turnover”."],
    ["optional", 0, 1, "The only optional one does not say “turnover”."],
    ["aside", 3, 4, "3 of the 4 set aside say “turnover”."],
    ["aside", 1, 1, "The one set aside says “turnover”."],
  ])("%s: %i of %i", (filter, count, of, words) => {
    expect(line("turnover", filter, of, { [filter]: count })).toBe(words);
  });

  it("names the other chip while files were replaced", () => {
    expect(line("bond", "look", 23, { look: 3 }, true)).toBe(
      "3 of the 23 to look at again say “bond”.",
    );
    expect(line("bond", "look", 1, { look: 1 }, true)).toBe(
      "The one to look at again says “bond”.",
    );
  });

  it("has the numbers and whom they are of in bold, and what was typed gives way", () => {
    expect(foundLine(facts("turnover", "mandatory", 168, { mandatory: 5 }))).toEqual([
      { b: "5 of 168 mandatory ones" },
      " ",
      "say “",
      { cut: "turnover" },
      "”",
      ".",
    ]);
  });
});

describe("the line, by what is typed", () => {
  it.each([
    ["turnover", "say “turnover”", "says “turnover”", "does not say “turnover”"],
    // One by one: they can stand apart.
    [
      "annual turnover",
      "say “annual” and “turnover”",
      "says “annual” and “turnover”",
      "does not say both",
    ],
    ["p17", "come from p. 17", "comes from p. 17", "does not come from p. 17"],
    ["exp-2", "have a code like EXP-2", "has a code like EXP-2", "does not have a code like EXP-2"],
    [
      "exp002",
      "have a code like EXP-002",
      "has a code like EXP-002",
      "does not have a code like EXP-002",
    ],
    ["annual average turnover", "match what you typed", "matches what you typed", "does not match"],
    ["p. 17 works", "match what you typed", "matches what you typed", "does not match"],
    ["p. 17 p. 18", "match what you typed", "matches what you typed", "does not match"],
  ])("%s", (typed, many, one, not) => {
    expect(line(typed, "all", 207, { all: 4 })).toBe(`4 of 207 ${many}.`);
    expect(line(typed, "all", 207, { all: 1 })).toBe(`1 of 207 ${one}.`);
    expect(line(typed, "look", 1)).toBe(`The one that needs a look ${not}.`);
  });
});

describe("the way out", () => {
  it.each<[string, Filter, Partial<Record<Filter, number>>, string | null, Filter | null]>([
    ["more under All", "mandatory", { mandatory: 5, all: 6 }, "See all 6", "all"],
    ["one under All, none here", "look", { all: 1 }, "See it", "all"],
    ["none hidden", "mandatory", { mandatory: 6, all: 6 }, null, null],
    ["only among those set aside", "look", { aside: 1 }, "See the one set aside", "aside"],
    ["the same, two", "look", { aside: 2 }, "See the 2 set aside", "aside"],
    ["under All they are on the page", "all", { aside: 2 }, null, null],
    ["there already", "aside", { aside: 2 }, null, null],
    ["nowhere", "look", {}, null, null],
  ])("%s", (_when, filter, found, words, to) => {
    expect(wayOut(facts("turnover", filter, 9, found))).toEqual(words && { words, to });
  });
});

describe("nothing found", () => {
  const nothing = (typed: string, ...rest: [Filter, number, Partial<Record<Filter, number>>?]) => {
    const { heading, under, way } = nothingFound(facts(typed, ...rest), typed);
    return [heading, under, way?.words ?? null];
  };

  it.each([
    [
      " annual  revenue ",
      "No requirement says “annual revenue”.",
      "The search looks for the words as the list has them, not for what they mean. Try another word, or a shorter one.",
    ],
    ["p. 30", "No requirement came from p. 30.", "Try another page, or a word."],
    ["exp-9", "No requirement has a code like EXP-9.", "Try a word from it, or its page."],
    ["p. 17 revenue", "Nothing matches “p. 17 revenue”.", "Try fewer words."],
  ])("anywhere: %s", (typed, heading, under) => {
    expect(nothing(typed, "all", 207)).toEqual([heading, under, null]);
    // Under a chip too: there is none under All either.
    expect(nothing(typed, "look", 2)).toEqual([heading, under, null]);
  });

  it.each<[Filter, number, string]>([
    ["look", 2, "None that need a look say “turnover”."],
    ["look", 1, "The one that needs a look does not say “turnover”."],
    ["mandatory", 9, "No mandatory one says “turnover”."],
    ["optional", 9, "No optional one says “turnover”."],
    ["aside", 9, "None set aside says “turnover”."],
  ])("under %s, of %i, and some in the full list", (filter, of, heading) => {
    expect(nothing("turnover", filter, of, { all: 6 })).toEqual([
      heading,
      "Six in the full list do.",
      "See all 6",
    ]);
  });

  it("says one in words, and where only those set aside have it", () => {
    expect(nothing("turnover", "optional", 9, { all: 1 }).slice(1)).toEqual([
      "One in the full list does.",
      "See it",
    ]);
    expect(nothing("turnover", "optional", 9, { aside: 1 }).slice(1)).toEqual([
      "One of those set aside does.",
      "See the one set aside",
    ]);
  });

  it("cuts a long quote", () => {
    const [heading] = nothing("a".repeat(100), "all", 207);
    expect(heading).toBe(`No requirement says “${"a".repeat(60)}...”.`);
  });
});

describe("the hint", () => {
  it("names a code and a page of this list, on the same requirement", () => {
    expect(
      hintWords([
        requirement("SUB-001", { citations: [place({ page_num: null })] }),
        requirement("TECH-04", { citations: [place({ page_num: null }), place({ page_num: 31 })] }),
        requirement("EXP-002", { citations: [place({ page_num: 17 })] }),
      ]),
    ).toBe("Words, a code like TECH-04 or a page like p. 31.");
  });

  it("leaves the page out where the list has none", () => {
    expect(hintWords([requirement("SUB-001", { citations: [place({ page_num: null })] })])).toBe(
      "Words, or a code like SUB-001.",
    );
  });
});

it("says what is there again after a clear", () => {
  expect([clearedWords(207), clearedWords(1)]).toEqual([
    "The search is cleared. 207 requirements.",
    "The search is cleared. 1 requirement.",
  ]);
});
