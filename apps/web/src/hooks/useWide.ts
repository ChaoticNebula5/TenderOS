import { useSyncExternalStore } from "react";

// Whether the window is at least this wide, for a page that puts one thing in
// two places: beside the work, or inside it on a narrow window. A stylesheet
// can hide one of two copies, but both would then be in the page, and a screen
// reader or a search in the page would find the hidden one.
//
// The Requirements page asks it for its paper (DESIGN.md, Layout).
export function useWide(from: number): boolean {
  const query = `(min-width: ${from}px)`;
  return useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia?.(query);
      media?.addEventListener("change", changed);
      return () => media?.removeEventListener("change", changed);
    },
    // jsdom has no matchMedia: a unit test then sees the narrow page, where
    // everything is in one column.
    () => window.matchMedia?.(query).matches ?? false,
  );
}
