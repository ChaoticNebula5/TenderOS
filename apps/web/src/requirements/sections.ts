import type { RequirementResponse } from "../api/client";
import { groupName, groupOf, groupRank } from "../requirementList/groups";
import {
  placeRows as placeAll,
  sectionsOf,
  useStillPlaces,
} from "../requirementList/stillSections";
import type { Places, Section as SectionOf } from "../requirementList/stillSections";
import { isLive, isMarked, needsLook } from "./rowWords";

// The list in its sections: those that need a look, then the groups, then those
// set aside. It is put in order once and keeps still, a settled row in its
// section too (requirementList/stillSections.ts). What is this page's own is
// which section a row starts in, what the sections are called, and where the new
// part of a split goes.

// "look", "aside", or the category of a group.
export type Section = SectionOf<RequirementResponse>;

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
  const places = placeAll(before, all, {
    sectionOf: (one) => sectionOf(one, lookFirst),
    sectionRank,
    // Within "Look at these first", in the order of the groups they are from.
    rankWithin: (one) => groupRank(one.category),
  });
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

// `made` is another value when the list is another list, and its order is made
// again: a run has read the tender (useRequirementsPage.ts, `order`).
export function useSections(
  all: readonly RequirementResponse[],
  { lookFirst, made, partOf }: { lookFirst: boolean; made: number; partOf?: PartOf },
): Section[] {
  const places = useStillPlaces(`${made} ${lookFirst}`, (before) =>
    placeRows(before, all, lookFirst, partOf),
  );
  return sectionsOf(places, all, sectionRank);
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
