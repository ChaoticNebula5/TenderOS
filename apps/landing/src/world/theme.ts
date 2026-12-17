// The colour theme: the visitor's choice if there is one, else the system setting.
// The stylesheet follows both by itself; this file keeps the two things CSS cannot
// reach in step with it, the world's depth fade (theme.light) and the toggle's icon and name.
// public/theme-boot.js reads the same key before the page draws, and the web app
// stores its own choice under it, so the name and values must stay the same.

import { els, theme } from "./store";

export const THEME_KEY = "tenderos.theme";
type Choice = "light" | "dark";

const darkQuery =
  typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;

// Set only when the choice could not be stored (a private window, blocked site
// data). It then holds until the page is loaded again.
let unstored: Choice | null = null;

function choice(): Choice | null {
  if (unstored) return unstored;
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return stored === "light" || stored === "dark" ? stored : null;
  } catch {
    return null;
  }
}

const inUse = (): Choice => choice() ?? (darkQuery?.matches ? "dark" : "light");

// The toggle's two icons, as one path each in a 24 x 24 box, drawn with a line.
const MOON = "M20 14.4A8.4 8.4 0 1 1 9.6 4a7.4 7.4 0 0 0 10.4 10.4z";
const SUN =
  "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z" +
  "M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2" +
  "M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4";

/** What the toggle shows and is called: the theme it switches to. */
export const toggleFace = () =>
  inUse() === "light"
    ? { icon: MOON, name: "Switch to dark theme" }
    : { icon: SUN, name: "Switch to light theme" };

function apply() {
  const chosen = choice();
  if (chosen) document.documentElement.setAttribute("data-theme", chosen);
  else document.documentElement.removeAttribute("data-theme");
  theme.light = inUse() === "light";
  const { icon, name } = toggleFace();
  els.themeBtn?.setAttribute("aria-label", name);
  els.themeIcon?.setAttribute("d", icon);
}

/** Switch to the other theme and remember it. */
export function toggleTheme() {
  const next: Choice = inUse() === "light" ? "dark" : "light";
  try {
    localStorage.setItem(THEME_KEY, next);
    unstored = null;
  } catch {
    unstored = next;
  }
  apply();
}

/**
 * Apply the theme, then follow the system setting and a choice made in another tab,
 * until `signal` aborts. A null key is storage being cleared.
 */
export function watchTheme(signal: AbortSignal) {
  apply();
  darkQuery?.addEventListener("change", apply, { signal });
  addEventListener(
    "storage",
    (e) => {
      if (e.key === THEME_KEY || e.key === null) apply();
    },
    { signal },
  );
}
