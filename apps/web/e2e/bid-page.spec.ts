import type { Locator, Page } from "@playwright/test";

import { readyBid } from "./support/bid.js";
import { widthFindings } from "./support/checks.js";
import { expect, test } from "./support/harnessTest.js";
import { BID_PAGES, BID_PATH, showBid } from "./support/madeUpBid.js";
import type { MadeUpBidPage, MadeUpReview } from "./support/madeUpBid.js";
import { LONG_NAME_BIDS } from "./support/madeUpBids.js";
import { registerPerson, signInAs } from "./support/people.js";
import { isLiveProviderRun } from "./support/runWait.js";

// The Bid page in a browser, for what the harness does not do. How each state
// looks, its contrast and its Tab path are harness.spec.ts's
// (support/screens.ts). Here: widths the harness does not use, what a screen
// reader is told, and where focus goes when the page changes under it.
//
// The first tests use a made-up bid (support/madeUpBid.ts), whose answers the
// test can change. The last runs a real bid on the stack, by keyboard alone.

const largeLine = (page: Page) => page.locator("#bid-now-line");
// What the page tells a screen reader, in the shell's one status region.
const said = (page: Page) => page.getByRole("status");
const trail = (page: Page) => page.getByRole("region", { name: "The bid, start to finish" });

// Presses Tab until focus is on the control with this role and name.
async function keyTo(page: Page, stop: string): Promise<void> {
  for (let presses = 0; presses < 40; presses += 1) {
    await page.keyboard.press("Tab");
    const focused = page.locator(":focus");
    if ((await focused.count()) !== 1) continue;
    if ((await focused.ariaSnapshot()).startsWith(`- ${stop}`)) return;
  }
  throw new Error(`Tab never reached ${stop}`);
}

const shown = async (page: Page, made: MadeUpBidPage, options?: Parameters<typeof showBid>[2]) => {
  await showBid(page, made, options);
  await expect(page.getByRole("heading", { level: 1, name: made.bid.name })).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
};

test.describe("a made-up bid", () => {
  test.beforeEach(async ({ page }) => {
    await signInAs(page.context(), "one organisation");
    await page.goto(BID_PATH);
    await expect(page.getByRole("heading", { name: "This bid is not here" })).toBeVisible();
  });

  test("does not scroll sideways at 320, 760, 1120 or 1920, in its widest states", async ({
    page,
  }) => {
    // A name with no space to break at, the tender's sentence beside a tally,
    // and the sign-off's record.
    const widest: [string, MadeUpBidPage][] = [
      [
        "a long name",
        { ...BID_PAGES.limited, bid: { ...BID_PAGES.limited.bid, name: LONG_NAME_BIDS[1].name } },
      ],
      ["a review that is this person's", BID_PAGES.yours],
      ["signed off", BID_PAGES.signedOff],
    ];
    for (const [what, made] of widest) {
      await shown(page, made);
      for (const width of [320, 760, 1120, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await widthFindings(page), `${what}, at ${width} px`).toEqual([]);
      }
    }
  });

  test("every step says done, now or later before its name, and one step is the current one", async ({
    page,
  }) => {
    await shown(page, BID_PAGES.yours);
    const steps = trail(page).getByRole("listitem");
    await expect(steps).toHaveCount(8);
    const starts = (await steps.allTextContents()).map((text) => text.split(":")[0]);
    expect(starts).toEqual(["Done", "Done", "Now", "Later", "Later", "Later", "Later", "Later"]);
    await expect(steps.nth(2)).toContainText("Now: Compliance");
    await expect(trail(page).locator('[aria-current="step"]')).toHaveCount(1);
    await expect(steps.nth(2)).toHaveAttribute("aria-current", "step");
  });

  test("a count that moves says nothing, and a new large line is said once", async ({ page }) => {
    const made: MadeUpBidPage = structuredClone(BID_PAGES.working);
    await shown(page, made);
    const progress = page.getByRole("progressbar", { name: "Parts of the tender read" });
    await expect(progress).toHaveAttribute("aria-valuenow", "12");
    const before = await said(page).allTextContents();

    // Progress sends no message: the page asks by itself, and finds 18.
    made.bid.run!.extraction = { done: 18, total: 30 };
    await expect(progress).toHaveAttribute("aria-valuenow", "18", { timeout: 30_000 });
    await expect(page.getByText("18 of 30 parts")).toBeVisible();
    expect(await said(page).allTextContents()).toEqual(before);

    // The run moves on to its next step: the large line changes, and is said.
    made.bid.run = { status: "running", step: "running_specialists" };
    made.bid.phase = 2;
    const next =
      "TenderOS is checking compliance, the team and pricing. Nothing for you to do now.";
    await expect(largeLine(page)).toHaveText(next, { timeout: 30_000 });
    await expect(said(page)).toContainText(next);
  });

  test("after Approve and carry on, focus is on the large line", async ({ page }) => {
    const made: MadeUpBidPage = structuredClone(BID_PAGES.spendMine);
    await shown(page, made, {
      // Approved: the run carries on with its next step.
      decide: () => {
        made.reviews = made.reviews!.map((review): MadeUpReview =>
          review.type === "cost_budget"
            ? {
                ...review,
                status: "approved",
                by: { name: "Asha Rao", me: true },
                when: [0, "15:10"],
              }
            : review,
        );
        made.bid.run = { status: "running", step: "running_specialists" };
      },
    });

    await keyTo(page, 'button "Approve and carry on"');
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Approve and carry on" })).toHaveCount(0);
    await expect(largeLine(page)).toHaveText(
      "TenderOS is checking compliance, the team and pricing. Nothing for you to do now.",
    );
    await expect(largeLine(page)).toBeFocused();
  });
});

// The question a button asks, by its accessible name.
const question = (page: Page, name: string): Locator => page.getByRole("group", { name });

test("a real bid, by keyboard alone: started, cancelled, started again, and the review arrives by itself", async ({
  page,
}) => {
  test.setTimeout((isLiveProviderRun(process.env) ? 60 : 20) * 60_000);
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto("/");
  const { name, tenderId } = await readyBid(page);
  const runs: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/workflow-runs")) {
      runs.push(request.url());
    }
  });

  await page.goto(`/tenders/${tenderId}`);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(largeLine(page)).toHaveText("Ready when you are, Asha.");
  await expect(largeLine(page).locator("mark")).toHaveText("Ready when you are");

  // Start: the button leaves with the state, and focus goes to the large
  // line, not to the top of the page.
  await keyTo(page, 'button "Start the run"');
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Start the run" })).toHaveCount(0);
  await expect(largeLine(page)).toBeFocused();
  await expect(largeLine(page)).toContainText("Nothing for you to do now.");
  await expect(largeLine(page).locator("mark")).toHaveCount(0);
  expect(runs).toHaveLength(1);

  // Cancel asks first; "Cancel the run" does it, and focus is on the line.
  await keyTo(page, 'button "Cancel this run"');
  await page.keyboard.press("Enter");
  const asked = question(page, "Cancel this run?");
  await expect(asked).toBeVisible();
  await keyTo(page, 'button "Cancel the run"');
  await page.keyboard.press("Enter");
  await expect(largeLine(page)).toHaveText("This run was cancelled.");
  await expect(asked).toHaveCount(0);
  await expect(largeLine(page)).toBeFocused();
  await expect(said(page)).toContainText("This run was cancelled.");

  // A new run, and then nothing is pressed: the page follows the run to its
  // first review, with no reload.
  await keyTo(page, 'button "Start a new run"');
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Start a new run" })).toHaveCount(0);
  await expect(largeLine(page)).toBeFocused();
  expect(runs).toHaveLength(2);

  const needsYou = "Asha, the requirements need you.";
  await expect(largeLine(page)).toHaveText(needsYou, {
    timeout: (isLiveProviderRun(process.env) ? 30 : 10) * 60_000,
  });
  await expect(largeLine(page).locator("mark")).toHaveText("the requirements need you");
  await expect(said(page)).toContainText(needsYou);
  await expect(trail(page).locator('[aria-current="step"]')).toContainText("Now: Requirements");

  // The review's button is the way on.
  await keyTo(page, 'link "Review the requirements"');
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/tenders/${tenderId}/requirements`);
});
