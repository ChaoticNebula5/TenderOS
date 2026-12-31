import type { RequirementResponse } from "../api/client";
import { finds, prefixesOf, readTyped } from "../requirementList/find";
import { groupOf } from "../requirementList/groups";
import { isLive, needsLook } from "./rowWords";

// Which requirements are offered to join one with, and in what order.
//
// Never one with a doubt on it, for a join would take the doubt away with it,
// and never one that somebody is still at work on. Of the rest, first those
// from a page the two share, then the nearest in the same group. What a person
// types is looked for in the whole bid: the tender and a corrigendum often say
// the same in two groups.

export const MOST_OFFERED = 5;

export type WhyNot = "aside" | "look" | "checking" | "unsaved";

// `isBusy`: TenderOS is checking it now, or it is being saved. `isUnsaved`:
// something was typed in it.
export function whyNotJoin(
  one: RequirementResponse,
  { isBusy, isUnsaved }: { isBusy: boolean; isUnsaved: boolean },
): WhyNot | null {
  if (!isLive(one)) return "aside";
  if (needsLook(one) || one.source_mark_reason != null) return "look";
  if (isBusy) return "checking";
  return isUnsaved ? "unsaved" : null;
}

// A page is one of a file. A Word or an Excel file has none, and there it is the
// piece of text both came from.
const placesOf = ({ citations = [] }: RequirementResponse) =>
  new Set(
    citations.map((place) =>
      place.page_num === null ? place.chunk_id : `${place.document_id} p. ${place.page_num}`,
    ),
  );

// `all`: every requirement of the bid, in its order, `one` among them. `free`:
// those that can be joined.
export function nearest(
  one: RequirementResponse,
  all: readonly RequirementResponse[],
  free: readonly RequirementResponse[],
): RequirementResponse[] {
  const at = new Map(all.map((each, index) => [each.id, index]));
  const from = at.get(one.id) ?? 0;
  const mine = placesOf(one);
  const sharesPage = (each: RequirementResponse) =>
    [...placesOf(each)].some((place) => mine.has(place));
  const isOfGroup = (each: RequirementResponse) => groupOf(each.category) === groupOf(one.category);
  const ranked = free
    .map((each) => ({
      each,
      rank: sharesPage(each) ? 0 : isOfGroup(each) ? 1 : 2,
      far: Math.abs((at.get(each.id) ?? 0) - from),
    }))
    .filter(({ rank }) => rank < 2);
  return ranked
    .sort((a, b) => a.rank - b.rank || a.far - b.far)
    .slice(0, MOST_OFFERED)
    .map(({ each }) => each);
}

export interface Offered {
  rows: readonly RequirementResponse[];
  // How many more fit what is typed.
  more: number;
  // There are others than the nearest, so there is something to find.
  hasOthers: boolean;
}

// What the form lists. Those in `kept` are in it whatever is typed: the chosen
// one, and the one that was chosen as the words were typed.
export function offered(
  one: RequirementResponse,
  all: readonly RequirementResponse[],
  free: readonly RequirementResponse[],
  typed: string,
  kept: readonly (string | null)[],
): Offered {
  const near = nearest(one, all, free);
  const query = readTyped(typed, prefixesOf(all));
  const found = query === null ? near : free.filter((each) => finds(query, each));
  const first = found.slice(0, MOST_OFFERED);
  const rows = [
    ...free.filter((each) => kept.includes(each.id) && !first.includes(each)),
    ...first,
  ];
  return {
    rows,
    more: found.filter((each) => !rows.includes(each)).length,
    hasOthers: free.length > near.length,
  };
}
