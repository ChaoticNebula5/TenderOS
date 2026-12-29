import { useCallback, useRef, useState } from "react";
import type { KeyboardEvent, RefObject } from "react";

// A long list as one Tab stop. Up, Down, Home and End move between its rows:
// with a stop for each, a person would press Tab a hundred times to get past
// it. The rows are plain buttons, so a screen reader's own keys reach all of
// them too.
//
// The keys and nothing else, so that a list may be drawn as it likes: Queue.tsx
// draws a review's items, and the Requirements page draws groups of rows that
// open (requirements/RequirementList.tsx).

export interface ArrowRows {
  // What the button of this row needs. `at` is its place in `ids`.
  propsOf: (
    id: string,
    at: number,
  ) => {
    ref: (row: HTMLButtonElement | null) => () => void;
    tabIndex: 0 | -1;
    onKeyDown: (event: KeyboardEvent) => void;
    onFocus: () => void;
    onBlur: () => void;
  };
  // The row's button, while it is on the page.
  row: (id: string) => HTMLButtonElement | undefined;
  // The row that has focus. React sends no blur for a row it takes away, so
  // this still names a row that has gone, until `forget`.
  focused: RefObject<string | null>;
  forget: () => void;
}

export function useArrowRows(ids: readonly string[], currentId: string | null): ArrowRows {
  const rows = useRef(new Map<string, HTMLButtonElement>());
  // As state for the Tab stop, and as a ref for a caller's effect.
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const focused = useRef<string | null>(null);

  const has = (one: string | null) => one !== null && ids.includes(one);
  const stop = has(focusedId) ? focusedId : has(currentId) ? currentId : ids[0];

  const setFocused = useCallback((id: string | null) => {
    focused.current = id;
    setFocusedId(id);
  }, []);

  function handleKeyDown(event: KeyboardEvent, at: number) {
    const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: ids.length - 1 }[event.key];
    if (to === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    // Else the page scrolls as well.
    event.preventDefault();
    if (ids[to] !== undefined) rows.current.get(ids[to])?.focus();
  }

  return {
    propsOf: (id, at) => ({
      ref: (row) => {
        if (row) rows.current.set(id, row);
        return () => {
          rows.current.delete(id);
        };
      },
      tabIndex: id === stop ? 0 : -1,
      onKeyDown: (event) => handleKeyDown(event, at),
      onFocus: () => setFocused(id),
      onBlur: () => setFocused(null),
    }),
    row: useCallback((id: string) => rows.current.get(id), []),
    focused,
    forget: useCallback(() => setFocused(null), [setFocused]),
  };
}
