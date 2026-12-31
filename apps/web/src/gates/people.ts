import type { GateDecider } from "../api/client";

// The people who may decide a review, as a sentence names them: "You, Vikram
// Menon or Meera Iyer". Three at most, then how many more there are, because an
// organisation can have many. The person who is reading comes first.

const MOST = 3;

// Two people at most, both of them: "Meera Iyer and Dev Kapoor", "you and Dev
// Kapoor". For the middle of a sentence, so "you" has no capital.
export function nameTogether(deciders: readonly GateDecider[], myId: string | null): string {
  const others = deciders.filter((one) => one.user_id !== myId).map((one) => one.display_name);
  const me = deciders.some((one) => one.user_id === myId);
  return (me ? ["you", ...others] : others).join(" and ");
}

export function nameDeciders(deciders: readonly GateDecider[], myId: string | null): string {
  const me = deciders.some((one) => one.user_id === myId);
  const others = deciders.filter((one) => one.user_id !== myId).map((one) => one.display_name);
  const everyone = me ? ["You", ...others] : others;
  const named = everyone.slice(0, MOST);
  const more = everyone.length - named.length;
  if (more > 0) return `${named.join(", ")} and ${more} ${more === 1 ? "other" : "others"}`;
  if (named.length < 2) return named.join("");
  return `${named.slice(0, -1).join(", ")} or ${named[named.length - 1]}`;
}

// "Asha Rao or Vikram Menon confirms them.", said to a person who may only look.
// `may`: those who can by their role (bid/bidWords.ts, whoMay), for a review that
// names nobody. Null when neither is known.
export function whoConfirms(
  deciders: readonly GateDecider[],
  myId: string | null,
  may: string | null,
  count: number,
): string | null {
  const people = nameDeciders(deciders, myId);
  const who = people === "" ? may : people;
  if (who === null) return null;
  // "... and 2 others confirm them."
  return `${who} ${/ others?$/.test(who) ? "confirm" : "confirms"} ${count === 1 ? "it" : "them"}.`;
}
