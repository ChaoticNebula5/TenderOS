import { describe, expect, it } from "vitest";
import { draftWords, isDraftTouched, joinedWords, startParts } from "./drafts";
import type { Draft, JoinDraft } from "./drafts";
import { requirement } from "./testRequirements";

// Whether something was typed in a form, and what, for each of the three.

const base = requirement("ELIG-002", { requirement_text: "Turnover." });
const other = requirement("ELIG-008", { requirement_text: "Net worth." });
const begun = { base, from: "change", moved: null } as const;
const split = (parts: readonly string[]): Draft => ({ ...begun, kind: "split", parts });
const join = (more: Partial<JoinDraft> = {}): JoinDraft => ({
  ...begun,
  kind: "join",
  other: null,
  words: null,
  wordsOf: null,
  ...more,
});

describe("a draft", () => {
  it("of a change is touched once a field is", () => {
    expect(isDraftTouched({ ...begun, kind: "change", typed: {} })).toBe(false);
    expect(isDraftTouched({ ...begun, kind: "change", typed: { mandatory: false } })).toBe(true);
  });

  it("of a split opens with all of today's words twice, and counts a part more", () => {
    const parts = startParts(base);
    expect(parts).toEqual(["Turnover.", "Turnover."]);
    expect(isDraftTouched(split(parts))).toBe(false);
    expect(draftWords(split(parts))).toBeNull();
    expect(isDraftTouched(split([...parts, "Turnover."]))).toBe(true);
    expect(draftWords(split(["Turnover.", " ", "Other. "]))).toBe(
      "First part: Turnover.\nThird part: Other.",
    );
  });

  it("of a join is touched by words and not by a choice", () => {
    expect(joinedWords(join())).toBe("");
    expect(joinedWords(join({ other }))).toBe("Turnover. Net worth.");
    expect(isDraftTouched(join({ other }))).toBe(false);
    const written = join({ other, words: "Both.", wordsOf: other.id });
    expect(joinedWords(written)).toBe("Both.");
    expect(isDraftTouched(written)).toBe(true);
    expect(draftWords(written)).toBe("Both.");
    expect(draftWords(join({ other, words: " " }))).toBeNull();
  });
});
