import { useState } from "react";
import { keepOrder } from "../hooks/useStillOrder";

// A list in sections that keeps still. It is put in order once: a row that is
// settled stays where it was, and in its section, though what put it there has
// changed. So the page never moves under a person's hand.
//
// hooks/useStillOrder.ts keeps one list still, and this one the sections as
// well. Which sections there are, and what they are called, is each page's own
// (requirements/sections.ts, compliance/sections.ts).

interface Row {
  id: string;
}

export interface Section<T> {
  key: string;
  rows: T[];
}

// Where each row was put, in the page's order.
export type Places = readonly { id: string; section: string }[];

export interface Sorting<T> {
  sectionOf: (one: T) => string;
  sectionRank: (section: string) => number;
  // Within a section, where that is not the api's own order.
  rankWithin?: (one: T) => number;
}

export function placeRows<T extends Row>(
  before: Places | null,
  all: readonly T[],
  { sectionOf, sectionRank, rankWithin = () => 0 }: Sorting<T>,
): Places {
  const placed = new Map(before?.map(({ id, section }) => [id, section]));
  const byId = new Map(all.map((one) => [one.id, one]));
  const rank = (one: T) => sectionRank(sectionOf(one)) * 100 + rankWithin(one);
  return keepOrder(before?.map(({ id }) => id) ?? null, all, (one) => one.id, rank).map((id) => ({
    id,
    section: placed.get(id) ?? sectionOf(byId.get(id)!),
  }));
}

export function sectionsOf<T extends Row>(
  places: Places,
  all: readonly T[],
  sectionRank: Sorting<T>["sectionRank"],
): Section<T>[] {
  const byId = new Map(all.map((one) => [one.id, one]));
  const sections = new Map<string, T[]>();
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

// The places, kept from one drawing of the page to the next. `of` is another
// value when the list is another list, and its order is made again: a run has
// read the tender. `place` gets null then.
export function useStillPlaces(of: string, place: (before: Places | null) => Places): Places {
  const [kept, setKept] = useState<{ of: string; places: Places } | null>(null);
  const before = kept?.of === of ? kept.places : null;
  // An empty list has no order to keep.
  const places = place(before?.length === 0 ? null : before);
  if (
    kept?.of !== of ||
    places.length !== kept.places.length ||
    places.some(({ id }, at) => id !== kept.places[at].id)
  ) {
    setKept({ of, places });
  }
  return places;
}

// The sections with only these rows; one left with none goes.
export const narrowed = <T>(
  sections: readonly Section<T>[],
  isShown: (one: T) => boolean,
): Section<T>[] =>
  sections
    .map(({ key, rows }) => ({ key, rows: rows.filter(isShown) }))
    .filter(({ rows }) => rows.length > 0);
