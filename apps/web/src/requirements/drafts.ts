import type { RequirementResponse } from "../api/client";
import type { Moved } from "../requirementList/TheirChange";
import type { Edit } from "./changeRequirement";
import { isTouched, typedWords } from "./formWords";
import type { RowAct } from "./rowWords";
import { bothWords, partName } from "./shapeWords";

// What a person has begun and not saved, for each of the three forms that take
// the place of a row's buttons: changing one requirement, splitting it, joining
// it with another. The page holds them (useRowWork.ts), so another row can be
// opened and a form found again as it was.
//
// Whether something was typed is asked here for all three, because it decides
// the same things: the row says "Not saved", the finish question names it, and
// Escape does not close it.

interface Begun {
  // The requirement as this person last saw it over the form. The row behind
  // may have moved on since.
  base: RequirementResponse;
  // The button that opened it.
  from: RowAct;
  moved: Moved | null;
}

export interface ChangeDraft extends Begun {
  kind: "change";
  // What they touched, and nothing else.
  typed: Edit;
}

export interface SplitDraft extends Begun {
  kind: "split";
  parts: readonly string[];
}

export interface JoinDraft extends Begun {
  kind: "join";
  // As it was when it was chosen, or as a colleague has left it since.
  other: RequirementResponse | null;
  // Null until the person changes them: they are both sentences then, and
  // follow the choice.
  words: string | null;
  // The one they were written for.
  wordsOf: string | null;
}

export type Draft = ChangeDraft | SplitDraft | JoinDraft;

// Two, each with all of today's words: a person only has to delete.
export const startParts = (one: RequirementResponse): readonly string[] => [
  one.requirement_text,
  one.requirement_text,
];

// What stands in the box of the join. Empty while none is chosen.
export const joinedWords = ({ base, other, words }: JoinDraft): string =>
  words ?? (other === null ? "" : bothWords(base, other));

export function isDraftTouched(draft: Draft): boolean {
  switch (draft.kind) {
    case "change":
      return isTouched(draft.typed);
    case "split":
      return (
        draft.parts.length > 2 || draft.parts.some((part) => part !== draft.base.requirement_text)
      );
    // A choice alone is nothing that could be lost.
    case "join":
      return draft.words !== null;
  }
}

// What this person wrote, for a place where the form cannot stand.
export function draftWords(draft: Draft): string | null {
  if (!isDraftTouched(draft)) return null;
  switch (draft.kind) {
    case "change":
      return typedWords(draft.typed);
    case "split":
      return draft.parts
        .map((part, at) => ({ name: partName(at), words: part.trim() }))
        .filter(({ words }) => words !== "")
        .map(({ name, words }) => `${name}: ${words}`)
        .join("\n");
    case "join":
      return draft.words!.trim() || null;
  }
}
