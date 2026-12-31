import { useMemo, useState } from "react";
import { finds, prefixesOf, readTyped } from "./find";
import type { Findable, Query } from "./find";

// What is typed in the search over a list of requirements, and which rows it
// leaves on the page. The rule itself is find.ts; where the page stands after
// each letter is useListPlace.ts.
//
// As under a chip (useStillFilter.ts) the list keeps still. What was found as the
// words were typed stays until they are typed differently, so a requirement a
// person corrects does not vanish as it is saved. So does a row that is being
// saved while they type: it goes with the next letter after that.

// A shorter list is read faster than it is searched. Those set aside count.
export const FIND_FROM_MORE_THAN = 60;

export interface Find<T> {
  // Whether this list has a search. Decided as its order is made, so it does
  // not come or go under a person's hands.
  isThere: boolean;
  typed: string;
  // Null while nothing is typed that can be looked for.
  query: Query | null;
  // Whether there is something to look for in this.
  reads: (typed: string) => boolean;
  // `held`: the rows that stay whatever is typed.
  type: (typed: string, held?: readonly string[]) => void;
  // These stay until something else is typed, though they may not match: a
  // person has just made them.
  keep: (ids: readonly string[]) => void;
  matches: (one: T) => boolean;
  // It matches, or it stays.
  isShown: (one: T) => boolean;
}

interface Typed {
  words: string;
  // The rows on the page as they were typed.
  ids: ReadonlySet<string>;
}
const NOTHING: Typed = { words: "", ids: new Set() };

export function useFind<T extends Findable & { id: string }>(
  all: readonly T[],
  // Another number when the list is another list.
  made: number,
): Find<T> {
  const [list, setList] = useState({ of: made, isLong: all.length > FIND_FROM_MORE_THAN });
  const [typed, setTyped] = useState<Typed>(NOTHING);
  if (list.of !== made) {
    const isLong = all.length > FIND_FROM_MORE_THAN;
    setList({ of: made, isLong });
    if (!isLong) setTyped(NOTHING);
  }

  const prefixes = useMemo(() => prefixesOf(all), [all]);
  const query = useMemo(
    () => (list.isLong ? readTyped(typed.words, prefixes) : null),
    [list.isLong, typed.words, prefixes],
  );
  const found = useMemo(
    () => (query === null ? null : new Set(all.filter((one) => finds(query, one)))),
    [all, query],
  );

  return {
    isThere: list.isLong,
    typed: typed.words,
    query,
    reads: (words) => readTyped(words, prefixes) !== null,
    type: (words, held = []) => {
      const next = readTyped(words, prefixes);
      const ids =
        next === null
          ? held
          : [...held, ...all.filter((one) => finds(next, one)).map((one) => one.id)];
      setTyped({ words, ids: new Set(ids) });
    },
    keep: (ids) => setTyped((now) => ({ ...now, ids: new Set([...now.ids, ...ids]) })),
    matches: (one) => found === null || found.has(one),
    isShown: (one) => found === null || found.has(one) || typed.ids.has(one.id),
  };
}
