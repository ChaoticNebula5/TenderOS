import type { GateResponse } from "../api/client";
import type { Rich } from "../bid/wordParts";
import { comesAfter } from "../gates/sentBack";
import { capital, countWord } from "../home/homeWords";
import { unsavedWords } from "../requirementList/unsaved";
import { blocksSignOff } from "./answers";
import type { AnswerRow } from "./answers";
import { allOf, countsOf } from "./titleWords";
import type { Counts } from "./titleWords";

// What the compliance review's bar says: what is left, and what each of its
// questions leads to. ReviewBar.tsx asks them and adds who can finish the review.
// The numbers are the title's own (titleWords.ts), so the bar cannot say another
// one.

export const REVIEW = "compliance review";

const Word = (count: number) => capital(countWord(count));

// "Four still need you.", and "Four still need a person." for somebody who may
// only look.
export function barSays({ all, need }: Counts, mayAnswer: boolean): string {
  if (all === 0) return "There is nothing to check.";
  if (need === 0) return "Nothing is left to look at.";
  const whom = mayAnswer ? "you" : "a person";
  return `${Word(need)} still ${need === 1 ? "needs" : "need"} ${whom}.`;
}

// "Three answers still block the sign-off." One that was never checked blocks too,
// and has no answer.
function blockingWords(rows: readonly AnswerRow[]): string | null {
  const blocking = rows.filter(blocksSignOff);
  if (blocking.length === 0) return null;
  const what = blocking.some(({ entry }) => entry === null) ? "requirement" : "answer";
  return blocking.length === 1
    ? `One ${what} still blocks the sign-off.`
    : `${Word(blocking.length)} ${what}s still block the sign-off.`;
}

interface FinishFacts {
  gate: GateResponse;
  // The run's reviews.
  gates: readonly GateResponse[];
  // The codes of the rows with words that were typed and not saved.
  unsaved: readonly string[];
}

// Finishing leaves every answer as it is, and people come back to them. The first
// thing that is not in order is the bold one.
export function finishConsequence(
  rows: readonly AnswerRow[],
  { gate, gates, unsaved }: FinishFacts,
): Rich {
  const counts = countsOf(rows);
  const blocks = blockingWords(rows);
  const notSaved = unsavedWords(unsaved);
  const then = comesAfter("resource_selection", gate, gates)
    ? "The team is next."
    : "TenderOS carries on with the bid.";
  const parts: Rich = [
    ...(counts.need > 0
      ? [
          { b: barSays(counts, true) },
          counts.need === 1 ? " It stays as it is. " : " They stay as they are. ",
        ]
      : []),
    ...(blocks === null ? [] : [counts.need > 0 ? blocks : { b: blocks }, " "]),
    counts.all === 0 ? then : `You can change an answer later. ${then}`,
    ...(notSaved === null ? [] : [" ", { b: notSaved }]),
  ];
  return parts;
}

export const sendBackWords = (count: number) => ({
  question: "Send it back for another check?",
  consequence: `TenderOS checks ${count === 0 ? "the requirements" : allOf(count)} again with your note. An answer somebody changed stays. One somebody changed or confirmed needs a look again only if TenderOS's own answer is another one now.`,
});
