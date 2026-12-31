import { expect, it } from "vitest";

import { unsavedWords } from "./unsaved";

// What a review's question says of forms with words in them that nobody has saved.

it.each([
  [[], null],
  [["EXP-002"], "What you wrote for EXP-002 is not saved."],
  [["EXP-002", "SEC-001"], "What you wrote for two requirements is not saved."],
  [Array(12).fill("A-1"), "What you wrote for 12 requirements is not saved."],
])("%j", (codes, words) => {
  expect(unsavedWords(codes)).toBe(words);
});
