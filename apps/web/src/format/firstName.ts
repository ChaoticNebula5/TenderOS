import { TWO_LETTER_SCRIPTS } from "./initials";

// The name Home greets a person by: the first word of their display name
// ("Asha Rao" is "Asha"). When that word is a title or an initial ("Dr.",
// "K.", "KR"), it alone is no name, so the whole name is used instead.
//
// A word ending in a full stop is a title or an initial in any script. One or
// two letters is an initial only in a script whose letters stand alone
// (initials.ts): in Hindi, "आशा" is two written letters and a whole name.
// Null for a blank name, and the greeting leaves the name out.

const letters = new Intl.Segmenter("en", { granularity: "grapheme" });

export function firstName(displayName: string): string | null {
  const words = displayName.trim().split(/\s+/);
  if (words[0] === "") return null;
  const first = words[0];
  const short = TWO_LETTER_SCRIPTS.test(first) && [...letters.segment(first)].length <= 2;
  return first.endsWith(".") || short ? words.join(" ") : first;
}
