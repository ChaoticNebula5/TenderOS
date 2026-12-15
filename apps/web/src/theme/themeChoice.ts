import { useSyncExternalStore } from "react";

// The theme a person chose in this browser, and the only code that writes it.
// Light and Dark are stored and set on <html>; System is the absence of both,
// and the stylesheet then follows the device. public/theme-boot.js reads the
// same key before the page draws, so the two names must stay equal.
//
// Every control reads the one value here, so two of them cannot disagree.

export type ThemeChoice = "system" | "light" | "dark";

export const THEME_KEY = "tenderos.theme";

// Set only when the choice could not be stored (a private window, blocked site
// data). It then holds until the page is loaded again.
let unstored: ThemeChoice | null = null;
const listeners = new Set<() => void>();

function current(): ThemeChoice {
  if (unstored !== null) return unstored;
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

function apply(): void {
  const choice = current();
  if (choice === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", choice);
  for (const listener of listeners) listener();
}

export function chooseTheme(choice: ThemeChoice): void {
  try {
    if (choice === "system") window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, choice);
    unstored = null;
  } catch {
    unstored = choice;
  }
  apply();
}

// A choice made in another tab of this browser. main.tsx calls it once, so a
// tab follows whether or not its menu is open. A null key is storage being
// cleared. Returns the way to stop.
export function followOtherTabs(): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_KEY || event.key === null) apply();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, current);
}
