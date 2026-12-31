import { countWord } from "../home/homeWords";

// What a review's question says of forms that are still open with words in them.
// The Requirements and the Compliance page both keep what was typed for each row,
// and finishing the review saves none of it.

// "What you wrote for EXP-002 is not saved." Null with nothing typed.
export const unsavedWords = (codes: readonly string[]): string | null =>
  codes.length === 0
    ? null
    : codes.length === 1
      ? `What you wrote for ${codes[0]} is not saved.`
      : `What you wrote for ${countWord(codes.length)} requirements is not saved.`;
