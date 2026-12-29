import { useState } from "react";
import type { RequirementResponse } from "../api/client";
import { keepOrder } from "../hooks/useStillOrder";
import { groupName, groupOf, groupRank, isLive, isMarked, needsLook } from "./rowWords";

// The list in its sections: those that need a look, then the groups, then those
// set aside. It is put in order once and keeps still: a row that is settled
// stays where it was, with what was done in its state, so the page never moves
// under a person's hand.
//
// hooks/useStillOrder.ts keeps one list still. Here a row also stays in its
// section, though what put it there has changed.

export interface Section {
  // "look", "aside", or the category of a group.
  key: string;
  rows: RequirementResponse[];
}

// Where each row was put, in the page's order.
export type Places = readonly { id: string; section: string }[];

const LOOK = "look";
export const ASIDE = "aside";

const sectionOf = (one: RequirementResponse, lookFirst: boolean): string =>
  !isLive(one) ? ASIDE : lookFirst && needsLook(one) ? LOOK : groupOf(one.category);

const sectionRank = (section: string): number =>
  section === LOOK ? -1 : section === ASIDE ? 100 : groupRank(section);

// The new part of a split, with the one it was cut from.
export type PartOf = ReadonlyMap<string, string>;
const NO_PARTS: PartOf = new Map();

export function placeRows(
  before: Places | null,
  all: readonly RequirementResponse[],
  lookFirst: boolean,
  partOf: PartOf = NO_PARTS,
): Places {
  const places = placeAll(before, all, lookFirst);
  // As the order is made a new part is a row like any other.
  return before === null ? places : partsUnder(before, places, partOf);
}

// New parts stand right under the one they were cut from, in its section,
// whatever put it there. Any other new row stays last.
function partsUnder(before: Places, places: Places, partOf: PartOf): Places {
  const known = new Set(before.map(({ id }) => id));
  const here = new Set(places.map(({ id }) => id));
  const isNewPart = ({ id }: Places[number]) => {
    const first = partOf.get(id);
    return !known.has(id) && first !== undefined && known.has(first) && here.has(first);
  };
  if (!places.some(isNewPart)) return places;
  const parts = places.filter(isNewPart);
  return places
    .filter((place) => !isNewPart(place))
    .flatMap((place) => [
      place,
      ...parts
        .filter(({ id }) => partOf.get(id) === place.id)
        .map(({ id }) => ({ id, section: place.section })),
    ]);
}

function placeAll(
  before: Places | null,
  all: readonly RequirementResponse[],
  lookFirst: boolean,
): Places {
  const placed = new Map(before?.map(({ id, section }) => [id, section]));
  const byId = new Map(all.map((one) => [one.id, one]));
  // Within "Look at these first", in the order of the groups they are from.
  const rank = (one: RequirementResponse) =>
    sectionRank(sectionOf(one, lookFirst)) * 100 + groupRank(one.category);
  return keepOrder(before?.map(({ id }) => id) ?? null, all, (one) => one.id, rank).map((id) => ({
    id,
    section: placed.get(id) ?? sectionOf(byId.get(id)!, lookFirst),
  }));
}

export function sectionsOf(places: Places, all: readonly RequirementResponse[]): Section[] {
  const byId = new Map(all.map((one) => [one.id, one]));
  const sections = new Map<string, RequirementResponse[]>();
  for (const { id, section } of places) {
    const one = byId.get(id);
    if (one === undefined) continue;
    const rows = sections.get(section);
    if (rows === undefined) sections.set(section, [one]);
    else rows.push(one);
  }
  return [...sections]
    .map(([key, rows]) => ({ key, rows }))
    .sort((a, b) => sectionRank(a.key) - sectionRank(b.key));
}

// `made` is another value when the list is another list, and its order is made
// again: a run has read the tender (useRequirementsPage.ts, `order`).
export function useSections(
  all: readonly RequirementResponse[],
  { lookFirst, made, partOf }: { lookFirst: boolean; made: number; partOf?: PartOf },
): Section[] {
  const [kept, setKept] = useState<{ of: string; places: Places } | null>(null);
  const of = `${made} ${lookFirst}`;
  const before = kept?.of === of ? kept.places : null;
  // An empty list has no order to keep.
  const places = placeRows(before?.length === 0 ? null : before, all, lookFirst, partOf);
  if (
    kept?.of !== of ||
    places.length !== kept.places.length ||
    places.some(({ id }, at) => id !== kept.places[at].id)
  ) {
    setKept({ of, places });
  }
  return sectionsOf(places, all);
}

// ------------------------------------------------------------ their headings

export function sectionTitle(
  { key, rows }: Section,
  // `open`: the review still waits. `myId`: who is reading.
  { open, myId }: { open: boolean; myId: string | null },
): string {
  if (key === ASIDE) return "Set aside";
  if (key !== LOOK) return groupName(key);
  const one = rows.length === 1;
  const left = rows.filter(needsLook);
  if (left.length === 0) {
    const byMe = myId !== null && rows.every((row) => row.last_review?.user_id === myId);
    if (byMe) return one ? "You settled this one" : "You settled these";
    return one ? "This one is settled" : "These are settled";
  }
  // Their file changed, so it is asked after the review too.
  if (left.every(isMarked)) return one ? "Look at this one again" : "Look at these again";
  if (!open) return one ? "This one still needs a look" : "These still need a look";
  return one ? "Look at this one first" : "Look at these first";
}
