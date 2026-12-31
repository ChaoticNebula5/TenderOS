import { countWord } from "../home/homeWords";
import type { Asked } from "./confirmMany";

// What "Confirm all" is called, what it asks, and the box in the review's question
// that does the same. How many can be two or 300, and others beside them can be
// confirmed already. What came of it is confirmMany.ts's.

// "Confirm all 34", "Confirm the other 12". `isRest`: others beside them are
// confirmed.
export function allWords(count: number, isRest: boolean): string {
  if (isRest) return `Confirm the other ${countWord(count)}`;
  return count === 2 ? "Confirm both" : `Confirm all ${countWord(count)}`;
}

export function askWords(asked: readonly Asked[], isRest: boolean) {
  // The others were changed or confirmed while the question was open.
  if (asked.length === 1) {
    return {
      question: `Confirm ${asked[0].code} as met?`,
      says: "Your name goes on it. You can still change it later.",
      yes: `Confirm ${asked[0].code}`,
    };
  }
  const yes = allWords(asked.length, isRest);
  return {
    question: `${yes} as met?`,
    says: "Your name goes on each one. You can still change any of them later.",
    yes,
  };
}

// "Confirm the 34 met ones too. Nobody has yet."
export function boxWords(asked: readonly Asked[], isRest: boolean): string {
  if (asked.length === 1) return `Confirm ${asked[0].code} as met too. Nobody has yet.`;
  const which = isRest ? `other ${countWord(asked.length)}` : countWord(asked.length);
  return `Confirm the ${which} met ones too. Nobody has yet.`;
}
