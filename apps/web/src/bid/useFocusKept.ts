import { useLayoutEffect, useRef } from "react";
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
export function useFocusKept(line: RefObject<HTMLElement | null>) {
  // The element on this page that has focus, while it is there.
  const focused = useRef<Element | null>(null);
  // After every commit of the page.
  useLayoutEffect(() => {
    const was = focused.current;
    if (was === null || was.isConnected) return;
    focused.current = null;
    const active = document.activeElement;
    if (active === null || active === document.body) line.current?.focus();
  });
  return {
    onFocus: (event: FocusEvent) => {
      focused.current = event.target;
    },
    onBlur: (event: FocusEvent) => {
      // A blur on an element still on the page is the person moving on.
      if (event.target.isConnected) focused.current = null;
    },
  };
}
