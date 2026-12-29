import { useState } from "react";

// The order of a list: what was there keeps its place, what has gone leaves,
// and what is new joins at the end. The first time, `first` puts them in order.
export function keepOrder<T>(
  before: readonly string[] | null,
  now: readonly T[],
  idOf: (one: T) => string,
  first: (one: T) => number,
): string[] {
  if (before === null) {
    // A stable sort: within one rank the api's own order stays.
    return [...now].sort((a, b) => first(a) - first(b)).map(idOf);
  }
  const ids = now.map(idOf);
  const here = new Set(ids);
  const kept = before.filter((id) => here.has(id));
  const known = new Set(kept);
  return [...kept, ...ids.filter((id) => !known.has(id))];
}

// The things of a list, in an order kept beside them.
export function inOrder<T>(
  order: readonly string[],
  now: readonly T[],
  idOf: (one: T) => string,
): T[] {
  const byId = new Map(now.map((one) => [idOf(one), one]));
  return order.flatMap((id) => {
    const one = byId.get(id);
    return one === undefined ? [] : [one];
  });
}

// A list that keeps still. It is put in order once, by `rank`, the first time
// it has something in it. After that what is there keeps its place whatever
// happens to it, what goes leaves, and what is new joins at the end, until the
// page is opened again.
//
// The order is a list of ids beside the things themselves, so a row that
// changes is drawn again where it was.
export function useStillOrder<T>(
  now: readonly T[],
  idOf: (one: T) => string,
  rank: (one: T) => number,
  // False while the list has not been read: an order made then would be kept.
  ready = true,
): T[] {
  const [kept, setKept] = useState<readonly string[]>([]);
  const next = ready ? keepOrder(kept.length === 0 ? null : kept, now, idOf, rank) : kept;
  if (next.length !== kept.length || next.some((id, at) => id !== kept[at])) setKept(next);
  return inOrder(next, now, idOf);
}
