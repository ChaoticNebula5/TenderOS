import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { RefObject } from "react";
import { rowId } from "./rowIds";

// Where the page stands as the list gets shorter and longer under the search,
// so that a person never loses their place:
// - typing brings the first group found right under the row with the search, or
//   moves nothing when the top of the list is in view;
// - clearing goes back to where they were, or keeps the row they opened where
//   it is on the screen;
// - a jump leaves the heading clear of that row.
//
// Each is worked out from the boxes on the page, after React has written the
// list and before the browser paints it, and done at once. So whoever changes
// the list says so here first (`typing`, `chip`, `seeAll`), while what is on
// the screen can still be measured.
//
// A browser holds a page still by itself when something above changes ("scroll
// anchoring"). The two do not add up: a place is measured after the write, and
// set as a place on the page and not as a distance to move.

// On a phone the keyboard covers half of the window, and the list with it.
const PHONE_TO = 760;
// What index.css leaves between a sticky part and what is scrolled to.
const ROOM = 8;

interface Kept {
  // The buttons of the rows from here on. The first that is still there is kept.
  ids: readonly string[];
  top: number;
}

type Want =
  | { to: "found"; before: Stood; focus: boolean; opened: Kept | null }
  | { to: "back"; opened: Kept | null }
  | { to: "still"; y: number }
  | { to: "row"; kept: Kept };

interface Stood {
  y: number;
  // The first heading's distance from the row's foot.
  under: number;
}

export interface ListPlace {
  // On the page: everything, the list's column, the row with the search, its box.
  page: RefObject<HTMLDivElement | null>;
  list: RefObject<HTMLDivElement | null>;
  row: RefObject<HTMLDivElement | null>;
  box: RefObject<HTMLInputElement | null>;
  // Called before the list is written. `was` and `is`: whether anything is
  // looked for, now and then.
  typing: (was: boolean, is: boolean) => void;
  chip: () => void;
  seeAll: () => void;
  // This row does not move: others come under it, or go from over it. When its
  // head is over the window it comes to the top of it, and no further.
  holdRow: (id: string) => void;
  // The row that was opened, or null when it was closed.
  opened: (id: string | null) => void;
  // At once: nothing is written first.
  jump: (headingId: string) => void;
  // Focus to the first of these that is on the page. Nothing moves when it can be
  // seen already.
  bring: (...ids: string[]) => void;
  toTop: () => void;
  // Under the outcome lines and the row, where what is scrolled to begins.
  clearFrom: () => number;
}

// The parts that stay at an edge of the window say how high they are
// (components/ui/useStickyEdge.ts).
const heightOf = (property: `--${string}`) =>
  parseFloat(document.documentElement.style.getPropertyValue(property)) || 0;
const outcomeLines = () => heightOf("--outcome-line-height");
const topOf = (element: Element) => element.getBoundingClientRect().top;
const onPage = (element: Element) => topOf(element) + window.scrollY;
// How far down the window can be seen: a keyboard takes from it, and only
// visualViewport knows.
const seenTo = () => {
  const seen = window.visualViewport;
  return seen ? seen.offsetTop + seen.height : window.innerHeight;
};

export function useListPlace(isFinding: boolean): ListPlace {
  const page = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const want = useRef<Want | null>(null);
  // Where they were at the first letter. `ids` is empty while the top of the
  // list was in view: its column is kept then.
  const noted = useRef<Kept>({ ids: [], top: 0 });
  const openedId = useRef<string | null>(null);

  const parts = useMemo(() => {
    const isSticky = () =>
      row.current !== null && getComputedStyle(row.current).position === "sticky";
    const clearFrom = () => outcomeLines() + (isSticky() ? row.current!.offsetHeight : 0) + ROOM;
    const heading = () => list.current?.querySelector("h2") ?? null;
    const rows = () => [...(list.current?.querySelectorAll("[data-arrow-row]") ?? [])];

    function stood(): Stood {
      const first = heading();
      return { y: window.scrollY, under: first === null ? 0 : topOf(first) - clearFrom() };
    }

    // The row they opened since the first letter, while it is on the screen.
    function openedNow(): Kept | null {
      const id = openedId.current;
      const element = id === null ? null : document.getElementById(rowId(id));
      if (id === null || element === null) return null;
      const { top, bottom } = element.getBoundingClientRect();
      return bottom > clearFrom() && top < seenTo() ? { ids: [rowId(id)], top } : null;
    }

    function note() {
      openedId.current = null;
      if (stood().under >= 0) {
        noted.current = { ids: [], top: list.current === null ? 0 : topOf(list.current) };
        return;
      }
      const all = rows();
      const from = clearFrom();
      const at = all.findIndex((one) => one.getBoundingClientRect().bottom > from);
      noted.current = {
        ids: all.slice(at).map((one) => one.id),
        top: at < 0 ? from : topOf(all[at]),
      };
    }

    // A narrowed list can be shorter than the window. The browser would pull the
    // page up then, and the box from under a person's hands, so the page keeps
    // the height that this place needs: the space is under its last section. It
    // is set where the list is long enough as well, because a row in it can get
    // shorter later: one that is being saved loses its buttons.
    function standAt(y: number, mayBeLonger: boolean) {
      const root = document.documentElement;
      if (mayBeLonger && page.current !== null) {
        // First surely too long, then what is too much taken off. Adding what is
        // missing would only fill what a high window leaves empty over the bar.
        const needed = Math.ceil(y + root.clientHeight);
        const long = page.current.offsetHeight + needed;
        page.current.style.minHeight = `${long}px`;
        page.current.style.minHeight = `${long - (root.scrollHeight - needed)}px`;
      }
      if (Math.abs(y - window.scrollY) > 0.5) window.scrollTo({ top: y, behavior: "instant" });
    }

    const keep = (element: Element, top: number, mayBeLonger: boolean) =>
      standAt(onPage(element) - top, mayBeLonger);

    // The box at the top of the window, in its own place on the page.
    function toTop(mayBeLonger: boolean) {
      if (list.current === null || row.current === null) return;
      const margin = parseFloat(getComputedStyle(row.current).marginTop) || 0;
      standAt(onPage(list.current) + margin - outcomeLines(), mayBeLonger);
    }

    // On a phone the first row found has to be seen over the keyboard.
    function showFirst() {
      if (window.innerWidth > PHONE_TO) return;
      const first = rows()[0] ?? heading();
      if (first === null) return;
      const isSeen = () => first.getBoundingClientRect().bottom <= seenTo();
      if (isSeen()) return;
      toTop(true);
      // The chips can fill what is left. Then they go under the row.
      if (!isSeen() && isSticky()) keep(heading()!, clearFrom(), true);
    }

    return {
      isSticky,
      clearFrom,
      heading,
      stood,
      openedNow,
      note,
      standAt,
      keep,
      toTop,
      showFirst,
    };
  }, []);

  useLayoutEffect(() => {
    const now = want.current;
    want.current = null;
    if (now === null) return;
    const { standAt, keep, heading, clearFrom, showFirst } = parts;
    if (page.current !== null) page.current.style.minHeight = "";
    const keepRow = (one: Kept | null): HTMLElement | null => {
      if (one === null) return null;
      const there = one.ids.map((id) => document.getElementById(id)).find((each) => each !== null);
      if (there === undefined) return null;
      keep(there, one.top, isFinding);
      return there;
    };

    if (now.to === "still") {
      standAt(now.y, isFinding);
      return;
    }
    if (now.to === "row") {
      const there = document.getElementById(now.kept.ids[0]);
      if (there !== null) keep(there, now.kept.top, true);
      return;
    }
    if (now.to === "found") {
      const opened = keepRow(now.opened);
      const first = heading();
      if (opened === null) {
        // In view and clear of the row: nothing moves.
        if (now.before.under > 1 || first === null) standAt(now.before.y, true);
        else keep(first, clearFrom(), true);
        showFirst();
      }
      // Not the box: on a phone that brings the keyboard up over the list. The
      // heading of a row that was kept still may be off the screen.
      if (now.focus) (opened ?? first)?.focus({ preventScroll: true });
      return;
    }

    const stays = keepRow(now.opened) ?? keepRow(noted.current);
    if (stays === null && list.current !== null) keep(list.current, noted.current.top, false);
    // In a low window the row does not stay, and focus would be off the screen.
    const own = box.current?.getBoundingClientRect();
    const isSeen = own !== undefined && own.top >= 0 && own.bottom <= window.innerHeight;
    (isSeen || stays === null ? box.current : stays)?.focus({ preventScroll: true });
  });

  // The keyboard can come up, or grow, after the letter.
  useEffect(() => {
    const seen = window.visualViewport;
    if (!isFinding || !seen) return;
    const onResize = () => {
      if (document.activeElement === box.current) parts.showFirst();
    };
    seen.addEventListener("resize", onResize);
    return () => seen.removeEventListener("resize", onResize);
  }, [isFinding, parts]);

  const jump = useCallback(
    (headingId: string) => {
      const element = document.getElementById(headingId);
      if (element === null) return;
      parts.keep(element, parts.clearFrom(), isFinding);
      element.focus({ preventScroll: true });
    },
    [isFinding, parts],
  );

  function bring(...ids: string[]) {
    const element = ids.map((id) => document.getElementById(id)).find((one) => one !== null);
    if (element === undefined) return;
    const { top, bottom } = element.getBoundingClientRect();
    const isSeen = top >= parts.clearFrom() && bottom <= seenTo() - heightOf("--finish-bar-height");
    if (!isSeen) parts.keep(element, parts.clearFrom(), isFinding);
    element.focus({ preventScroll: true });
  }

  return {
    page,
    list,
    row,
    box,
    typing: (was, is) => {
      if (!was && !is) return;
      if (!was) parts.note();
      want.current = is
        ? { to: "found", before: parts.stood(), focus: false, opened: null }
        : { to: "back", opened: parts.openedNow() };
    },
    chip: () => {
      if (!isFinding) return;
      want.current = { to: "still", y: window.scrollY };
    },
    seeAll: () => {
      want.current = {
        to: "found",
        before: parts.stood(),
        focus: true,
        opened: parts.openedNow(),
      };
    },
    holdRow: (id) => {
      const element = document.getElementById(rowId(id));
      if (element === null) return;
      // Its form can be higher than the window, and focus is on the row's head.
      const top = Math.max(topOf(element), parts.clearFrom());
      want.current = { to: "row", kept: { ids: [rowId(id)], top } };
    },
    opened: (id) => {
      openedId.current = id;
    },
    jump,
    bring,
    toTop: () => parts.toTop(isFinding),
    clearFrom: parts.clearFrom,
  };
}
