import { useState } from "react";
import { narrowed } from "./stillSections";
import type { Section } from "./stillSections";

// Which chip is chosen over the list, and the rows it leaves.
//
// Under a chip the list keeps still too. A row that is settled, or changed so
// that it no longer matches, stays until another chip is pressed: it matched as
// this one was chosen, and what was just done to it must not leave with it. One
// that comes to match later joins. A chip that runs empty goes, and the list
// shows all again.
//
// Which chips there are is each page's own (requirements/useFilter.ts,
// compliance/answers.ts).

export interface StillFilter<T, Chip extends string> {
  value: Chip;
  choose: (value: Chip) => void;
  // These stay until another chip is pressed: a person has just made them.
  keep: (ids: readonly string[]) => void;
  shownOf: (sections: readonly Section<T>[]) => Section<T>[];
}

export function useStillFilter<T extends { id: string }, Chip extends string>(
  all: readonly T[],
  {
    everything,
    isThere,
    matches,
  }: {
    // The chip under which every row stands.
    everything: Chip;
    isThere: (chip: Chip) => boolean;
    matches: (chip: Chip, one: T) => boolean;
  },
): StillFilter<T, Chip> {
  const [chosen, setChosen] = useState<{ value: Chip; ids: ReadonlySet<string> }>({
    value: everything,
    ids: new Set(),
  });
  if (!isThere(chosen.value)) setChosen({ value: everything, ids: new Set() });
  const { value, ids } = chosen;
  return {
    value,
    choose: (next) =>
      setChosen({
        value: next,
        ids: new Set(all.filter((one) => matches(next, one)).map((one) => one.id)),
      }),
    keep: (more) => setChosen((now) => ({ ...now, ids: new Set([...now.ids, ...more]) })),
    shownOf: (sections) =>
      value === everything
        ? [...sections]
        : narrowed(sections, (one) => ids.has(one.id) || matches(value, one)),
  };
}
