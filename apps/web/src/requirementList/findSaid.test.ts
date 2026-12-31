import { describe, expect, it } from "vitest";

import { finds, foundIn, prefixesOf, readTyped } from "./find";
import type { Findable } from "./find";

// The search in a row's second text: on the Compliance page the reason of its
// answer. What a word is, and every other rule, is find.test.ts's.

const row = (requirement_text: string, says?: string | null): Findable => ({
  display_code: "SEC-001",
  requirement_text,
  citations: [{ page_num: 50 }],
  says,
});
const ONE = row(
  "Access logs shall be kept for at least 180 days.",
  "Your security policy keeps access logs for 90 days.",
);
const typed = (words: string) => readTyped(words, prefixesOf([ONE]))!;
const under = (words: string, text: "requirement" | "says") =>
  foundIn(typed(words), ONE, text).map(({ start, end }) =>
    (text === "says" ? ONE.says! : ONE.requirement_text).slice(start, end),
  );

describe("two texts in one row", () => {
  it("finds a word that is only in the second", () => {
    expect(finds(typed("policy"), ONE)).toBe(true);
    expect(under("policy", "says")).toEqual(["policy"]);
    expect(under("policy", "requirement")).toEqual([]);
  });

  it("finds one word in the first and another in the second", () => {
    expect(finds(typed("180 policy"), ONE)).toBe(true);
    expect(finds(typed("180 turnover"), ONE)).toBe(false);
  });

  it("underlines a word that is in both, in both", () => {
    expect(under("logs", "requirement")).toEqual(["logs"]);
    expect(under("logs", "says")).toEqual(["logs"]);
  });

  // "days." ends the one and "Your" begins the other: they are not side by side.
  it("does not find words across the two", () => {
    expect(finds(typed("days-your"), ONE)).toBe(false);
  });

  it("is as before for a row that has no second text", () => {
    for (const says of [undefined, null, ""]) {
      const alone = row(ONE.requirement_text, says);
      expect(finds(typed("logs"), alone)).toBe(true);
      expect(finds(typed("policy"), alone)).toBe(false);
      expect(foundIn(typed("logs"), alone, "says")).toEqual([]);
    }
  });
});
