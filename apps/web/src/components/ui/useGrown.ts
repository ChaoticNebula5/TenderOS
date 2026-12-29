import { useLayoutEffect } from "react";
import type { RefObject } from "react";

// Into a text area that has words in it already, after the last of them.
export function focusAtEnd(area: HTMLTextAreaElement | null): void {
  area?.focus();
  area?.setSelectionRange(area.value.length, area.value.length);
}

// A text area as tall as its words, so a long requirement is read whole and not
// through a slot three lines high. Never shorter than its `rows`, and no taller
// than a max-height in its stylesheet. The stylesheet's own way (field-sizing)
// is not in every browser yet.
export function useGrown(field: RefObject<HTMLTextAreaElement | null>, words: string): void {
  useLayoutEffect(() => {
    const box = field.current;
    if (box === null) return;
    function grow() {
      if (box === null) return;
      const at = window.scrollY;
      box.style.height = "auto";
      // The border is outside scrollHeight.
      const border = box.offsetHeight - box.clientHeight;
      box.style.height = box.scrollHeight === 0 ? "" : `${box.scrollHeight + border}px`;
      // Short for a moment, it makes the page shorter too, and at the page's end
      // Firefox then scrolls up.
      if (window.scrollY !== at) window.scrollTo({ top: at, behavior: "instant" });
    }
    grow();
    // A narrower window breaks the lines elsewhere.
    window.addEventListener("resize", grow);
    return () => window.removeEventListener("resize", grow);
  }, [field, words]);
}
