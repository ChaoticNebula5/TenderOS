import { useCallback, useLayoutEffect, useRef } from "react";
import type { FocusEvent, RefObject } from "react";

// Keeps focus on the page. When the element that had focus leaves it (a button
// the person pressed, or one the bid's own movement took away), a browser puts
// focus nowhere, and a person on the keyboard starts again from the top. Here it
// goes to the large line, which says what the bid is at now.
//
// The page (routes/Bid.tsx) puts the two handlers on its <main>, so this holds
// for every part: the buttons under the large line, the notice at the top, the
// panel and the start-to-finish line. A person who has already moved on is
// left where they are.
//
// The large line is at the top, and focus scrolls to it. A page with a long list
// says what takes the place of an element far down (`standInOf`): it gets focus
// where it is, and the page does not move. When that has gone too it is the large
// line again.
//
// It looks after every commit of the page. A part that reads for itself
// commits without the page (StartWithThisOne.tsx), and calls `look` after its
// own.
export function useFocusKept(
  line: RefObject<HTMLElement | null>,
  // The id of what takes the element's place, or null. Not given: always the line.
  standInOf?: (element: Element) => string | null,
) {
  // The element on this page that has focus, while it is there. What stands in
  // for it is asked as it gets focus: once it has gone, what it stood in has too.
  const focused = useRef<{ element: Element; standIn: string | null } | null>(null);
  const look = useCallback(() => {
    const was = focused.current;
    if (was === null || was.element.isConnected) return;
    const active = document.activeElement;
    const nowhere = active === null || active === document.body;
    const standIn = was.standIn === null ? null : document.getElementById(was.standIn);
    // The large line is not there while what it rests on is read (the pack):
    // the commit that brings it does this.
    if (nowhere && standIn === null && line.current === null) return;
    focused.current = null;
    if (!nowhere) return;
    if (standIn !== null) standIn.focus({ preventScroll: true });
    else line.current?.focus();
  }, [line]);
  // With no list of values: after every commit.
  useLayoutEffect(look);
  return {
    look,
    handlers: {
      onFocus: (event: FocusEvent) => {
        focused.current = {
          element: event.target,
          standIn: standInOf?.(event.target) ?? null,
        };
      },
      onBlur: (event: FocusEvent) => {
        // A blur on an element still on the page is the person moving on.
        if (event.target.isConnected) focused.current = null;
      },
    },
  };
}
