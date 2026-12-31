// The rule of the search over a list of requirements: what a person typed, which
// requirements it finds, and which of their words to underline. It knows
// nothing of the page. find.test.ts holds the examples, the wrong ones too.
//
// A row can have a second text, `says`: on the Compliance page the reason of its
// answer. Words are looked for in both, each piece in either of them.
//
// What is typed is cut at spaces, and every piece has to match:
// - a page, "p. 17": a requirement with a place on exactly that page;
// - a code, "EXP-0" or "exp2", when its letters are ones this list uses;
// - anything else is words: each is the start of a word in the requirement.
//
// Letters and digits that touch are two words, so that "ISO9001", "ISO 9001"
// and "ISO-9001" are the same to it. A piece that is several words finds them
// only where they stand next to each other.

export interface Findable {
  display_code: string;
  requirement_text: string;
  citations?: readonly { page_num?: number | null }[];
  // Left out where the page has none.
  says?: string | null;
}

// Which of a row's two texts.
export type FoundText = "requirement" | "says";

// ------------------------------------------------------------ words

interface Word {
  // As it is compared. Empty for a money sign with no number after it.
  text: string;
  // The money sign before a number: "₹" of "₹48".
  sign: string | null;
  // Where it is in the text as it was written. `from` is the sign's place.
  from: number;
  start: number;
  end: number;
  // It stands next to the word before it.
  joined: boolean;
}

const QUOTE = /[‘’ʼ]/u;
// The joiners Hindi has inside a word, and a soft hyphen. Nobody sees them.
const UNSEEN = String.raw`\u00ad\u200b-\u200d\u2060`;
const DROPPED = new RegExp(`[${UNSEEN}',]`, "gu");

// The text as it is compared, with the place each character came from. One
// character at a time, because each needs its place; taken apart (NFKD) and not
// put together again, so that both ways to write a letter with a mark are the
// same. Upper case first, as in followWords.ts.
function plainly(raw: string): { text: string; from: number[]; to: number[] } {
  let text = "";
  const from: number[] = [];
  const to: number[] = [];
  let at = 0;
  for (const char of raw) {
    const next = at + char.length;
    const plain = QUOTE.test(char) ? "'" : char.normalize("NFKD").toUpperCase().toLowerCase();
    for (let unit = 0; unit < plain.length; unit += 1) {
      from.push(at);
      to.push(next);
    }
    text += plain;
    at = next;
  }
  return { text, from, to };
}

// Commas in a number of the text are its groups, "48,00,000" and "4,800,000",
// and not two numbers side by side, "clauses 10,15".
const GROUPED = String.raw`\p{N}{1,3}(?:,\p{N}{2,3})*,\p{N}{3}(?!\p{N})(?:\.\p{N}+)*`;
// While it is typed a number is not whole yet: "48,0".
const HALF_TYPED = String.raw`\p{N}+(?:,\p{N}+)+(?:\.\p{N}+)*`;
const NUMBER = String.raw`\p{N}+(?:\.\p{N}+)*`;
const LETTERS = String.raw`[\p{L}\p{M}](?:[\p{L}\p{M}${UNSEEN}]|'(?=\p{L}))*`;

const cutter = (withCommas: string) =>
  new RegExp(String.raw`(?:(\p{Sc})\s*)?(${withCommas}|${NUMBER})|(${LETTERS})|(\p{Sc})`, "gu");
const IN_TEXT = cutter(GROUPED);
const AS_TYPED = cutter(HALF_TYPED);

// Nothing between them but marks that touch both, "4.2(a)", or a space, or a
// dash, a slash or a colon with a space round it: "ISO : 9001".
const NEXT_TO = /^(?:\S*|\s+|\s?[\p{Pd}/:]\s?)$/u;

function wordsOf(raw: string, pattern: RegExp): Word[] {
  const { text, from, to } = plainly(raw);
  const found: Word[] = [];
  let before = 0;
  for (const match of text.matchAll(pattern)) {
    const [all, sign, number, letters, alone] = match;
    const end = match.index + all.length;
    const written = number ?? letters ?? alone;
    found.push({
      text: alone === undefined ? written.replace(DROPPED, "") : "",
      sign: sign ?? alone ?? null,
      from: from[match.index],
      start: from[end - written.length],
      end: to[end - 1],
      joined: found.length > 0 && NEXT_TO.test(text.slice(before, match.index)),
    });
    before = end;
  }
  return found;
}

// ------------------------------------------------------------ what was typed

export interface Phrase {
  // As it was typed, without the marks round it: "turnover".
  typed: string;
  // Two for "10,15": a number half typed, or two numbers.
  readings: readonly (readonly Word[])[];
}

export interface CodePiece {
  prefix: string;
  // As typed: "", "2" or "002".
  digits: string;
}

export interface Query {
  phrases: readonly Phrase[];
  codes: readonly CodePiece[];
  pages: readonly number[];
}

const PAGE = /(?<![\p{L}\p{M}\p{N}])(?:p\.?|page)\s*([0-9]{1,5})(?![\p{L}\p{N}]|[.,]\p{N})/giu;
const CODE = /^(\p{L}[\p{L}\p{N}]*?)(\p{Pd}?)([0-9]*)$/u;
const ROUND_IT = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}\p{Pd}]+$/gu;

function splitCode(code: string): CodePiece {
  const at = code.lastIndexOf("-");
  return at < 0
    ? { prefix: code.toUpperCase(), digits: "" }
    : { prefix: code.slice(0, at).toUpperCase(), digits: code.slice(at + 1) };
}

// The letters the codes of this list start with: "EXP".
export const prefixesOf = (all: readonly Findable[]): ReadonlySet<string> =>
  new Set(all.map((one) => splitCode(one.display_code).prefix));

function codeIn(piece: string, prefixes: ReadonlySet<string>): CodePiece | null {
  const match = CODE.exec(piece.replace(ROUND_IT, ""));
  if (match === null) return null;
  const [, letters, hyphen, digits] = match;
  // With neither it is a word: "sec", on the way to "security".
  if (hyphen === "" && digits === "") return null;
  const prefix = letters.toUpperCase();
  return prefixes.has(prefix) ? { prefix, digits } : null;
}

// Null when there is nothing to look for: a space, or a mark such as "%".
export function readTyped(typed: string, prefixes: ReadonlySet<string>): Query | null {
  const pages: number[] = [];
  const rest = typed.normalize("NFC").replace(PAGE, (_all, page: string) => {
    pages.push(Number(page));
    return " ";
  });
  const codes: CodePiece[] = [];
  const phrases: Phrase[] = [];
  // A sign belongs to the number after it: "₹ 48".
  for (const piece of rest.replace(/(\p{Sc})\s+(?=\p{N})/gu, "$1").split(/\s+/u)) {
    const code = codeIn(piece, prefixes);
    if (code !== null) {
      codes.push(code);
      continue;
    }
    const words = wordsOf(piece, AS_TYPED);
    if (words.length === 0) continue;
    const apart = wordsOf(piece, IN_TEXT);
    phrases.push({
      typed: piece.slice(words[0].from, words[words.length - 1].end),
      readings: apart.length === words.length ? [words] : [words, apart],
    });
  }
  return pages.length + codes.length + phrases.length === 0 ? null : { phrases, codes, pages };
}

// ------------------------------------------------------------ what it finds

export interface Run {
  start: number;
  end: number;
}

// A row is cut into words once, however many letters are typed. It is kept by the
// object: the page has another one when the row changes.
const cut: Readonly<Record<FoundText, WeakMap<Findable, readonly Word[]>>> = {
  requirement: new WeakMap(),
  says: new WeakMap(),
};
const NO_WORDS: readonly Word[] = [];

function wordsIn(one: Findable, text: FoundText): readonly Word[] {
  const raw = text === "requirement" ? one.requirement_text : one.says;
  if (raw == null) return NO_WORDS;
  let words = cut[text].get(one);
  if (words === undefined) {
    words = wordsOf(raw, IN_TEXT);
    cut[text].set(one, words);
  }
  return words;
}

// Every place where these words stand side by side. Only the last may be begun
// and not whole.
function placesOf(typed: readonly Word[], text: readonly Word[]): Run[] {
  const last = typed.length - 1;
  const fitsAt = (at: number) =>
    typed.every((each, n) => {
      const word = text[at + n];
      if (word === undefined || (n > 0 && !word.joined)) return false;
      if (each.sign !== null && each.sign !== word.sign) return false;
      return n === last ? word.text.startsWith(each.text) : word.text === each.text;
    });
  return text.flatMap((first, at) =>
    fitsAt(at)
      ? [{ start: typed[0].sign === null ? first.start : first.from, end: text[at + last].end }]
      : [],
  );
}

const placesIn = (phrase: Phrase, one: Findable, text: FoundText): Run[] =>
  phrase.readings.flatMap((words) => placesOf(words, wordsIn(one, text)));

// Digits typed without a zero in front are the number, as people say it: "EXP-2"
// is EXP-002, and EXP-020 and EXP-200 too, for more digits may follow. With a
// zero in front they are as the code is written.
function hasCode({ prefix, digits }: CodePiece, one: Findable): boolean {
  const code = splitCode(one.display_code);
  if (code.prefix !== prefix) return false;
  const number = digits.startsWith("0") ? code.digits : code.digits.replace(/^0+/, "");
  return number.startsWith(digits);
}

export function finds(query: Query, one: Findable): boolean {
  return (
    query.pages.every((page) => (one.citations ?? []).some((place) => place.page_num === page)) &&
    query.codes.every((code) => hasCode(code, one)) &&
    query.phrases.every(
      (phrase) =>
        placesIn(phrase, one, "requirement").length > 0 || placesIn(phrase, one, "says").length > 0,
    )
  );
}

// The words to underline, in order and never one over another. Each is whole
// and not only the letters that were typed, so no Hindi syllable is cut.
export function foundIn(query: Query, one: Findable, text: FoundText = "requirement"): Run[] {
  const runs: Run[] = [];
  const all = query.phrases.flatMap((phrase) => placesIn(phrase, one, text));
  for (const run of all.sort((a, b) => a.start - b.start)) {
    const before = runs[runs.length - 1];
    if (before !== undefined && run.start <= before.end) before.end = Math.max(before.end, run.end);
    else runs.push(run);
  }
  return runs;
}
