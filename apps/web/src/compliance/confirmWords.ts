import { countWord, waitOnOthers } from "../home/homeWords";
import type { AnswerRow } from "./answers";
import { closedMet, hasConfirmed } from "./confirmMany";
import type { Asked } from "./confirmMany";

// What "Confirm all" is called, what it asks, and the box in the review's question
// that does the same. How many can be two or 300, others beside them can be
// confirmed already, and some can be closed to this person: then it is not all of
// them, and it says how many of how many. What came of it is confirmMany.ts's.

export interface Beside {
  // Others are confirmed already.
  isRest: boolean;
  // How many more nobody has confirmed, and only a colleague can.
  closed: number;
}

export const besideThem = (every: readonly AnswerRow[]): Beside => ({
  isRest: hasConfirmed(every),
  closed: closedMet(every).length,
});

// "Confirm all 34", "Confirm the other 12", "Confirm 12 of these 14", "Confirm 12 of
// the other 14".
export function allWords(count: number, { isRest, closed }: Beside): string {
  if (closed > 0) {
    const of = countWord(count + closed);
    return `Confirm ${countWord(count)} of ${isRest ? "the other" : "these"} ${of}`;
  }
  if (isRest) return `Confirm the other ${countWord(count)}`;
  return count === 2 ? "Confirm both" : `Confirm all ${countWord(count)}`;
}

export function askWords(asked: readonly Asked[], beside: Beside) {
  // The others were changed or confirmed while the question was open.
  if (asked.length === 1) {
    return {
      question: `Confirm ${asked[0].code} as met?`,
      says: "Your name goes on it. You can still change it later.",
      yes: `Confirm ${asked[0].code}`,
    };
  }
  const { closed } = beside;
  const all = allWords(asked.length, beside);
  const stays = closed === 1 ? "one stays as it is" : `${countWord(closed)} stay as they are`;
  return {
    question: `${all} as met?`,
    says: `Your name goes on each one. You can still change any of them later.${closed === 0 ? "" : ` The other ${stays}.`}`,
    yes: closed === 0 ? all : `Confirm ${countWord(asked.length)}`,
  };
}

// "Confirm the 34 met ones too. Nobody has yet."
export function boxWords(asked: readonly Asked[], { isRest, closed }: Beside): string {
  const others =
    closed === 0
      ? ""
      : ` The other ${closed === 1 ? "one" : countWord(closed)} ${waitOnOthers(closed)}.`;
  if (asked.length === 1) return `Confirm ${asked[0].code} as met too. Nobody has yet.${others}`;
  const count = countWord(asked.length);
  const of = (number: string) => (isRest ? `the other ${number}` : `the ${number}`);
  const which = closed === 0 ? of(count) : `${count} of ${of(countWord(asked.length + closed))}`;
  return `Confirm ${which} met ones too. Nobody has yet.${others}`;
}
