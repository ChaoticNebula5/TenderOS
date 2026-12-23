import type { Page } from "@playwright/test";

import { expect, test } from "./support/harnessTest.js";

// The theme, in a real browser against the production nginx build and its
// Content Security Policy. The app follows the system light or dark setting;
// public/theme-boot.js, a classic script in the document head, applies a
// stored choice (localStorage "tenderos.theme", "light" or "dark") before the
// page draws. These checks set that key themselves; shell.spec.ts sets it with
// the app's theme control. Five checks, all on the sign-in page (nobody has to
// be signed in):
//   1. a light system gives the light ground;
//   2. a dark system gives the dark ground;
//   3. a stored "light" under a dark system gives light, and the attribute is
//      set before the body exists, so a dark page never flashes first;
//   4. a junk stored value is ignored, so the system setting applies;
//   5. no Content Security Policy violation on any of these loads, which
//      harnessTest's `test` checks at the end of each one.
// src/styles/themeBoot.test.ts covers the same script's cases without a
// browser; this spec is the one that runs it under the real CSP.

const THEME_KEY = "tenderos.theme";
const LIGHT_GROUND = "rgb(236, 228, 214)";
const DARK_GROUND = "rgb(21, 17, 13)";

type Watch = {
  records: string[];
};

// Runs in every page before the page's own scripts. It records, in order,
// each data-theme change on <html> and each element the parser adds to
// <html>, so check 3 can ask which came first.
function watchThePage() {
  const watch: Watch = { records: [] };
  (window as unknown as { __themeWatch: Watch }).__themeWatch = watch;
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        const target = mutation.target as Element;
        watch.records.push(`theme:${target.getAttribute("data-theme") ?? ""}`);
      } else {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE && node.parentNode === document.documentElement) {
            watch.records.push(`added:${node.nodeName}`);
          }
        }
      }
    }
  }).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-theme"],
  });
}

async function openSignIn(page: Page) {
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
}

async function ground(page: Page) {
  return page.evaluate(() => getComputedStyle(document.body).backgroundColor);
}

async function readWatch(page: Page) {
  return page.evaluate(() => (window as unknown as { __themeWatch: Watch }).__themeWatch);
}

async function storeChoice(page: Page, value: string) {
  await page.evaluate(
    ([key, choice]) => window.localStorage.setItem(key, choice),
    [THEME_KEY, value],
  );
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(watchThePage);
});

test("a light system gives the light ground, with no stored choice", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openSignIn(page);
  expect(await page.locator("html").getAttribute("data-theme")).toBeNull();
  expect(await ground(page)).toBe(LIGHT_GROUND);
});

test("a dark system gives the dark ground, with no stored choice", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openSignIn(page);
  expect(await page.locator("html").getAttribute("data-theme")).toBeNull();
  expect(await ground(page)).toBe(DARK_GROUND);
});

test("a stored light choice wins over a dark system, before the body exists", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openSignIn(page);
  await storeChoice(page, "light");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

  expect(await page.locator("html").getAttribute("data-theme")).toBe("light");
  expect(await ground(page)).toBe(LIGHT_GROUND);

  const watch = await readWatch(page);
  const themeSet = watch.records.indexOf("theme:light");
  const bodyAdded = watch.records.indexOf("added:BODY");
  expect(themeSet, watch.records.join(", ")).toBeGreaterThanOrEqual(0);
  expect(bodyAdded, watch.records.join(", ")).toBeGreaterThan(themeSet);
});

test("a junk stored value is ignored, so the system setting applies", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openSignIn(page);
  await storeChoice(page, "Light");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();

  expect(await page.locator("html").getAttribute("data-theme")).toBeNull();
  expect(await ground(page)).toBe(DARK_GROUND);
});
