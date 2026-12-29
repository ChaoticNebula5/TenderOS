import { useCallback, useMemo, useRef } from "react";
import type { MouseEvent } from "react";
import { tooSoon } from "../bid/tooSoon";

// A part of the page that has just changed under a person's hand: a question in
// the place of the button they pressed, or the next row, open by itself. The
// second press of a double click, or a second Enter, was meant for what was
// there before. So for half a second (bid/tooSoon.ts) a press in it does
// nothing, and takes no focus.
//
// The part puts `handlers` on its outermost element and calls `changed` as it
// changes. They stop a press on its way down, before any button in it hears of
// it, so nothing inside has to know. `letGo`: the person's own press brought
// what is there now, and the next one is meant for it.

export interface HeldStill {
  changed: () => void;
  letGo: () => void;
  handlers: HeldStillHandlers;
}

export interface HeldStillHandlers {
  onMouseDownCapture: (event: MouseEvent) => void;
  onClickCapture: (event: MouseEvent) => void;
}

export function useHeldStill(): HeldStill {
  const changedAt = useRef<number | null>(null);
  const handlers = useMemo(
    () => ({
      // Focus goes as the mouse goes down, before there is a click.
      onMouseDownCapture: (event: MouseEvent) => {
        if (tooSoon(changedAt.current)) event.preventDefault();
      },
      // Enter and Space are clicks too.
      onClickCapture: (event: MouseEvent) => {
        if (!tooSoon(changedAt.current)) return;
        event.preventDefault();
        event.stopPropagation();
      },
    }),
    [],
  );
  return {
    changed: useCallback(() => {
      changedAt.current = performance.now();
    }, []),
    letGo: useCallback(() => {
      changedAt.current = null;
    }, []),
    handlers,
  };
}
