import { useCallback, useLayoutEffect, useRef } from "react";
import type { FocusEvent, RefObject } from "react";

// Keeps focus on the Bid page. When the element that had focus leaves the page
// (a button the person pressed, or one the bid's own movement took away), a
// browser puts focus nowhere, and a person on the keyboard starts again from
// the top. Here it goes to the large line, which says what the bid is at now.
//
// The page (routes/Bid.tsx) puts the two handlers on its <main>, so this holds
// for every part: the buttons under the large line, the notice at the top, the
// panel and the start-to-finish line. A person who has already moved on is
// left where they are.
//
// It looks after every commit of the page. A part that reads for itself
// commits without the page (StartWithThisOne.tsx), and calls `look` after its
// own.
export function useFocusKept(line: RefObject<HTMLElement | null>) {
  // The element on this page that has focus, while it is there.
  const focused = useRef<Element | null>(null);
  const look = useCallback(() => {
    const was = focused.current;
    if (was === null || was.isConnected) return;
    const active = document.activeElement;
    const nowhere = active === null || active === document.body;
    // The large line is not there while what it rests on is read (the pack):
    // the commit that brings it does this.
    if (nowhere && line.current === null) return;
    focused.current = null;
    if (nowhere) line.current?.focus();
  }, [line]);
  // With no list of values: after every commit.
  useLayoutEffect(look);
  return {
    look,
    handlers: {
      onFocus: (event: FocusEvent) => {
        focused.current = event.target;
      },
      onBlur: (event: FocusEvent) => {
        // A blur on an element still on the page is the person moving on.
        if (event.target.isConnected) focused.current = null;
      },
    },
  };
}
