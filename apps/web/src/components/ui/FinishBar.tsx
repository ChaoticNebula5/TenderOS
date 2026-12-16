import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import "./FinishBar.css";

// The bar that ends a page of work: what is left, and the actions that move on
// (DESIGN.md, "Finish bar"). It goes last on the page, after the layout. The
// words and buttons in it are the caller's.
//
// It stays at the foot of the window, over the page, and must never hide the
// control that has focus. Two things see to that:
// - its height, whatever it is now, is --finish-bar-height on <html>, which
//   index.css adds to the room a browser leaves when it scrolls to a control;
// - a browser does not always scroll far enough. For a text area it brings the
//   line with the caret into view, not the box. So when Tab, or anything else
//   on the keyboard, has moved focus, the bar asks for the rest of the control.
// A press of the mouse is left alone: the page would move under the pointer.

const HEIGHT = "--finish-bar-height";

interface FinishBarProps {
  label?: string;
  // What is left, or a question and its field. It takes the room there is.
  children: ReactNode;
  actions?: ReactNode;
}

export function FinishBar({ label = "Finish the review", children, actions }: FinishBarProps) {
  const bar = useRef<HTMLElement>(null);

  useEffect(() => {
    const here = bar.current!;
    const root = document.documentElement;
    const sticky = () => getComputedStyle(here).position === "sticky";

    // Its own size changes when a field opens in it, and the window's when it
    // stops being sticky (FinishBar.css).
    const measure = () =>
      root.style.setProperty(HEIGHT, sticky() ? `${here.offsetHeight}px` : "0px");
    const sizes = new ResizeObserver(measure);
    sizes.observe(here);
    window.addEventListener("resize", measure);
    measure();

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
        target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      });
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("focusin", onFocus);

    return () => {
      sizes.disconnect();
      window.removeEventListener("resize", measure);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("focusin", onFocus);
      root.style.removeProperty(HEIGHT);
    };
  }, []);

  return (
    <section ref={bar} className="finish-bar" aria-label={label}>
      <div className="finish-bar__inner">
        <div className="finish-bar__words">{children}</div>
        {actions && <div className="finish-bar__actions">{actions}</div>}
      </div>
    </section>
  );
}
