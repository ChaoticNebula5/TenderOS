import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { apiGet, waitForReview } from "./bid.js";

// The Requirements page of a real bid (routes/Requirements.tsx), as the specs
// that have to get past its review use it: every requirement confirmed, some set
// aside, and the review finished. This review has a bar at the foot of its page,
// as the compliance review has (compliance.ts, on the parts below that both lists
// share); the others still have a panel (bid.ts).
//
// What has just appeared under a person's hand takes no press for half a second
// (src/hooks/useHeldStill.ts): a question that has opened, the buttons that come
// back as it closes, and a row that opened by itself. So a press in a row is made
// until the page shows what came of it, and a question is answered once that time
// is over.

export const REQUIREMENTS_DONE = "The requirements are confirmed.";

export const HELD_MS = 550;

export const requirementsBar = (page: Page): Locator =>
  page.getByRole("region", { name: "Finish the review" });
export const pageTitle = (page: Page): Locator => page.getByRole("heading", { level: 1 });

const list = (page: Page): Locator =>
  page.getByRole("group", { name: "Requirements", exact: true });

// The button that opens a row holds its code.
export const opener = (within: Page | Locator, code: string): Locator =>
  within.getByRole("button", { name: new RegExp(`\\b${code}\\b`) });
export const rowIn = (rows: Locator, code: string): Locator =>
  rows
    .getByRole("listitem")
    // Looked for from inside each row.
    .filter({ has: opener(rows.page(), code) });
export const requirementRow = (page: Page, code: string): Locator => rowIn(list(page), code);

// The review is open by the api, and the person on this page can finish it.
export async function openRequirements(page: Page, tenderId: string): Promise<void> {
  await waitForReview(page, tenderId, "requirement_review");
  await page.goto(`/tenders/${tenderId}/requirements`);
  await expect(
    requirementsBar(page).getByRole("button", { name: "Finish review" }),
    "the API shows the requirements review open, so its page must offer to finish it",
  ).toBeVisible({ timeout: 30_000 });
}

// Opens a row, or leaves it open. Settling one opens the next by itself, so a
// press may meet a row that has just opened and close it: it is pressed again.
export const openRow = (page: Page, code: string): Promise<Locator> => openRowIn(list(page), code);
export async function openRowIn(rows: Locator, code: string): Promise<Locator> {
  const row = rowIn(rows, code);
  await expect(row, `${code} is on the page once`).toHaveCount(1);
  const button = opener(row, code);
  await expect(async () => {
    if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true", { timeout: 500 });
  }, `${code} opens`).toPass({ timeout: 15_000 });
  return row;
}

// Presses a button of the open row until the page shows what came of it. While
// it is sent the button has another name, so it is never sent twice.
export async function pressInRow(
  row: Locator,
  name: string | RegExp,
  done: Locator,
): Promise<void> {
  const button = row.getByRole("button", { name, exact: true });
  await expect(async () => {
    if ((await button.count()) > 0) await button.click({ timeout: 1_000 });
    await expect(done).toBeVisible({ timeout: 500 });
  }, `"${name}" is done`).toPass({ timeout: 20_000 });
}

// Every request that is not a GET, from now on. Heard from the browser, and not
// from a route: showRequirements puts its own over one that was there before.
export function changesSent(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/") && request.method() !== "GET") {
      sent.push(`${request.method()} ${request.postData()}`);
    }
  });
  return sent;
}

// Two presses at one place on the screen, as a person's double click is: the
// second lands on whatever the first has brought there. Gives that place.
// `apart`: how long a hand takes between the two, for what comes with an answer.
export async function pressTwice(
  page: Page,
  control: Locator,
  across = 0.5,
  apart = 0,
): Promise<[x: number, y: number]> {
  await expect(control).toBeInViewport();
  const { x, y, width, height } = (await control.boundingBox())!;
  const at: [number, number] = [x + width * across, y + height / 2];
  if (apart === 0) {
    await page.mouse.click(...at, { clickCount: 2 });
    return at;
  }
  await page.mouse.click(...at);
  await page.waitForTimeout(apart);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  return at;
}

// The same on a made-up page, whose clock stands still until it is told to go on.
export const heldIsOver = (page: Page): Promise<void> => page.clock.fastForward(HELD_MS);

// Tab until this has focus, as somebody without a mouse goes there.
export async function tabTo(control: Locator): Promise<void> {
  const isThere = () =>
    control.evaluate((element) => element === document.activeElement).catch(() => false);
  for (let press = 0; press < 80; press += 1) {
    if (await isThere()) return;
    await control.page().keyboard.press("Tab");
  }
  throw new Error(`Tab does not reach ${control}`);
}

// The api's requirements are on the page, each of them once, and no other is.
// Gives their codes.
export async function everyOneIsIn(rows: Locator, tenderId: string): Promise<string[]> {
  const at = `/tenders/${tenderId}/requirements`;
  const all = await apiGet<{ display_code: string }[]>(rows.page(), at);
  const codes = all.map((one) => one.display_code).sort();
  expect(codes.length, "the run found at least one requirement").toBeGreaterThan(0);
  await expect(rows.getByRole("listitem"), "a row for each requirement the API has").toHaveCount(
    codes.length,
  );
  for (const code of codes) {
    await expect(rowIn(rows, code), `${code} is on the page once`).toHaveCount(1);
  }
  return codes;
}

// Confirms every requirement of a bid nobody has worked on, each seen as
// confirmed before the next. A live model leaves some that need a look, and
// their button has other words.
const IT_IS_RIGHT = /^(It is right as it is|It is mandatory|It still holds)$/;

export async function confirmEach(
  page: Page,
  tenderId: string,
  onEach: () => void = () => {},
): Promise<void> {
  for (const code of await everyOneIsIn(list(page), tenderId)) {
    onEach();
    const row = await openRow(page, code);
    await pressInRow(row, IT_IS_RIGHT, row.getByText(/^Confirmed by you\b/).first());
  }
  // Counted by the page from the api's answers, over all of them.
  await expect(pageTitle(page)).toContainText("the review needs your yes");
}

export async function setAside(page: Page, codes: readonly string[]): Promise<void> {
  for (const code of codes) {
    const row = await openRow(page, code);
    await pressInRow(row, "Set it aside", row.getByRole("button", { name: "Bring it back" }));
  }
}

// Opens one of the bar's three questions and waits until it takes an answer.
export async function askInBar(page: Page, opens: string, question: string): Promise<Locator> {
  await requirementsBar(page).getByRole("button", { name: opens, exact: true }).click();
  const asked = requirementsBar(page).getByRole("group", { name: question });
  await expect(asked).toBeVisible();
  await page.waitForTimeout(HELD_MS);
  return asked;
}

export const askToFinish = (page: Page): Promise<Locator> =>
  askInBar(page, "Finish review", "Finish the requirements review?");
export const askToSendBack = (page: Page): Promise<Locator> =>
  askInBar(page, "Send back", "Send it back for another reading?");

// The title says so only from the api's answer, so the decision is saved when
// this returns. `says`: words the question must have.
export async function finishRequirements(page: Page, says = ""): Promise<void> {
  const question = await askToFinish(page);
  await expect(question).toContainText(says);
  await question.getByRole("button", { name: "Finish and move on" }).click();
  await expect(pageTitle(page)).toHaveText(REQUIREMENTS_DONE, { timeout: 30_000 });
  await expect(requirementsBar(page)).toHaveCount(0);
}
