import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ThemeControl } from "./ThemeControl";
import { THEME_KEY, chooseTheme, followOtherTabs } from "./themeChoice";

// The real control over the real storage and <html>. e2e/shell.spec.ts checks
// the same in a browser, with the colours and a reload.

const root = document.documentElement;
const pressed = (within_ = screen) =>
  within_.getAllByRole("button", { pressed: true }).map((button) => button.textContent);

// What the storage event carries when another tab changes the key. A real one
// reaches this tab after the stored value has changed.
function anotherTabStores(value: string | null) {
  if (value === null) localStorage.removeItem(THEME_KEY);
  else localStorage.setItem(THEME_KEY, value);
  window.dispatchEvent(new StorageEvent("storage", { key: THEME_KEY, newValue: value }));
}

let stopFollowing = () => {};

beforeEach(() => {
  stopFollowing = followOtherTabs();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  chooseTheme("system");
  stopFollowing();
  localStorage.clear();
});

describe("the theme control", () => {
  it("starts on System, says what System means, and shows what is stored", () => {
    render(<ThemeControl />);
    expect(pressed()).toEqual(["System"]);
    expect(screen.getByRole("group", { name: "Theme" })).toHaveAccessibleDescription(
      "System follows your device. Kept in this browser.",
    );
    cleanup();

    localStorage.setItem(THEME_KEY, "dark");
    render(<ThemeControl />);
    expect(pressed()).toEqual(["Dark"]);
    cleanup();

    // theme-boot.js ignores anything but the two exact words, so this does too.
    localStorage.setItem(THEME_KEY, "Light");
    render(<ThemeControl />);
    expect(pressed()).toEqual(["System"]);
  });

  it("uses the key theme-boot.js reads before the page draws", () => {
    expect(readFileSync(resolve("public/theme-boot.js"), "utf8")).toContain(
      `localStorage.getItem("${THEME_KEY}")`,
    );
  });

  it("stores Light and Dark and applies them at once, and System takes both away", async () => {
    const user = userEvent.setup();
    render(<ThemeControl />);

    for (const [label, value] of [
      ["Dark", "dark"],
      ["Light", "light"],
    ]) {
      await user.click(screen.getByRole("button", { name: label }));
      expect(localStorage.getItem(THEME_KEY)).toBe(value);
      expect(root.getAttribute("data-theme")).toBe(value);
      expect(pressed()).toEqual([label]);
    }

    await user.click(screen.getByRole("button", { name: "System" }));
    expect(localStorage.getItem(THEME_KEY)).toBeNull();
    expect(root.hasAttribute("data-theme")).toBe(false);
    expect(pressed()).toEqual(["System"]);
  });

  it("holds the choice for this page when nothing can be stored", async () => {
    const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    const user = userEvent.setup();
    render(<ThemeControl />);

    await user.click(screen.getByRole("button", { name: "Dark" }));
    expect(root.getAttribute("data-theme")).toBe("dark");
    expect(pressed()).toEqual(["Dark"]);

    // Once storage works again, the stored choice counts.
    blocked.mockRestore();
    await user.click(screen.getByRole("button", { name: "Light" }));
    expect(root.getAttribute("data-theme")).toBe("light");
    expect(pressed()).toEqual(["Light"]);
  });

  it("shows System when the browser will not let the page read storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    render(<ThemeControl />);

    expect(pressed()).toEqual(["System"]);
  });

  it("is one value: a second control, and a choice in another tab, show in both", async () => {
    const user = userEvent.setup();
    render(
      <>
        <section aria-label="Menu">
          <ThemeControl />
        </section>
        <section aria-label="Account">
          <ThemeControl />
        </section>
      </>,
    );
    const menu = within(screen.getByRole("region", { name: "Menu" }));
    const account = within(screen.getByRole("region", { name: "Account" }));

    await user.click(menu.getByRole("button", { name: "Dark" }));
    expect(pressed(account as typeof screen)).toEqual(["Dark"]);

    anotherTabStores("light");
    expect(await account.findByRole("button", { name: "Light", pressed: true })).toBeVisible();
    expect(pressed(menu as typeof screen)).toEqual(["Light"]);
    expect(root.getAttribute("data-theme")).toBe("light");
  });

  it("follows another tab with no control on the page, and its clearing of storage", () => {
    anotherTabStores("dark");
    expect(root.getAttribute("data-theme")).toBe("dark");

    localStorage.clear();
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(root.hasAttribute("data-theme")).toBe(false);
  });

  it("leaves the theme alone when another tab stores something else", () => {
    // Nothing this tab does stores it here, so a change of theme would show.
    localStorage.setItem(THEME_KEY, "dark");
    window.dispatchEvent(new StorageEvent("storage", { key: "something-else", newValue: "x" }));

    expect(root.hasAttribute("data-theme")).toBe(false);
  });
});
