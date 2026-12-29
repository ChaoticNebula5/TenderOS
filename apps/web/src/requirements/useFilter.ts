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

export function chipsOf(all: readonly RequirementResponse[], mode: RowMode): Chip<Filter>[] {
  const count = (filter: Filter) => all.filter(MATCHES[filter]).length;
  const look = all.filter(needsLook);
  // While TenderOS reads, and once nobody can look any more, none asks for it.
  const asks = mode === "change" || mode === "look";
  const chips: Chip<Filter>[] = [
    { value: "all", label: "All", count: count("all") },
    {
      value: "look",
      label: look.every(isMarked) ? "Look again" : "Need a look",
      count: asks ? look.length : 0,
    },
    { value: "mandatory", label: "Mandatory", count: count("mandatory") },
    { value: "optional", label: "Optional", count: count("optional") },
    { value: "aside", label: "Set aside", count: count("aside") },
  ];
  return chips.filter(({ value, count }) => value === "all" || count !== 0);
}

interface FilterNow {
  chips: Chip<Filter>[];
  value: Filter;
  choose: (value: Filter) => void;
  shownOf: (sections: readonly Section[]) => Section[];
}

export function useFilter(all: readonly RequirementResponse[], mode: RowMode): FilterNow {
  const [chosen, setChosen] = useState<{ value: Filter; ids: ReadonlySet<string> }>({
    value: "all",
    ids: new Set(),
  });
  const chips = chipsOf(all, mode);
  if (!chips.some(({ value }) => value === chosen.value)) {
    setChosen({ value: "all", ids: new Set() });
  }
  const { value, ids } = chosen;
  return {
    chips,
    value,
    choose: (next) =>
      setChosen({
        value: next,
        ids: new Set(all.filter(MATCHES[next]).map((one) => one.id)),
      }),
    shownOf: (sections) =>
      value === "all"
        ? [...sections]
        : sections
            .map(({ key, rows }) => ({
              key,
              rows: rows.filter((one) => ids.has(one.id) || MATCHES[value](one)),
            }))
            .filter(({ rows }) => rows.length > 0),
  };
}
