// What a requirement is about, as the pages that list them name it and in the
// order they show it. "other" is last, with any the page does not know.

const GROUPS = [
  ["eligibility", "Who may bid"],
  ["experience", "What you have done before"],
  ["technical", "The work itself"],
  ["staffing", "Your people"],
  ["commercial", "Money"],
  ["legal", "Legal"],
  ["security", "Security"],
  ["submission", "How to send it"],
  ["other", "Everything else"],
] as const;

export const CATEGORIES: readonly { value: string; words: string }[] = GROUPS.map(
  ([value, words]) => ({ value, words }),
);

export const groupOf = (category: string): string =>
  GROUPS.some(([value]) => value === category) ? category : "other";

export const groupName = (category: string): string =>
  GROUPS.find(([value]) => value === groupOf(category))![1];

export const groupRank = (category: string): number =>
  GROUPS.findIndex(([value]) => value === groupOf(category));
