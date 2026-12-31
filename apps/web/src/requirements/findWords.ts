import * as shared from "../requirementList/findWords";
import type { ChipWords, Found, LinePart, Way } from "../requirementList/findWords";
import type { Filter } from "./useFilter";

// What the search says under each chip of the Requirements page, and where it
// sends a person when a chip has nothing: to All, or to those set aside. How a
// line is built is shared with the Compliance page (requirementList/findWords.ts).

export { clearedWords, hintWords, linePlain } from "../requirementList/findWords";

export interface FoundFacts extends Found<Filter> {
  // The chip says "Look again" and not "Need a look".
  again: boolean;
}

const kind = (which: "mandatory" | "optional"): ChipWords => ({
  only: `The only ${which} one`,
  some: (count, of) => `${count} of ${of} ${which} ones`,
  none: `No ${which} one`,
});

const LOOK: ChipWords = {
  only: "The one that needs a look",
  some: (count, of) => `${count} of the ${of} that need a look`,
  none: "None that need a look",
  noneAreMany: true,
};
const LOOK_AGAIN: ChipWords = {
  only: "The one to look at again",
  some: (count, of) => `${count} of the ${of} to look at again`,
  none: "None to look at again",
};

const WORDS: Readonly<Record<Exclude<Filter, "look">, ChipWords>> = {
  all: shared.ALL_WORDS,
  mandatory: kind("mandatory"),
  optional: kind("optional"),
  aside: {
    only: "The one set aside",
    some: (count, of) => `${count} of the ${of} set aside`,
    none: "None set aside",
  },
};

const wordsOf = ({ filter, again }: FoundFacts): ChipWords =>
  filter === "look" ? (again ? LOOK_AGAIN : LOOK) : WORDS[filter];

export const foundLine = (facts: FoundFacts): LinePart[] => shared.foundLine(facts, wordsOf(facts));

// Where more of them are. Under All there is no such place: those set aside
// stand there too, in their own group.
export function wayOut(facts: FoundFacts): Way<Filter> | null {
  const { filter, found } = facts;
  const toAll = shared.wayToAll(facts);
  if (toAll !== null || filter === "all") return toAll;
  if (filter === "aside" || found[filter] > 0 || found.aside === 0) return null;
  return {
    words: found.aside === 1 ? "See the one set aside" : `See the ${found.aside} set aside`,
    to: "aside",
  };
}

export function nothingFound(facts: FoundFacts, typed: string): shared.NothingFound<Filter> {
  const way = wayOut(facts);
  const where = way?.to === "all" ? "in the full list" : "of those set aside";
  return shared.nothingFound(facts, wordsOf(facts), typed, way, where);
}
