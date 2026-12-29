// Which line of a page a requirement came from. The api says which piece of text
// it was read from and not where in it, so the line is found here, by its words.
//
// It knows nothing about a page of the app: two texts in, and a slice of the
// second one out. What is marked is always the document's own characters.
//
// A wrong line is worse than none, so a line is given only when it is clearly
// the one (CLEARLY). What that gives is held by citedLine.test.ts. On 27 texts
// and 126 wordings by somebody who had not written this rule: 177 of 206 lines
// found (86%), none wrong, and nothing marked where the text has no such line.
// On wordings by the rule's own author it finds 98%, which says less. A text that
// does not hold the requirement can still have a line about the same thing marked
// (KNOWN_LIMITATIONS.md).
//
// Numbers count no more than other words. A requirement that says "three" where
// its page says "two" must still find its line, and counting numbers double
// takes away the most from exactly that one. Between two lines that differ only
// in their number, the number is the only word with any weight.
//
// Words that the text does not have at all count in full. With less weight on
// them more lines are found, and one of those was wrong.

export interface CitedLine {
  start: number;
  end: number;
}

export const CLEARLY = {
  // How much of the requirement's weight the line holds.
  share: 0.5,
  // How far it is ahead of the next line.
  lead: 0.2,
  // How many different words the two have in common.
  words: 3,
};

// ------------------------------------------------------------------ the words

// Words that say nothing about which line it is: every line has them.
const COMMON = new Set(
  (
    "a an the of to in on at by for from with and or as is are be been being it its this that " +
    "these those shall must will may should can could would not no any all each such than then " +
    "there where which who whose if within under per into has have had do does their his her our " +
    "your they we you bidder bidders vendor supplier contractor tenderer required require requires " +
    "requirement encouraged " +
    "का की के को में से है हैं और या पर एवं तथा यह कि ने हो होना होगा होगी होंगे चाहिए करना करे करें लिए द्वारा"
  ).split(" "),
);

// A page writes "2 hours" where a requirement says "two hours". "One" is left
// out: "one of them" is no number.
const NUMBERS: ReadonlyMap<string, string> = new Map([
  ["two", "2"],
  ["three", "3"],
  ["four", "4"],
  ["five", "5"],
  ["six", "6"],
  ["seven", "7"],
  ["eight", "8"],
  ["nine", "9"],
  ["ten", "10"],
  ["eleven", "11"],
  ["twelve", "12"],
  ["fifteen", "15"],
  ["twenty", "20"],
  ["thirty", "30"],
  ["forty", "40"],
  ["fifty", "50"],
  ["sixty", "60"],
  ["ninety", "90"],
]);

const segmenter = new Intl.Segmenter("en", { granularity: "word" });

// Enough that "projects" meets "project", "submitted" meets "submit" and "days"
// meets "day". Latin letters only.
function stem(word: string): string {
  if (!/^[a-z]+$/.test(word) || word.length < 4) return word;
  if (word.length === 4) return word.replace(/(?<=[^s])s$/, "");
  return word
    .replace(/ies$/, "y")
    .replace(/(?<=[^s])s$/, "")
    .replace(/(?<=^.{3,})(ing|ed)$/, "")
    .replace(/([^aeiouls])\1$/, "$1")
    .replace(/e$/, "");
}

function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  for (const { segment, isWordLike } of segmenter.segment(text.normalize("NFKC").toLowerCase())) {
    if (!isWordLike) continue;
    // "42,00,000" and "4200000" are one number.
    const bare = segment.replace(/['’]s$/, "").replace(/(?<=\d),(?=\d)/g, "");
    if (!COMMON.has(bare)) words.add(NUMBERS.get(bare) ?? stem(bare));
  }
  return words;
}

// ------------------------------------------------------------------ the lines

// A line that starts something: a bullet, a clause's number, "Section 4".
const STARTS =
  /^(?:[-•●▪*]\s|[([]?(?:\d{1,3}(?:\.\d{1,3})*|[a-z]|[ivx]{1,4})[.)\]]\s|\d{1,3}(?:\.\d{1,3})+\s|(?:clause|section|article|annexure|appendix)\s+[\dA-Z])/iu;
const ENDS = /[.!?।:;]["'”’)\]]*$/u;
// A full stop that ends no sentence: "No.", "Rs.", an initial, a clause's number.
const ABBREVIATION =
  /(?:\b(?:no|nos|rs|mr|mrs|ms|dr|st|ltd|pvt|co|cl|sr|jr|viz|etc|approx|i\.e|e\.g|vs|fig|sec|para|art|max|min|dept|govt)|(?:^|[\s(])[A-Z]|(?:^|\s)\d{1,3}(?:\.\d{1,3})*)\.$/iu;
// The columns of a table's row, as the parser joins them.
const COLUMN = " | ";
// A line this long was wrapped by the page and did not end.
const WRAPPED_AT = 45;

// The text's sentences, rows and headings. A page breaks a line in the middle of
// a sentence, so lines are joined first and then cut at each sentence's end.
function linesOf(text: string): CitedLine[] {
  const blocks: { start: number; end: number; last: number }[] = [];
  for (const match of text.matchAll(/[^\n]+/g)) {
    const line = match[0].trim();
    if (line === "") continue;
    const start = match.index + match[0].indexOf(line);
    const end = start + line.length;
    const before = blocks.at(-1);
    const block = before === undefined ? "" : text.slice(before.start, before.end);
    const goesOn =
      before !== undefined &&
      !ENDS.test(block) &&
      !STARTS.test(line) &&
      !line.includes(COLUMN) &&
      !block.includes(COLUMN) &&
      (/^[\p{Ll}\d(]/u.test(line) || before.end - before.last >= WRAPPED_AT);
    if (goesOn) {
      before.end = end;
      before.last = start;
    } else {
      blocks.push({ start, end, last: start });
    }
  }

  const lines: CitedLine[] = [];
  for (const { start, end } of blocks) {
    let from = start;
    for (const match of text.slice(start, end).matchAll(/[.!?।]["'”’)\]]*\s+/gu)) {
      const next = start + match.index + match[0].length;
      const upTo = start + match.index + match[0].trimEnd().length;
      if (ABBREVIATION.test(text.slice(from, upTo))) continue;
      if (!/^["'“‘([]*[\p{Lu}\p{Lo}\p{Nd}]/u.test(text.slice(next, end))) continue;
      lines.push({ start: from, end: upTo });
      from = next;
    }
    lines.push({ start: from, end });
  }
  return lines;
}

// ------------------------------------------------------------------ which one

// Null when no line is clearly the one.
export function citedLine(requirement: string, text: string): CitedLine | null {
  const wanted = [...wordsOf(requirement)];
  const lines = linesOf(text).map((line) => ({
    line,
    has: wordsOf(text.slice(line.start, line.end)),
  }));
  // A word that stands in several lines says less about which of them it is.
  const weights = wanted.map(
    (word) => 1 / Math.max(1, lines.filter((l) => l.has.has(word)).length),
  );
  const all = weights.reduce((sum, weight) => sum + weight, 0);
  if (all === 0) return null;

  const scored = lines
    .map(({ line, has }) => ({
      line,
      words: wanted.filter((word) => has.has(word)).length,
      share: wanted.reduce((sum, word, at) => sum + (has.has(word) ? weights[at] : 0), 0) / all,
    }))
    .sort((a, b) => b.share - a.share);
  const [first, second] = scored;
  if (first === undefined || first.share < CLEARLY.share || first.words < CLEARLY.words)
    return null;
  if (second !== undefined && first.share - second.share < CLEARLY.lead) return null;
  return first.line;
}
