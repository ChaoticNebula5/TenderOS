// The letters in a person's circle. A Latin, Greek or Cyrillic name gives two,
// the first letter of its first and last words ("Asha Rao" is "AR"). A name in
// any other script gives one, because two Hindi or Tamil letters side by side
// can read as a word: "आशा राव" would give "आरा", a saw.
//
// One letter means one written letter, accents and vowel signs included. A
// consonant joined to the next by a virama is drawn as one shape but can come
// back from Intl.Segmenter in two pieces (Tamil ஸ்ரீ), so those are put
// together again.

const letters = new Intl.Segmenter("en", { granularity: "grapheme" });

// The virama of Devanagari, Bengali, Gurmukhi, Gujarati, Odia, Tamil, Telugu,
// Kannada, Malayalam and Sinhala. By number, because a mark on its own cannot
// be read in source.
const VIRAMAS = new Set([
  0x094d, 0x09cd, 0x0a4d, 0x0acd, 0x0b4d, 0x0bcd, 0x0c4d, 0x0ccd, 0x0d4d, 0x0dca,
]);
// Two invisible characters that may follow one.
const JOINERS = new Set([0x200c, 0x200d]);

// Scripts whose letters stand alone, so one or two of them read as initials
// (firstName.ts uses it too).
export const TWO_LETTER_SCRIPTS = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u;

function endsInVirama(text: string): boolean {
  const codes = [...text].map((character) => character.codePointAt(0)!);
  const last = codes.at(-1)!;
  return VIRAMAS.has(JOINERS.has(last) ? (codes.at(-2) ?? 0) : last);
}

function firstLetter(word: string): string {
  const parts = [...letters.segment(word)].map((part) => part.segment);
  // Past an opening bracket or quote, to the first letter or digit.
  const start = Math.max(
    parts.findIndex((part) => /^[\p{L}\p{N}]/u.test(part)),
    0,
  );
  let letter = parts[start] ?? "";
  for (let i = start + 1; i < parts.length && endsInVirama(letter); i++) letter += parts[i];
  return letter.toUpperCase();
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = firstLetter(words[0]);
  if (words.length === 1) return first;
  const last = firstLetter(words[words.length - 1]);
  return TWO_LETTER_SCRIPTS.test(first) && TWO_LETTER_SCRIPTS.test(last) ? first + last : first;
}
