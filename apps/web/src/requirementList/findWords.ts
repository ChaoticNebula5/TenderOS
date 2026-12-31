import { capital, countWord } from "../home/homeWords";
import type { Findable, Query } from "./find";

// What the search over a list of requirements says: the line under the box, and
// the heading in the list's place when nothing is found. find.ts knows what was
// found, and FindRow.tsx draws this.
//
// The chips are each page's own, so a page gives the words for the one that is
// chosen (requirements/findWords.ts, compliance/findWords.ts). What was typed is
// said the same way on both.

// `cut`: what a person typed. It gives way with an ellipsis where the line is
// too long; the numbers and the way out never do.
export type LinePart = string | { b: string } | { cut: string };

export const linePlain = (parts: readonly LinePart[]): string =>
  parts.map((part) => (typeof part === "string" ? part : "b" in part ? part.b : part.cut)).join("");

// A chip that has more than this one, and the words for going there.
export interface Way<Chip extends string> {
  words: string;
  to: Chip;
}

// What is said of the rows under one chip.
export interface ChipWords {
  // There is one row under it: "The only mandatory one".
  only: string;
  // "5 of 168 mandatory ones".
  some: (count: number, of: number) => string;
  // "No mandatory one".
  none: string;
  // Its verb goes with several: "None that need a look say".
  noneAreMany?: true;
}

export interface Found<Chip extends string> {
  query: Query;
  filter: Chip;
  // How many the chip has when nothing is typed.
  of: number;
  // How many are found under each.
  found: Readonly<Record<Chip, number>>;
}

export const ALL_WORDS: ChipWords = {
  only: "1 of 1",
  some: (count, of) => `${count} of ${of}`,
  none: "No requirement",
};

// ------------------------------------------------------------ what was typed

// "one": it says. "many": they say. "not": the only one does not say.
type Manner = "one" | "many" | "not";

const verb = (manner: Manner, many: string, one: string) =>
  ({ many: `${many} `, one: `${one} `, not: `does not ${many} ` })[manner];

const isOnly = ({ phrases, codes, pages }: Query, kind: "phrases" | "codes" | "pages") =>
  ({ phrases, codes, pages })[kind].length === phrases.length + codes.length + pages.length;

const codeOf = ({ codes: [{ prefix, digits }] }: Query) => `${prefix}-${digits}`;

function does(query: Query, manner: Manner): LinePart[] {
  const { phrases, codes, pages } = query;
  if (isOnly(query, "pages") && pages.length === 1) {
    return [`${verb(manner, "come", "comes")}from p. ${pages[0]}`];
  }
  if (isOnly(query, "codes") && codes.length === 1) {
    return [`${verb(manner, "have", "has")}a code like ${codeOf(query)}`];
  }
  if (isOnly(query, "phrases") && phrases.length <= 2) {
    const [first, second] = phrases;
    const say = verb(manner, "say", "says");
    if (second === undefined) return [`${say}“`, { cut: first.typed }, "”"];
    if (manner === "not") return [`${say}both`];
    // One by one: they may stand apart.
    return [`${say}“`, { cut: first.typed }, "” and “", { cut: second.typed }, "”"];
  }
  if (manner === "not") return ["does not match"];
  return [`${verb(manner, "match", "matches")}what you typed`];
}

// ------------------------------------------------------------ the line

// "5 of 168 mandatory ones say “turnover”."
export function foundLine<Chip extends string>(
  { query, filter, of, found }: Found<Chip>,
  words: ChipWords,
): LinePart[] {
  const count = found[filter];
  if (of === 1 && (filter !== "all" || count === 1)) {
    return [{ b: words.only }, " ", ...does(query, count === 1 ? "one" : "not"), "."];
  }
  return [{ b: words.some(count, of) }, " ", ...does(query, count === 1 ? "one" : "many"), "."];
}

// More of them stand under All. Null under All itself.
export function wayToAll<Chip extends string>({
  filter,
  found,
}: Pick<Found<Chip | "all">, "filter" | "found">): Way<"all"> | null {
  if (filter === "all" || found.all <= found[filter]) return null;
  return { words: found.all === 1 ? "See it" : `See all ${found.all}`, to: "all" };
}

// ------------------------------------------------------------ nothing found

export interface NothingFound<Chip extends string> {
  heading: string;
  under: string;
  way: Way<Chip> | null;
}

const LONGEST_QUOTE = 60;
function quoted(typed: string): string {
  const words = [...typed.trim().replace(/\s+/g, " ")];
  return words.length <= LONGEST_QUOTE
    ? words.join("")
    : `${words.slice(0, LONGEST_QUOTE).join("").trimEnd()}...`;
}

function nothingAtAll(query: Query, typed: string): Omit<NothingFound<never>, "way"> {
  const { codes, pages } = query;
  if (isOnly(query, "phrases")) {
    return {
      heading: `No requirement says “${quoted(typed)}”.`,
      under:
        "The search looks for the words as the list has them, not for what they mean. Try another word, or a shorter one.",
    };
  }
  if (isOnly(query, "pages") && pages.length === 1) {
    return {
      heading: `No requirement came from p. ${pages[0]}.`,
      under: "Try another page, or a word.",
    };
  }
  if (isOnly(query, "codes") && codes.length === 1) {
    return {
      heading: `No requirement has a code like ${codeOf(query)}.`,
      under: "Try a word from it, or its page.",
    };
  }
  return { heading: `Nothing matches “${quoted(typed)}”.`, under: "Try fewer words." };
}

export function nothingFound<Chip extends string>(
  facts: Found<Chip>,
  words: ChipWords,
  typed: string,
  // Where there are some, and what that place is called: "in the full list".
  way: Way<Chip> | null,
  where: string,
): NothingFound<Chip> {
  const { query, of } = facts;
  if (way === null) return { ...nothingAtAll(query, typed), way };
  const count = facts.found[way.to];
  return {
    heading: linePlain(
      of === 1
        ? foundLine(facts, words)
        : [`${words.none} `, ...does(query, words.noneAreMany ? "many" : "one"), "."],
    ),
    under: `${capital(countWord(count))} ${where} ${count === 1 ? "does" : "do"}.`,
    way,
  };
}

// ------------------------------------------------------------ with nothing typed

// "Words, a code like EXP-002 or a page like p. 17.": both of this bid's own
// list, so what it names is always found.
export function hintWords(all: readonly Findable[]): string {
  const pageOf = (one: Findable) =>
    (one.citations ?? []).find((place) => place.page_num != null)?.page_num;
  const paged = all.find((one) => pageOf(one) !== undefined);
  if (paged === undefined) return `Words, or a code like ${all[0].display_code}.`;
  return `Words, a code like ${paged.display_code} or a page like p. ${pageOf(paged)}.`;
}

export const clearedWords = (live: number): string =>
  `The search is cleared. ${live} ${live === 1 ? "requirement" : "requirements"}.`;
