import type { RequirementResponse } from "../api/client";
import type { Edit } from "./changeRequirement";
import { groupName } from "./rowWords";

// The words of the form that changes a requirement (RequirementForm.tsx), and
// what it says when a colleague was there first. Apart from the form, because
// the page needs them when the form is not on it: what was typed is still said
// on a row that somebody has set aside.

export const FIELD = {
  words: "What you have to meet",
  must: "Must you meet it?",
  about: "What it is about",
} as const;

export const MUST = { yes: "Yes, it is mandatory", no: "No, it is optional" } as const;

const must = (mandatory: boolean) => (mandatory ? MUST.yes : MUST.no);

export interface Moved {
  // "Vikram Menon changed this while you were writing."
  words: string;
  // What they changed, field by field, as it is now.
  theirs: { label: string; words: string }[];
  // performance.now() as it appeared.
  at: number;
}

// What a colleague changed, in the form's own words.
export function theirChanges(
  before: RequirementResponse,
  now: RequirementResponse,
): Moved["theirs"] {
  const theirs: Moved["theirs"] = [];
  if (before.requirement_text !== now.requirement_text) {
    theirs.push({ label: FIELD.words, words: now.requirement_text });
  }
  if (before.mandatory !== now.mandatory) {
    theirs.push({ label: FIELD.must, words: must(now.mandatory) });
  }
  if (before.category !== now.category) {
    theirs.push({ label: FIELD.about, words: groupName(now.category) });
  }
  return theirs;
}

export const isTouched = (typed: Edit) => Object.keys(typed).length > 0;

// What this person typed, for a place where the form cannot stand.
export function typedWords(typed: Edit): string | null {
  const parts = [
    typed.requirement_text,
    typed.mandatory === undefined ? undefined : `${must(typed.mandatory)}.`,
    typed.category === undefined ? undefined : `${FIELD.about}: ${groupName(typed.category)}.`,
  ];
  const words = parts.filter((part) => part !== undefined && part.trim() !== "").join(" ");
  return words === "" ? null : words;
}
