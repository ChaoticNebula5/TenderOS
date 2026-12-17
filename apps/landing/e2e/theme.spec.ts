import type { Page } from "@playwright/test";
import { NO_FONTS, expect, ground, open, reopen, test, toggle } from "./support.ts";

// The theme in a real page: the system setting by default, the toggle's choice, and the
// first paint. src/world/theme.test.ts covers the same rules without a browser.

const KEY = "tenderos.theme";
const LIGHT = "rgb(243, 239, 231)";
const DARK = "rgb(21, 17, 13)";

/** The lowest opacity of a document on the overview: the world's depth fade. */
const faintest = (page: Page) =>
  page.evaluate(() =>
    Math.min(
      ...[...document.querySelectorAll<HTMLElement>(".cw")]
        .filter((el) => el.style.visibility === "visible")
        .map((el) => Number(el.style.opacity)),
    ),
  );

/** Everything that shows which theme the page is in. */
async function expectTheme(page: Page, theme: "light" | "dark", chosen: boolean) {
  const light = theme === "light";
  await expect.poll(() => ground(page)).toBe(light ? LIGHT : DARK);
  await expect(toggle(page)).toHaveAccessibleName(`Switch to ${light ? "dark" : "light"} theme`);
  // The moon is one line; the sun has a disc and eight rays.
  await expect(toggle(page).locator("path")).toHaveAttribute("d", light ? /^M[^M]+$/ : /^(M[^M]+){9}$/);
  expect(await page.locator("html").getAttribute("data-theme")).toBe(chosen ? theme : null);
  // The farthest document on the overview is dimmed less in light than in dark.
  await expect.poll(() => faintest(page)).toBeCloseTo(light ? 0.69 : 0.44, 1);
}

const stored = (page: Page) => page.evaluate((key) => localStorage.getItem(key), KEY);

for (const theme of ["light", "dark"] as const) {
  test(`a ${theme} system gives the ${theme} page`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await open(page);
    await expectTheme(page, theme, false);
    expect(await stored(page)).toBeNull();
  });
}

test("an open page follows the system setting when it changes", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await open(page);
  await page.emulateMedia({ colorScheme: "dark" });
  await expectTheme(page, "dark", false);
  await page.emulateMedia({ colorScheme: "light" });
  await expectTheme(page, "light", false);
});

test("the toggle's choice is remembered, and wins over the system", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await open(page);
  await toggle(page).click();
  await expectTheme(page, "dark", true);
  await reopen(page);
  await expectTheme(page, "dark", true);

  await toggle(page).click();
  expect(await stored(page)).toBe("light");
  await page.emulateMedia({ colorScheme: "dark" });
  await reopen(page);
  await expectTheme(page, "light", true);
});

test("a stored choice is on the page before its body exists", async ({ page }) => {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __seen: string[] }).__seen = seen;
    new MutationObserver((changes) => {
      for (const change of changes) {
        if (change.type === "attributes") seen.push("theme");
        for (const node of change.addedNodes) if (node.nodeName === "BODY") seen.push("body");
      }
    }).observe(document, { subtree: true, childList: true, attributeFilter: ["data-theme"] });
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await open(page);
  await page.evaluate((key) => localStorage.setItem(key, "light"), KEY);
  await reopen(page);
  await expectTheme(page, "light", true);
  const seen = await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
  expect(seen.slice(0, 2)).toEqual(["theme", "body"]);
});

test("a choice made in another tab is followed", async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await open(page);
  const other = await context.newPage();
  await other.emulateMedia({ colorScheme: "light" });
  await open(other);
  await toggle(other).click();
  await page.bringToFront();
  await expectTheme(page, "dark", true);
});

test("without storage the toggle still works, until the page is loaded again", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new Error("storage is blocked");
      },
    });
  });
  await page.emulateMedia({ colorScheme: "light" });
  await open(page);
  await toggle(page).click();
  await expectTheme(page, "dark", true);
  await reopen(page);
  await expectTheme(page, "light", false);
});

// The rule that no test may judge a page drawn in a fallback font. These break the
// fonts on purpose, one way each, and the page must be refused with that reason.
test.describe("a page without Google's fonts is refused", () => {
  test("when the font files cannot be reached", async ({ page }) => {
    await page.route("https://fonts.gstatic.com/**", (route) => route.abort());
    await expect(open(page, 3_000)).rejects.toThrow(NO_FONTS);
  });

  test("when the font files never answer", async ({ page }) => {
    await page.route("https://fonts.gstatic.com/**", () => {});
    await expect(open(page, 3_000)).rejects.toThrow(NO_FONTS);
  });

  test("when the stylesheet cannot be reached", async ({ page }) => {
    await page.route("https://fonts.googleapis.com/**", (route) => route.abort());
    await expect(open(page, 3_000)).rejects.toThrow(NO_FONTS);
  });

  test("when the stylesheet never answers", async ({ page }) => {
    await page.route("https://fonts.googleapis.com/**", () => {});
    await expect(open(page, 3_000)).rejects.toThrow(NO_FONTS);
  });

  test("when one face of several is missing", async ({ page }) => {
    await page.route("https://fonts.googleapis.com/**", async (route) => {
      const answer = await route.fetch();
      const css = (await answer.text()).replaceAll("font-style: italic", "font-style: oblique");
      await route.fulfill({ response: answer, body: css.replaceAll("'Newsreader'", "'Another'") });
    });
    await expect(open(page, 3_000)).rejects.toThrow(NO_FONTS);
  });
});
