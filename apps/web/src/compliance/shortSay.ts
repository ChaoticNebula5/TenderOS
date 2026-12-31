// A long text, shown up to where it can end. TenderOS's reason can be several
// sentences long, and a list of 38 of those cannot be read, so a closed row has
// as many whole sentences as fit and the open one has all of it (shortSay). A
// long excerpt of a proof is begun in the same way (startOf).
//
// Never cut in a word or beside a number: "₹96 lakh" and "180 days" stay whole.

export const LONGEST_SAY = 180;

// A full stop after one of these does not end a sentence.
const SHORTENED = new Set(
  "rs no nos p pp cl sec art fig dr mr mrs ms shri smt ltd pvt co inc vs approx dept govt e.g i.e etc".split(
    " ",
  ),
);

// Where each sentence ends: after its mark and any quotation mark or bracket
// that closes with it.
function endsOf(words: string): number[] {
  const ends: number[] = [];
  for (const match of words.matchAll(/[.!?]+["'”’)\]]*(?=\s)/gu)) {
    const end = match.index + match[0].length;
    const next = words.slice(end).trimStart();
    const before = /([\p{L}.]+)$/u.exec(words.slice(0, match.index))?.[1].toLowerCase() ?? "";
    const isStop = match[0].startsWith(".");
    // "Rs. 48 lakh", "cl. 4.2", and an initial: "K. Rao".
    const isShortened = isStop && (SHORTENED.has(before) || /^\p{L}$/u.test(before));
    // "No. 3 of ₹": what follows a number's own stop is not a new sentence.
    const goesOn = isStop && /^[\p{Ll}\p{N}\p{Sc}]/u.test(next);
    if (!isShortened && !goesOn) ends.push(end);
  }
  return ends;
}

// A word that belongs to the one beside it: an amount, or its sign.
const isAmount = (word: string | undefined) =>
  word !== undefined && /[\p{N}\p{Sc}]|^(?:rs|inr|usd)\.?$/iu.test(word);

// The words with what stands between them, so that a line's end stays one.
function cutInside(words: string, most: number): string {
  const all = words.split(/(\s+)/);
  // With room for the three dots. The last may be a part of a word.
  const pieces = words.slice(0, most - 3).split(/(\s+)/);
  while (pieces.length > 2) {
    const last = pieces.length - 1;
    const isWhole = pieces[last] !== "" && pieces[last] === all[last];
    if (isWhole && !isAmount(all[last]) && !isAmount(all[last + 2])) break;
    // The word, and the space before it.
    pieces.splice(-2);
  }
  return `${pieces.join("").replace(/[\s,;:\-–]+$/u, "")}...`;
}

// The whole sentences at the start of a text that fit. When the first alone is
// longer it ends after a whole word, with three dots.
export function startOf(text: string, most: number): string {
  const words = text.trim();
  if (words.length <= most) return words;
  const end = endsOf(words)
    .filter((one) => one <= most)
    .at(-1);
  return end === undefined ? cutInside(words, most) : words.slice(0, end);
}

export const shortSay = (reason: string): string =>
  startOf(reason.trim().replace(/\s+/g, " "), LONGEST_SAY);
