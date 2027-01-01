import type { GateResponse } from "../api/client";
import type { Rich } from "../bid/wordParts";
import { comesAfter } from "../gates/sentBack";
import { capital, countWord, waitOnOthers } from "../home/homeWords";
import { unsavedWords } from "../requirementList/unsaved";
import type { AnswerRow } from "./answers";
import { isClosed } from "./closedAnswers";
import { allOf, blockingWords, countsOf } from "./titleWords";
import type { Counts } from "./titleWords";

// What the compliance review's bar says: what is left, and what each of its
// questions leads to. ReviewBar.tsx asks them and adds who can finish the review.
// The numbers are the title's own (titleWords.ts), so the bar cannot say another
// one.

export const REVIEW = "compliance review";

const Word = (count: number) => capital(countWord(count));

const stillNeed = (count: number) => `${Word(count)} still ${count === 1 ? "needs" : "need"}`;

// "Two wait for somebody else."
const othersWait = ({ waiting }: Counts) => `${Word(waiting)} ${waitOnOthers(waiting)}.`;

// "Four still need you.", and "Four still need a person." for somebody who may
// only look. Those that are closed to somebody who answers stand beside their own.
export function barSays(counts: Counts, mayAnswer: boolean): string {
  const { all, need, mine, waiting } = counts;
  if (all === 0) return "There is nothing to check.";
  if (need === 0) return "Nothing is left to look at.";
  if (!mayAnswer) return `${stillNeed(need)} a person.`;
  if (waiting === 0) return `${stillNeed(mine)} you.`;
  return mine === 0
    ? `Nothing else needs you. ${othersWait(counts)}`
    : `${stillNeed(mine)} you, and ${countWord(waiting)} ${waitOnOthers(waiting)}.`;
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
  const later = rows.every(({ entry }) => isClosed(entry))
    ? "An answer can still be changed later."
    : "You can change an answer later.";
  const parts: Rich = [
    ...(counts.need > 0
      ? [
          { b: counts.mine === 0 ? othersWait(counts) : barSays(counts, true) },
          counts.need === 1 ? " It stays as it is. " : " They stay as they are. ",
        ]
      : []),
    ...(blocks === null ? [] : [counts.need > 0 ? blocks : { b: blocks }, " "]),
    counts.all === 0 ? then : `${later} ${then}`,
    ...(notSaved === null ? [] : [" ", { b: notSaved }]),
  ];
  return parts;
}

export const sendBackWords = (count: number) => ({
  question: "Send it back for another check?",
  consequence: `TenderOS checks ${count === 0 ? "the requirements" : allOf(count)} again with your note. An answer somebody changed stays. One somebody changed or confirmed needs a look again only if TenderOS's own answer is another one now.`,
});
