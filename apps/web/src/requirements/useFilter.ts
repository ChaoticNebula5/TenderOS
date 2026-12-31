import type { RequirementResponse } from "../api/client";
import type { Chip } from "../components/ui/Chips";
import { useStillFilter } from "../requirementList/useStillFilter";
import type { StillFilter } from "../requirementList/useStillFilter";
import type { RowMode } from "./rowWords";
import { isLive, isMarked, needsLook } from "./rowWords";

// The Requirements page's chips: which rows each of them shows. That the list
// keeps still under one is requirementList/useStillFilter.ts: a row that is
// settled, made optional or set aside stays until another chip is pressed, and
// its "Bring it back" does not leave with it.
//
// While something is typed in the search (requirementList/useFind.ts) each chip
// counts what is found under it, and one with nothing found stays: where there
// is none is an answer too.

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

export function useFilter(
  all: readonly RequirementResponse[],
  mode: RowMode,
): StillFilter<RequirementResponse, Filter> {
  const chips = chipsOf(all, mode);
  return useStillFilter<RequirementResponse, Filter>(all, {
    everything: "all",
    isThere: (chip) => chips.some(({ value }) => value === chip),
    matches: (chip, one) => MATCHES[chip](one),
  });
}
