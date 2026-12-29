import { capital, countWord } from "../home/homeWords";
import type { Findable, Query } from "./find";
import type { Filter } from "./useFilter";

// What the search on the Requirements page says: the line under the box, and
// the heading in the list's place when nothing is found. find.ts knows what was
// found, and FindRow.tsx draws this.

// `cut`: what a person typed. It gives way with an ellipsis where the line is
// too long; the numbers and the way out never do.
export type LinePart = string | { b: string } | { cut: string };

export const linePlain = (parts: readonly LinePart[]): string =>
  parts.map((part) => (typeof part === "string" ? part : "b" in part ? part.b : part.cut)).join("");

// A chip that has more than this one, and the words for going there.
export interface Way {
  words: string;
  to: Filter;
}

export interface FoundFacts {
  query: Query;
  filter: Filter;
  // The chip says "Look again" and not "Need a look".
  again: boolean;
  // How many the chip has when nothing is typed.
  of: number;
  // How many are found under each.
  found: Readonly<Record<Filter, number>>;
}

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

const THE_ONLY = (filter: Filter, again: boolean): string =>
  ({
    all: "1 of 1",
    look: again ? "The one to look at again" : "The one that needs a look",
    mandatory: "The only mandatory one",
    optional: "The only optional one",
    aside: "The one set aside",
  })[filter];

function whom(filter: Filter, again: boolean, count: number, of: number): string {
  switch (filter) {
    case "all":
      return `${count} of ${of}`;
    case "look":
      return `${count} of the ${of} ${again ? "to look at again" : "that need a look"}`;
    case "mandatory":
    case "optional":
      return `${count} of ${of} ${filter} ones`;
    case "aside":
      return `${count} of the ${of} set aside`;
  }
}

// "5 of 168 mandatory ones say “turnover”."
export function foundLine({ query, filter, again, of, found }: FoundFacts): LinePart[] {
  const count = found[filter];
  if (of === 1 && (filter !== "all" || count === 1)) {
    return [{ b: THE_ONLY(filter, again) }, " ", ...does(query, count === 1 ? "one" : "not"), "."];
  }
  return [
    { b: whom(filter, again, count, of) },
    " ",
    ...does(query, count === 1 ? "one" : "many"),
    ".",
  ];
}

// Where more of them are. Under All there is no such place: those set aside
// stand there too, in their own group.
export function wayOut({ filter, found }: FoundFacts): Way | null {
  if (filter === "all") return null;
  if (found.all > found[filter]) {
    return { words: found.all === 1 ? "See it" : `See all ${found.all}`, to: "all" };
  }
  if (filter === "aside" || found[filter] > 0 || found.aside === 0) return null;
  return {
    words: found.aside === 1 ? "See the one set aside" : `See the ${found.aside} set aside`,
    to: "aside",
  };
}

// ------------------------------------------------------------ nothing found

export interface NothingFound {
  heading: string;
  under: string;
  way: Way | null;
}

const LONGEST_QUOTE = 60;
function quoted(typed: string): string {
  const words = [...typed.trim().replace(/\s+/g, " ")];
  return words.length <= LONGEST_QUOTE
    ? words.join("")
    : `${words.slice(0, LONGEST_QUOTE).join("").trimEnd()}...`;
}

function nothingAtAll(query: Query, typed: string): Omit<NothingFound, "way"> {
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

const NONE = (filter: Filter, again: boolean): string =>
  ({
    all: "No requirement",
    look: again ? "None to look at again" : "None that need a look",
    mandatory: "No mandatory one",
    optional: "No optional one",
    aside: "None set aside",
  })[filter];

export function nothingFound(facts: FoundFacts, typed: string): NothingFound {
  const { query, filter, again, of } = facts;
  const way = wayOut(facts);
  if (way === null) return { ...nothingAtAll(query, typed), way };
  const count = facts.found[way.to];
  const some = capital(countWord(count));
  const where = way.to === "all" ? "in the full list" : "of those set aside";
  return {
    heading: linePlain(
      of === 1
        ? foundLine(facts)
        : [
            `${NONE(filter, again)} `,
            ...does(query, filter === "look" && !again ? "many" : "one"),
            ".",
          ],
    ),
    under: `${some} ${where} ${count === 1 ? "does" : "do"}.`,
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
