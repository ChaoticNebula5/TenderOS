import type { Page } from "@playwright/test";

import { disclosureFindings } from "./support/checks.js";
import { expect, test } from "./support/harnessTest.js";
import { signInAs } from "./support/people.js";

// The header on every signed-in page, in a real browser against the running
// stack. harness.spec.ts checks how it looks and its Tab path (axe, focus
// rings, width); this checks what it does:
//   1. the skip link, then the header, then the account menu by keyboard;
//   2. the theme a person picks, over a reload and in another tab;
//   3. moving to another organisation by keyboard;
//   4. signing out, and that Back does not undo it.
// Not here: reading the person's role again when they come back to the window.
// Headless Chromium sends no focus event then, so src/auth/quietReRead.test.tsx
// covers it.

const LIGHT_GROUND = "rgb(236, 228, 214)";
const DARK_GROUND = "rgb(21, 17, 13)";

const account = (page: Page) => page.getByRole("button", { name: "AR, account: Asha Rao" });
const organizations = (page: Page) => page.getByLabel("Organisation you are working in");

for (const width of [1440, 380]) {
  test(`the keyboard goes through the header, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await signInAs(page.context(), "two organisations");
    await page.goto("/talent");
    await expect(account(page)).toBeVisible();

    // The skip link is the first stop, on screen once it has focus.
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).not.toBeInViewport();
    await page.keyboard.press("Tab");
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    for (const name of ["TenderOS", "Home", "Bids", "Talent"]) {
      await page.keyboard.press("Tab");
      await expect(page.getByRole("link", { name, exact: true })).toBeFocused();
    }
    await page.keyboard.press("Tab");
    await expect(account(page)).toBeFocused();

    // It lands in the content, past the header.
    await skip.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#content")).toBeFocused();

    expect(
      await disclosureFindings(page, {
        opener: account(page),
        panel: page.locator(".account__panel"),
      }),
    ).toEqual([]);
  });
}

test("a theme applies at once, survives a reload and reaches another tab", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await signInAs(context, "one organisation");
  await page.goto("/");
  const body = page.locator("body");
  await expect(body).toHaveCSS("background-color", LIGHT_GROUND);

  await account(page).click();
  const dark = page.getByRole("button", { name: "Dark" });
  await dark.click();
  await expect(body).toHaveCSS("background-color", DARK_GROUND);
  await expect(dark).toHaveAttribute("aria-pressed", "true");

  await page.reload();
  await expect(account(page)).toBeVisible();
  await expect(body).toHaveCSS("background-color", DARK_GROUND);

  // A second tab, where the menu is never opened.
  const other = await context.newPage();
  await other.emulateMedia({ colorScheme: "light" });
  await other.goto("/talent");
  const otherBody = other.locator("body");
  await expect(otherBody).toHaveCSS("background-color", DARK_GROUND);

  // System takes the choice away: both follow the device again.
  await account(page).click();
  await expect(dark).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "System" }).click();
  await expect(body).toHaveCSS("background-color", LIGHT_GROUND);
  await expect(otherBody).toHaveCSS("background-color", LIGHT_GROUND);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(body).toHaveCSS("background-color", DARK_GROUND);
  expect(await page.evaluate(() => localStorage.getItem("tenderos.theme"))).toBeNull();
});

test("another organisation, by keyboard: its Home, its role, and still there after a reload", async ({
  page,
}) => {
  await signInAs(page.context(), "two organisations");
  await page.goto("/talent");
  await account(page).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Admin at Konark Infra Systems")).toBeVisible();

  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Organisation and your account" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(organizations(page)).toBeFocused();
  // The list jumps to the option that starts with the letter typed. Its order
  // follows when each membership was made, which a clock step can swap.
  await page.keyboard.press("V");

  await expect(page).toHaveURL("/");
  // Its Home: the organisation has no bid yet, and a bid manager can set it up.
  // The greeting is the same in both; the lead names the organisation.
  await expect(page.getByRole("heading", { level: 1, name: "Welcome, Asha." })).toBeVisible();
  await expect(
    page.getByText("Here is how to set up Vikram Menon's organisation.", { exact: false }),
  ).toBeVisible();
  await expect(page.getByText("Bid manager at Vikram Menon's organisation")).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Now in Vikram Menon's organisation");
  await expect(organizations(page)).toBeFocused();

  await page.reload();
  await account(page).click();
  await expect(page.getByText("Bid manager at Vikram Menon's organisation")).toBeVisible();
});

test("Sign out ends the session, and Back does not bring it back", async ({ page, context }) => {
  await signInAs(context, "one organisation");
  await page.goto("/");
  await page.getByRole("link", { name: "Talent", exact: true }).click();
  await expect(page).toHaveURL("/talent");

  await account(page).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page).toHaveURL("/sign-in");
  const names = (await context.cookies()).map((cookie) => cookie.name);
  expect(names).not.toContain("tenderos_refresh");

  await page.goBack();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page).toHaveURL("/sign-in");
  await expect(account(page)).toHaveCount(0);
});
