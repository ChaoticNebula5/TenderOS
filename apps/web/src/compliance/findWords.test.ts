import { describe, expect, it } from "vitest";

import { prefixesOf, readTyped } from "../requirementList/find";
import type { Found } from "../requirementList/findWords";
import type { AnswerChip } from "./answers";
import { foundLine, linePlain, nothingFound, wayOut } from "./findWords";
import { met, rowsFrom } from "./testCompliance";

// The search's words under each chip of this page. How a line is built, and what
// is said of a code or a page, is requirements/findWords.test.ts's: the same
// code.

const CODES = prefixesOf(rowsFrom(met(1)));
const facts = (
  filter: AnswerChip,
  of: number,
  found: Partial<Record<AnswerChip, number>>,
): Found<AnswerChip> => ({
  query: readTyped("bond", CODES)!,
  filter,
  of,
  found: { all: 0, need: 0, blocks: 0, met: 0, ...found },
});
const line = (filter: AnswerChip, of: number, count: number, mayAnswer = true) =>
  linePlain(foundLine(facts(filter, of, { [filter]: count }), mayAnswer));

describe("the line", () => {
  it.each<[AnswerChip, number, number, string]>([
    ["all", 38, 5, "5 of 38 say “bond”."],
    ["need", 4, 2, "2 of the 4 that need you say “bond”."],
    ["need", 1, 1, "The one that needs you says “bond”."],
    ["need", 1, 0, "The one that needs you does not say “bond”."],
    ["blocks", 3, 1, "1 of the 3 that block the sign-off says “bond”."],
    ["blocks", 1, 1, "The one that blocks the sign-off says “bond”."],
    ["met", 34, 6, "6 of the 34 met ones say “bond”."],
    ["met", 1, 1, "The met one says “bond”."],
  ])("%s, of %i: %i", (filter, of, count, words) => {
    expect(line(filter, of, count)).toBe(words);
  });

  it("says 'a person' to somebody who may only look", () => {
    expect(line("need", 4, 2, false)).toBe("2 of the 4 that need a person say “bond”.");
  });
});

describe("nothing under this chip", () => {
  it.each<[AnswerChip, string]>([
    ["need", "None that need you say “bond”."],
    ["blocks", "None that block the sign-off say “bond”."],
    ["met", "No met one says “bond”."],
  ])("%s, and there are some under All", (filter, heading) => {
    const found = facts(filter, 4, { all: 2 });
    expect(nothingFound(found, true, "bond")).toEqual({
      heading,
      under: "Two in the full list do.",
      way: { words: "See all 2", to: "all" },
    });
    expect(wayOut(found)).toEqual({ words: "See all 2", to: "all" });
  });

  it("has no way out when there are none anywhere", () => {
    expect(nothingFound(facts("met", 4, {}), true, "bond")).toMatchObject({
      heading: "No requirement says “bond”.",
      way: null,
    });
  });
});
