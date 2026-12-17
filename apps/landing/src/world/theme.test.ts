import { beforeEach, describe, expect, it, vi } from "vitest";

// The theme in use, against a stand-in page: no browser and no jsdom. theme.ts reads
// the system setting when it is loaded, so each test loads it afresh.
// e2e/theme.spec.ts runs the same code in a real page.

let attribute: string | null;
let stored: Map<string, string>;
let storageBlocked: boolean;
let system: EventTarget & { matches: boolean };
let tab: EventTarget;

beforeEach(() => {
  attribute = null;
  stored = new Map();
  storageBlocked = false;
  system = Object.assign(new EventTarget(), { matches: false });
  tab = new EventTarget();

  const guard = () => {
    if (storageBlocked) throw new Error("storage is blocked");
  };
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => {
      guard();
      return stored.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      guard();
      stored.set(key, value);
    },
  });
  vi.stubGlobal("document", {
    documentElement: {
      setAttribute: (_name: string, value: string) => (attribute = value),
      removeAttribute: () => (attribute = null),
    },
  });
  vi.stubGlobal("matchMedia", () => system);
  vi.stubGlobal("addEventListener", tab.addEventListener.bind(tab));
});

async function start() {
  vi.resetModules();
  const { els, theme } = await import("./store");
  const { toggleFace, toggleTheme, watchTheme } = await import("./theme");
  // As Header.tsx draws the button, once.
  const drawn = { ...toggleFace() };
  els.themeBtn = {
    setAttribute: (name: string, value: string) => name === "aria-label" && (drawn.name = value),
  } as unknown as HTMLButtonElement;
  els.themeIcon = {
    setAttribute: (name: string, value: string) => name === "d" && (drawn.icon = value),
  } as unknown as SVGPathElement;
  const world = new AbortController();
  watchTheme(world.signal);
  return {
    toggleTheme,
    stop: () => world.abort(),
    /** What the page shows: the attribute, the world's flag, and the toggle's icon and name. */
    shown: () => ({
      attribute,
      light: theme.light,
      // The moon is one line; the sun has a disc and eight rays.
      toggle: `${{ 1: "moon", 9: "sun" }[drawn.icon.split("M").length - 1]}: ${drawn.name}`,
    }),
  };
}

function setSystem(dark: boolean) {
  system.matches = dark;
  system.dispatchEvent(new Event("change"));
}

/** A change another tab made to the storage both share. */
function fromAnotherTab(key: string | null, value: string | null) {
  if (key === null) stored.clear();
  else if (value === null) stored.delete(key);
  else stored.set(key, value);
  tab.dispatchEvent(Object.assign(new Event("storage"), { key }));
}

const KEY = "tenderos.theme";
const TO_DARK = "moon: Switch to dark theme";
const TO_LIGHT = "sun: Switch to light theme";
const SYSTEM_LIGHT = { attribute: null, light: true, toggle: TO_DARK };
const SYSTEM_DARK = { attribute: null, light: false, toggle: TO_LIGHT };
const CHOSE_LIGHT = { attribute: "light", light: true, toggle: TO_DARK };
const CHOSE_DARK = { attribute: "dark", light: false, toggle: TO_LIGHT };

describe("with no choice", () => {
  it.each([
    [false, SYSTEM_LIGHT],
    [true, SYSTEM_DARK],
  ])("follows the system setting (dark: %s)", async (dark, expected) => {
    system.matches = dark;
    expect((await start()).shown()).toEqual(expected);
  });

  it("follows the system setting when it changes", async () => {
    const page = await start();
    setSystem(true);
    expect(page.shown()).toEqual(SYSTEM_DARK);
    setSystem(false);
    expect(page.shown()).toEqual(SYSTEM_LIGHT);
  });

  it.each(["system", "Dark", ""])("ignores a stored %j", async (value) => {
    stored.set(KEY, value);
    expect((await start()).shown()).toEqual(SYSTEM_LIGHT);
  });
});

describe("a choice", () => {
  it("wins over the system setting, before and after it changes", async () => {
    system.matches = true;
    stored.set(KEY, "light");
    const page = await start();
    expect(page.shown()).toEqual(CHOSE_LIGHT);
    setSystem(false);
    setSystem(true);
    expect(page.shown()).toEqual(CHOSE_LIGHT);
  });

  it("is made by the toggle, and stored each time, also when it matches the system", async () => {
    const page = await start();
    page.toggleTheme();
    expect(page.shown()).toEqual(CHOSE_DARK);
    expect(stored.get(KEY)).toBe("dark");
    page.toggleTheme();
    expect(page.shown()).toEqual(CHOSE_LIGHT);
    expect(stored.get(KEY)).toBe("light");
  });

  it("holds without storage until the page is loaded again", async () => {
    storageBlocked = true;
    const page = await start();
    expect(page.shown()).toEqual(SYSTEM_LIGHT);
    page.toggleTheme();
    expect(page.shown()).toEqual(CHOSE_DARK);
    page.toggleTheme();
    expect(page.shown()).toEqual(CHOSE_LIGHT);
    expect((await start()).shown()).toEqual(SYSTEM_LIGHT);
  });

  it("made without storage gives way once one can be stored", async () => {
    storageBlocked = true;
    const page = await start();
    page.toggleTheme();
    storageBlocked = false;
    page.toggleTheme();
    fromAnotherTab(KEY, "dark");
    expect(page.shown()).toEqual(CHOSE_DARK);
    fromAnotherTab(KEY, "light");
    expect(page.shown()).toEqual(CHOSE_LIGHT);
  });
});

describe("a choice made in another tab", () => {
  it("is followed, and so is its removal", async () => {
    const page = await start();
    fromAnotherTab(KEY, "dark");
    expect(page.shown()).toEqual(CHOSE_DARK);
    fromAnotherTab(KEY, null);
    expect(page.shown()).toEqual(SYSTEM_LIGHT);
    fromAnotherTab(KEY, "dark");
    fromAnotherTab(null, null);
    expect(page.shown()).toEqual(SYSTEM_LIGHT);
  });

  it("is not looked up for another key", async () => {
    const page = await start();
    stored.set(KEY, "dark");
    fromAnotherTab("something.else", "1");
    expect(page.shown()).toEqual(SYSTEM_LIGHT);
  });
});

it("stops following when the world stops", async () => {
  const page = await start();
  page.stop();
  setSystem(true);
  fromAnotherTab(KEY, "dark");
  expect(page.shown()).toEqual(SYSTEM_LIGHT);
});
