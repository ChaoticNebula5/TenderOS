import { useState } from "react";
import { inOrder, keepOrder } from "./versions";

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
