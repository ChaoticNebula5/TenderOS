import { useEffect } from "react";
import type { RefObject } from "react";

// For a part that stays at an edge of the window, over the page: the finish bar
// at the foot, the outcome lines at the top. It must never hide the control
// that has focus. Two things see to that:
// - its height, whatever it is now, is the given property on <html>, which
//   index.css adds to the room a browser leaves when it scrolls to a control;
// - a browser does not always scroll far enough. For a text area it brings the
//   line with the caret into view, not the box. So when Tab, or anything else
//   on the keyboard, has moved focus, the rest of the control is asked for.
// A press of the mouse is left alone: the page would move under the pointer.
//
// Where its stylesheet makes it static, it lies over nothing and asks for no
// room.
//
// A new value on <html> has the style of everything on the page worked out
// again, which on a list of 300 can be felt. A part that grows as a person types
// in it, and that its stylesheet gives no room while focus is in it, says its
// new height "once left".

const toView = (element: Element) =>
  element.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });

export function useStickyEdge(
  part: RefObject<HTMLElement | null>,
  property: `--${string}`,
  said: "at once" | "once left" = "at once",
) {
  useEffect(() => {
    const here = part.current!;
    const root = document.documentElement;
    const sticky = () => getComputedStyle(here).position === "sticky";

    const say = () => root.style.setProperty(property, sticky() ? `${here.offsetHeight}px` : "0px");
    // Its own size changes when something opens in it, and the window's when it
    // stops being sticky.
    const measure = () => {
      const focused = document.activeElement;
      if (said === "at once" || !here.contains(focused)) say();
      // It came, or grew, over the control a person is in.
      if (focused === null || here.contains(focused) || !sticky()) return;
      const [own, over] = [focused.getBoundingClientRect(), here.getBoundingClientRect()];
      const fits = own.height < root.clientHeight - over.height;
      if (fits && own.top < over.bottom && own.bottom > over.top) toView(focused);
    };
    const sizes = new ResizeObserver(measure);
    sizes.observe(here);
    window.addEventListener("resize", measure);
    measure();

    // Before the browser scrolls to where focus goes.
    const onLeave = ({ relatedTarget }: FocusEvent) => {
      if (said === "once left" && !here.contains(relatedTarget as Node | null)) say();
    };
    here.addEventListener("focusout", onLeave);

    let byKeyboard = false;
    const onKey = () => {
      byKeyboard = true;
    };
    const onPointer = () => {
      byKeyboard = false;
    };
    const onFocus = ({ target }: FocusEvent) => {
      if (!byKeyboard || !(target instanceof HTMLElement) || here.contains(target)) return;
      // After the browser's own scroll.
      requestAnimationFrame(() => {
        if (target !== document.activeElement || !sticky()) return;
        toView(target);
      });
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("focusin", onFocus);

    return () => {
      sizes.disconnect();
      here.removeEventListener("focusout", onLeave);
      window.removeEventListener("resize", measure);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("focusin", onFocus);
      root.style.removeProperty(property);
    };
  }, [part, property, said]);
}
