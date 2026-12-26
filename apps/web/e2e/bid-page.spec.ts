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
// test can change, on the Bid page, Edit details and the full history. The
// last runs a real bid on the stack, by keyboard alone; how a real bid is
// edited and ends is in bid-ending.spec.ts.

const largeLine = (page: Page) => page.locator("#bid-now-line");
// What the page tells a screen reader, in the shell's one status region.
const said = (page: Page) => page.getByRole("status");
const trail = (page: Page) => page.getByRole("region", { name: "The bid, start to finish" });

type Hears = typeof globalThis & { heard?: string[] };

// Everything the page tells a screen reader from here on, in order: each
// message is a new element in the shell's region. Until the page is loaded
// again.
async function listenOn(page: Page): Promise<() => Promise<string[]>> {
  await page.locator('[role="status"].visually-hidden').evaluate((region) => {
    const heard: string[] = [];
    (globalThis as Hears).heard = heard;
    new MutationObserver((changes) => {
      for (const { addedNodes } of changes) {
        for (const node of addedNodes) heard.push(node.textContent ?? "");
      }
    }).observe(region, { childList: true });
  });
  return () => page.evaluate(() => (globalThis as Hears).heard ?? []);
}

// How often a part of the page says "sign-off", and the texts that have it on
// two lines. By the drawn text, so it does not matter how the word is kept
// whole. Runs in the page.
function signOffLines(part: HTMLElement): { words: number; onTwo: string[] } {
  let words = 0;
  const onTwo: string[] = [];
  const texts = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const text = texts.currentNode as Text;
    for (const { index } of text.data.matchAll(/sign-off/gi)) {
      const word = document.createRange();
      word.setStart(text, index);
      word.setEnd(text, index + "sign-off".length);
      words += 1;
      const tops = new Set([...word.getClientRects()].map((box) => Math.round(box.top)));
      if (tops.size > 1) onTwo.push(text.data);
    }
  }
  return { words, onTwo };
}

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
      ["a pack that is out of date", BID_PAGES.packOld],
      ["a pack that is not what was signed off", BID_PAGES.packChanged],
    ];
    const fits = async (what: string) => {
      for (const width of [320, 760, 1120, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await widthFindings(page), `${what}, at ${width} px`).toEqual([]);
      }
    };
    for (const [what, made] of widest) {
      await shown(page, made);
      await fits(what);
    }

    await shown(page, BID_PAGES.won);
    await page.getByRole("button", { name: "Marked by mistake? Change it" }).click();
    await fits("a won bid with its choices open");

    // The other two pages, with a name that has no space to break at, typed
    // and stored.
    const named: MadeUpBidPage = structuredClone(BID_PAGES.closed);
    named.bid.name = LONG_NAME_BIDS[1].name;
    await page.goto(`${BID_PATH}/history`);
    await showBid(page, named);
    await page.getByRole("button", { name: "Show earlier" }).click();
    await expect(page.getByText("created the bid")).toBeVisible();
    await fits("the full history");

    await page.goto(`${BID_PATH}/edit`);
    await showBid(page, {
      ...BID_PAGES.theirs,
      bid: { ...BID_PAGES.theirs.bid, name: named.bid.name },
    });
    await page.getByLabel("Bid name").fill(`${named.bid.name}${named.bid.name}`);
    await page.getByLabel("Due date").fill("2027-01-15");
    await page.getByRole("button", { name: "Withdraw the bid" }).click();
    await expect(page.getByRole("group", { name: "Withdraw this bid?" })).toBeVisible();
    await fits("Edit details with two changes and a question");
  });

  test('"sign-off" is never broken over two lines, anywhere on the page', async ({ page }) => {
    const { signOffYours, theirs, yours } = BID_PAGES;
    const manager = { role: "bid_manager" } as const;
    const unread = { reads: "report fails" } as const;
    const hasChanged = "The bid has changed since TenderOS last worked out";
    const whenOpened = "critical or major left open when the sign-off opened.";
    // Each state, with words that only it has.
    const states: [string, MadeUpBidPage, Parameters<typeof showBid>[2], string][] = [
      ["this person's", signOffYours, {}, "Three things block the sign-off."],
      ["changed", { ...signOffYours, changedSinceReport: true }, {}, hasChanged],
      ["not read", signOffYours, unread, "When it opened, three things blocked"],
      ["somebody else's", theirs, manager, "It is theirs to sign the bid off"],
      ["theirs, changed", { ...theirs, changedSinceReport: true }, manager, hasChanged],
      ["theirs, not read", theirs, { ...manager, ...unread }, whenOpened],
      ["another review", yours, {}, "It can stop the sign-off."],
    ];
    const broken: string[] = [];
    for (const [state, made, options, says] of states) {
      await shown(page, made, options);
      await expect(page.getByRole("main")).toContainText(says);
      for (let width = 320; width <= 420; width += 4) {
        await page.setViewportSize({ width, height: 844 });
        const { words, onTwo } = await page.getByRole("main").evaluate(signOffLines);
        expect(words, "the page says it").toBeGreaterThan(0);
        broken.push(...onTwo.map((text) => `${state}, at ${width} px: ${text}`));
      }
    }
    expect(broken).toEqual([]);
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

  test("a pack is made and the bid is sent in: one thing said for each, and focus on the line", async ({
    page,
  }) => {
    const made: MadeUpBidPage = {
      ...structuredClone(BID_PAGES.signedOff),
      makes: { by: { name: "Asha Rao" }, when: [0, "14:00"] },
    };
    await shown(page, made);
    const heard = await listenOn(page);

    // The large line stays as it was, so what is said is that the pack is
    // ready. The button that was pressed goes with it.
    await keyTo(page, 'button "Make the pack"');
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Download the pack" })).toBeVisible();
    await expect(largeLine(page)).toHaveText("It is signed off, Asha. Now send it in.");
    await expect(largeLine(page)).toBeFocused();
    await expect.poll(heard).toEqual(["The pack is ready."]);

    await keyTo(page, 'button "Mark as submitted"');
    await page.keyboard.press("Enter");
    await expect(largeLine(page)).toHaveText("This bid is in, Asha.");
    await expect(largeLine(page)).toBeFocused();
    await expect.poll(heard).toEqual(["The pack is ready.", "This bid is in, Asha."]);
    await expect(page.getByText("You marked it submitted at 14:00 today")).toBeVisible();
  });

  test("a win marked by mistake is changed from the same place", async ({ page }) => {
    await shown(page, structuredClone(BID_PAGES.won));
    await expect(largeLine(page).locator("mark")).toHaveText("won this one");
    const heard = await listenOn(page);

    // Escape leaves it as it was, with focus back on the button.
    await keyTo(page, 'button "Marked by mistake? Change it"');
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "What should it say instead?" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Marked by mistake? Change it" })).toBeFocused();

    await page.keyboard.press("Enter");
    await keyTo(page, 'button "Lost"');
    await page.keyboard.press("Enter");
    await expect(largeLine(page)).toHaveText("Not this time, Asha.");
    await expect(largeLine(page)).toBeFocused();
    await expect(largeLine(page).locator("mark")).toHaveCount(0);
    await expect.poll(heard).toEqual(["Not this time, Asha."]);
  });

  test("saved, and withdrawn, from Edit details: the Bid page opens on its large line", async ({
    page,
  }) => {
    const made: MadeUpBidPage = structuredClone(BID_PAGES.yours);
    await shown(page, made);
    const heard = await listenOn(page);
    const edit = page.getByRole("link", { name: "Edit details" });

    await edit.click();
    await page.getByLabel("Tender number").fill("KMRC/S&T/2026/15");
    await keyTo(page, 'button "Save the change"');
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(BID_PATH);
    await expect(page.getByText("KMRC/S&T/2026/15")).toBeVisible();
    await expect(largeLine(page)).toBeFocused();
    await expect.poll(heard).toEqual(["Saved."]);

    await edit.click();
    // Tab only once the form is there: a page still loading moves the focus.
    await expect(page.getByRole("button", { name: "Withdraw the bid" })).toBeVisible();
    await keyTo(page, 'button "Withdraw the bid"');
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Keep going" })).toBeFocused();
    await keyTo(page, 'button "Withdraw it and cancel the run"');
    await page.keyboard.press("Enter");
    const line = "You stepped back from this one, Asha.";
    await expect(page).toHaveURL(BID_PATH);
    await expect(largeLine(page)).toHaveText(line);
    await expect(largeLine(page)).toBeFocused();
    await expect.poll(heard).toEqual(["Saved.", line]);
    await expect(page.getByText("Never decided")).toBeVisible();
  });

  // The run reaches the sign-off while the form is open, so each first press
  // brings something new: nobody has read it 150 ms later.
  test("the second press of a double click answers no question and saves no change that is new to it", async ({
    page,
  }) => {
    const made: MadeUpBidPage = structuredClone(BID_PAGES.yours);
    const moveOn = () => {
      made.bid.run = { ...BID_PAGES.theirs.bid.run };
      made.reviews = structuredClone(BID_PAGES.theirs.reviews);
    };
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "PATCH" || request.url().endsWith("/cancel")) {
        sent.push(request.method());
      }
    });
    const twice = async (name: string) => {
      const box = (await page.getByRole("button", { name }).boundingBox())!;
      const at = [box.x + box.width / 2, box.y + box.height / 2] as const;
      await page.mouse.click(...at);
      await page.waitForTimeout(150);
      await page.mouse.click(...at);
    };
    await page.goto(`${BID_PATH}/edit`);
    const opened = async () => {
      Object.assign(made, structuredClone(BID_PAGES.yours));
      await showBid(page, made);
      await page.getByRole("button", { name: "Withdraw the bid" }).waitFor();
    };
    const question = page.getByRole("group", { name: "Withdraw this bid?" });
    const isNew = "Its run moved on while this was open, so this is a new question.";
    const yes = "Withdraw it and cancel the run";

    await test.step("by mouse", async () => {
      await opened();
      await page.getByRole("button", { name: "Withdraw the bid" }).click();
      await page.getByRole("button", { name: yes }).scrollIntoViewIfNeeded();
      moveOn();
      await twice(yes);
      await expect(question).toContainText(isNew);
      await expect(page.getByRole("button", { name: "Keep going" })).toBeFocused();
    });

    await test.step("by keyboard: the focus is on the safe answer, which is not pressed either", async () => {
      await opened();
      await page.getByRole("button", { name: "Withdraw the bid" }).press("Enter");
      await page.getByRole("button", { name: yes }).focus();
      const heard = await listenOn(page);
      moveOn();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      await page.keyboard.press("Enter");
      await expect(question).toContainText(isNew);
      await expect(page.getByRole("button", { name: "Keep going" })).toBeFocused();
      expect(await heard()).toEqual([isNew]);
    });

    await test.step("on Save: the warning is read before the change is saved", async () => {
      await opened();
      await page.getByLabel("Due date").fill("2027-01-15");
      moveOn();
      await twice("Save the change");
      const stop = page.getByRole("group", { name: /^The bid moved on while you were here\./ });
      await expect(stop).toBeFocused();
      expect(sent).toEqual([]);
      await page.waitForTimeout(600);
      await page.getByRole("button", { name: "Save the change" }).click();
      await expect(page).toHaveURL(BID_PATH);
      expect(sent).toEqual(["PATCH"]);
    });
  });

  test("Show earlier says how many came, and keeps focus where the reading goes on", async ({
    page,
  }) => {
    // Three pages: a detail edited on each of 30 days more.
    const made: MadeUpBidPage = structuredClone(BID_PAGES.closed);
    for (let day = 21; day <= 50; day += 1) {
      made.history!.push({
        by: { name: "Kavya Nair" },
        did: { bid_details_edited: 1 },
        when: [day, "10:00"],
      });
    }
    await page.goto(`${BID_PATH}/history`);
    await showBid(page, made);
    const entries = page.locator("main li");
    await expect(entries).toHaveCount(20);
    const heard = await listenOn(page);

    const earlier = page.getByRole("button", { name: "Show earlier" });
    await keyTo(page, 'button "Show earlier"');
    await page.keyboard.press("Enter");
    await expect(entries).toHaveCount(40);
    await expect(earlier).toBeFocused();
    await expect
      .poll(heard)
      .toEqual([expect.stringMatching(/^20 more, back to \d+ \w+( \d+)?\.$/)]);

    // The last part takes the button away: focus is on its first entry.
    await page.keyboard.press("Enter");
    await expect(earlier).toHaveCount(0);
    await expect(entries.nth(40)).toBeFocused();
    const said = await heard();
    expect(said).toHaveLength(2);
    expect(said[1]).toMatch(/^\d+ more, back to \d+ \w+( \d+)?\. That is all of it\.$/);
    // A day that goes on over two parts has one heading.
    const days = await page.locator("main h2").allTextContents();
    expect(new Set(days).size).toBe(days.length);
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
