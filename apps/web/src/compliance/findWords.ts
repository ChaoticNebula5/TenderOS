import * as shared from "../requirementList/findWords";
import type { ChipWords, Found, LinePart, NothingFound, Way } from "../requirementList/findWords";
import type { AnswerChip } from "./answers";

// What the search says under each chip of the Compliance page. How a line is
// built is shared with the Requirements page (requirementList/findWords.ts).

export { clearedWords, hintWords, linePlain } from "../requirementList/findWords";

const NEED = (whom: string): ChipWords => ({
  only: `The one that needs ${whom}`,
  some: (count, of) => `${count} of the ${of} that need ${whom}`,
  none: `None that need ${whom}`,
  noneAreMany: true,
});

const WORDS: Readonly<Record<Exclude<AnswerChip, "need">, ChipWords>> = {
  all: shared.ALL_WORDS,
  blocks: {
    only: "The one that blocks the sign-off",
    some: (count, of) => `${count} of the ${of} that block the sign-off`,
    none: "None that block the sign-off",
    noneAreMany: true,
  },
  met: {
    only: "The met one",
    some: (count, of) => `${count} of the ${of} met ones`,
    none: "No met one",
  },
};

// `mayAnswer`: the chip says "Need you" and not "Need a person".
const wordsOf = (filter: AnswerChip, mayAnswer: boolean): ChipWords =>
  filter === "need" ? NEED(mayAnswer ? "you" : "a person") : WORDS[filter];

export const foundLine = (facts: Found<AnswerChip>, mayAnswer: boolean): LinePart[] =>
  shared.foundLine(facts, wordsOf(facts.filter, mayAnswer));

export const wayOut = (facts: Found<AnswerChip>): Way<AnswerChip> | null => shared.wayToAll(facts);

export const nothingFound = (
  facts: Found<AnswerChip>,
  mayAnswer: boolean,
  typed: string,
): NothingFound<AnswerChip> =>
  shared.nothingFound(
    facts,
    wordsOf(facts.filter, mayAnswer),
    typed,
    wayOut(facts),
    "in the full list",
  );
