import { useLayoutEffect, useRef, useState } from "react";
import type { HeldStill } from "../hooks/useHeldStill";

// Which row of the list is open: one at a time.
//
// As the page opens it is the first a person has to look at, and so again when
// it is another list. From then on it is held: once that row is settled another
// is the first, and it does not open by itself. A row the search has taken off
// the page is still the one, and is there again when the search is cleared.
//
// The second press of a double click must not answer a row that opened between
// the two (`still`, hooks/useHeldStill.ts). One they opened themselves is ready
// at once.

interface OpenRowFacts {
  // The rows on the page now, in its order.
  rows: readonly { id: string }[];
  // The one that opens by itself.
  first: { id: string } | undefined;
  // Another number when the list is another list.
  order: number;
  // None opens by itself while they search: that would be a request for each
  // letter.
  isFinding: boolean;
  // It stays open though the list is another one: its form is.
  stays: (id: string) => boolean;
  still: HeldStill;
  onOpen: (id: string | null) => void;
}

export interface OpenRow {
  // The row that is open and on the page.
  openId: string | null;
  // As the page itself opens it, after something was done.
  open: (id: string | null) => void;
  // As a person does. Null closes it.
  openByHand: (id: string | null) => void;
}

export function useOpenRow({
  rows,
  first,
  order,
  isFinding,
  stays,
  still,
  onOpen,
}: OpenRowFacts): OpenRow {
  // A null id: closed by a press.
  const [chosen, setChosen] = useState<{ id: string | null; of: number } | null>(null);
  const pressed = useRef<string | null>(null);
  const { changed, letGo } = still;

  function open(id: string | null) {
    setChosen({ id, of: order });
    onOpen(id);
  }

  const openId = rows.find(({ id }) => id === chosen?.id)?.id ?? null;
  const isKept =
    chosen !== null &&
    (chosen.id === null || openId !== null) &&
    (chosen.of === order || (openId !== null && stays(openId)));
  if (!isKept && !isFinding && first !== undefined) setChosen({ id: first.id, of: order });

  useLayoutEffect(() => {
    if (openId !== null && openId !== pressed.current) changed();
    pressed.current = null;
  }, [openId, changed]);

  return {
    openId,
    open,
    openByHand: (id) => {
      pressed.current = id;
      letGo();
      open(id);
    },
  };
}
