import { useState } from "react";
import type { RequirementResponse } from "../api/client";
import type { Chip } from "../components/ui/Chips";
import type { RowMode } from "./rowWords";
import { isLive, isMarked, needsLook } from "./rowWords";
import type { Section } from "./sections";

// The chips over the list: which rows it shows.
//
// Under a chip the list keeps still too. A row that is settled, made optional
// or set aside stays until another chip is pressed: it matched as this one was
// chosen, and its "Bring it back" must not leave with it. One that comes to
// match later joins. A chip that runs empty goes, and the list shows all again.
//
// While something is typed in the search (useFind.ts) each chip counts what is
// found under it, and one with nothing found stays: where there is none is an
// answer too.

export type Filter = "all" | "look" | "mandatory" | "optional" | "aside";

const MATCHES: Readonly<Record<Filter, (one: RequirementResponse) => boolean>> = {
  // Everything stands under All, those set aside in a group of their own. It
  // counts the live ones, as the title does.
  all: isLive,
  look: needsLook,
  mandatory: (one) => isLive(one) && one.mandatory,
  optional: (one) => isLive(one) && !one.mandatory,
  aside: (one) => !isLive(one),
};

export type Counts = Readonly<Record<Filter, number>>;

export function countsUnder(all: readonly RequirementResponse[], mode: RowMode): Counts {
  const count = (filter: Filter) => all.filter(MATCHES[filter]).length;
  // While TenderOS reads, and once nobody can look any more, none asks for it.
  const asks = mode === "change" || mode === "look";
  return {
    all: count("all"),
    look: asks ? count("look") : 0,
    mandatory: count("mandatory"),
    optional: count("optional"),
    aside: count("aside"),
  };
}

// Every one that needs a look needs it because of what became of its file.
export const isAgain = (all: readonly RequirementResponse[]) =>
  all.filter(needsLook).every(isMarked);

// `found`: what the search leaves; all of them when nothing is typed.
export function chipsOf(
  all: readonly RequirementResponse[],
  mode: RowMode,
  found: readonly RequirementResponse[] = all,
): Chip<Filter>[] {
  const own = countsUnder(all, mode);
  const counts = countsUnder(found, mode);
  const chips: Chip<Filter>[] = [
    { value: "all", label: "All" },
    { value: "look", label: isAgain(all) ? "Look again" : "Need a look" },
    { value: "mandatory", label: "Mandatory" },
    { value: "optional", label: "Optional" },
    { value: "aside", label: "Set aside" },
  ];
  return chips
    .filter(({ value }) => value === "all" || own[value] !== 0)
    .map((chip) => ({ ...chip, count: counts[chip.value] }));
}

interface FilterNow {
  value: Filter;
  choose: (value: Filter) => void;
  // These stay until another chip is pressed: a person has just made them.
  keep: (ids: readonly string[]) => void;
  shownOf: (sections: readonly Section[]) => Section[];
}

export function useFilter(all: readonly RequirementResponse[], mode: RowMode): FilterNow {
  const [chosen, setChosen] = useState<{ value: Filter; ids: ReadonlySet<string> }>({
    value: "all",
    ids: new Set(),
  });
  if (!chipsOf(all, mode).some(({ value }) => value === chosen.value)) {
    setChosen({ value: "all", ids: new Set() });
  }
  const { value, ids } = chosen;
  return {
    value,
    choose: (next) =>
      setChosen({
        value: next,
        ids: new Set(all.filter(MATCHES[next]).map((one) => one.id)),
      }),
    keep: (more) => setChosen((now) => ({ ...now, ids: new Set([...now.ids, ...more]) })),
    shownOf: (sections) =>
      value === "all"
        ? [...sections]
        : narrowed(sections, (one) => ids.has(one.id) || MATCHES[value](one)),
  };
}

// The sections with only these rows; one left with none goes.
export const narrowed = (
  sections: readonly Section[],
  isShown: (one: RequirementResponse) => boolean,
): Section[] =>
  sections
    .map(({ key, rows }) => ({ key, rows: rows.filter(isShown) }))
    .filter(({ rows }) => rows.length > 0);
