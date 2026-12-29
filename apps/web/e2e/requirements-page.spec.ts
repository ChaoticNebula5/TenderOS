import type { Page } from "@playwright/test";

import { DECISION, apiGet, gatesOf, waitForReview } from "./support/bid.js";
import { widthFindings } from "./support/checks.js";
import { fileRow, sentByTheClient } from "./support/documents.js";
import { expect, test } from "./support/harnessTest.js";
import { BID_PATH } from "./support/madeUpBid.js";
import { madeUpPdf } from "./support/madeUpPdf.js";
import { REQUIREMENTS_PAGES, showRequirements } from "./support/madeUpRequirements.js";
import { addPerson, registerPerson } from "./support/people.js";
import {
  askInBar,
  askToSendBack,
  finishRequirements,
  openRequirements,
  openRow,
  pageTitle,
  pressInRow,
  requirementRow,
  requirementsBar,
} from "./support/requirements.js";
import { isLiveProviderRun } from "./support/runWait.js";

// The Requirements page on a real bid, against the api on the stack: a person
// corrects one, makes one optional, sets one aside and brings it back, meets a
// colleague's change, sends the review back, finishes it, and has the tender
// replaced afterwards. Then, on made-up answers, what needs a browser and no
// api: a double click, the widths between the harness's two, and where the bar
// stands. The words of every other case are unit tests; how the page looks is
// harness.spec.ts's.
//
// The tender is made up here, with the two sentences the fake model always
// lists. It would list them for any file, so that the band stands on them
// proves the page's part and not the model's.

const SERVICE = "The bidder shall provide the requested service.";
const LEAD = "The bidder shall name a qualified delivery lead.";
const CORRECTED = "The bidder shall provide the requested service for two years.";
const MINE = "The bidder shall provide the requested service for three years.";
const NOTE = "Read the first page again for the length of the service.";

const page1 = ["Depot lighting works", SERVICE, LEAD, "Work is done by night."];
const TENDER = madeUpPdf("Depot_lighting_works.pdf", [page1]);
const TENDER_AGAIN = madeUpPdf("Depot_lighting_works_2.pdf", [
  [...page1, "The depot is lit all year."],
]);

const cited = (page: Page) => page.locator("mark.paper-figure__cited");
const marked = (page: Page) => pageTitle(page).locator("mark");
// Older than the 10 seconds for which the page counts its own reading as new.
const LONGER_THAN_FRESH_MS = 10_500;

type Row = { id: string; display_code: string; requirement_text: string; mandatory: boolean };

test("a real bid's requirements: corrected, set aside, changed by two people, sent back, finished, and its tender replaced", async ({
  page,
  trap,
}) => {
  test.skip(isLiveProviderRun(process.env), "the two requirements are the fake model's");
  test.setTimeout(20 * 60_000);
  // A press that finds nothing says so, and not after the whole 20 minutes.
  page.setDefaultTimeout(30_000);
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto("/tenders/new");
  await page.getByLabel("Bid name").waitFor();
  const vikram = await addPerson(page, trap, { role: "bid_manager", name: "Vikram Menon" });
  await page.getByLabel("Bid name").fill("Depot lighting");
  await page.getByRole("button", { name: "Create bid" }).click();
  await expect(page).toHaveURL(/\/tenders\/[0-9a-f-]{36}$/);
  const bid = new URL(page.url()).pathname;
  const tenderId = bid.split("/")[2];
  const listed = () => apiGet<Row[]>(page, `${bid}/requirements`);
  const one = async (code: string) => (await listed()).find((row) => row.display_code === code)!;

  await page.goto(`${bid}/requirements`);
  await expect(pageTitle(page)).toHaveText("Asha, nothing is taken out of this tender yet.");
  await page.goto(`${bid}/documents`);
  await sentByTheClient(page).locator('input[type="file"]').setInputFiles(TENDER);
  await expect(fileRow(page, TENDER.name).getByText("Read", { exact: true })).toBeVisible({
    timeout: 120_000,
  });
  await page.getByRole("link", { name: "Go to the bid and start" }).click();
  await page.getByRole("button", { name: "Start the run" }).click();
  await openRequirements(page, tenderId);

  await test.step("each has its own line of the tender in the band", async () => {
    await expect(pageTitle(page)).toHaveText("Asha, two requirements need your yes.");
    await expect(marked(page)).toHaveText("two requirements need your yes");
    for (const [code, line] of [
      ["TECH-001", SERVICE],
      ["STAFF-001", LEAD],
    ]) {
      await openRow(page, code);
      await expect(cited(page)).toHaveText(line);
    }
  });

  await test.step("one corrected: its line is still found, though the words differ now", async () => {
    const row = await openRow(page, "TECH-001");
    await row.getByRole("button", { name: "Change it" }).click();
    const words = row.getByLabel("What you have to meet");
    await expect(words).toBeFocused();
    await expect(words).toHaveValue(SERVICE);
    await words.fill(CORRECTED);
    await row.getByRole("button", { name: "Save" }).click();
    await expect(row).toContainText(CORRECTED);
    await expect(row).toContainText("Changed by you today.");
    await expect(cited(page)).toHaveText(SERVICE);
    expect((await one("TECH-001")).requirement_text).toBe(CORRECTED);
  });

  await test.step("one made optional, and it counts as optional", async () => {
    const row = await openRow(page, "STAFF-001");
    await row.getByRole("button", { name: "Change it" }).click();
    await row.getByRole("radio", { name: "No, it is optional" }).check();
    await row.getByRole("button", { name: "Save" }).click();
    await expect(row).toContainText("STAFF-001 · Optional");
    await expect(page.getByRole("button", { name: "Optional 1" })).toBeVisible();
    expect((await one("STAFF-001")).mandatory).toBe(false);
    await expect(pageTitle(page)).toHaveText("Asha, the review needs your yes.");
  });

  await test.step("one set aside and brought back, with the way back under the hand", async () => {
    const row = await openRow(page, "TECH-001");
    const back = row.getByRole("button", { name: "Bring it back" });
    await pressInRow(row, "Set it aside", back);
    await expect(back).toBeFocused();
    expect((await listed()).map((each) => each.display_code)).toEqual(["STAFF-001"]);

    // It is still there for whoever opens the page next.
    await page.reload();
    await openRow(page, "TECH-001");
    await expect(page.getByRole("heading", { name: "Set aside" })).toBeVisible();
    await pressInRow(row, "Bring it back", row.getByRole("button", { name: "Change it" }));
    expect((await one("TECH-001")).requirement_text).toBe(CORRECTED);
  });

  await test.step("a colleague changes it under an open form: nothing is sent, and both changes are kept", async () => {
    const row = await openRow(page, "TECH-001");
    const words = row.getByLabel("What you have to meet");
    await pressInRow(row, "Change it", words);
    await words.fill(MINE);
    // What Vikram changes is another field than Asha's.
    const token = await vikram.page.evaluate(() => sessionStorage.getItem("tenderos_access_token"));
    const { id } = await one("TECH-001");
    const theirs = await vikram.page.request.patch(`/api/requirements/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { mandatory: false },
    });
    expect(theirs.ok()).toBe(true);
    await page.waitForTimeout(LONGER_THAN_FRESH_MS);

    const sent = changesSent(page);
    await row.getByRole("button", { name: "Save" }).click();
    const box = row.getByRole("group", {
      name: "Vikram Menon changed this while you were writing.",
    });
    await expect(box).toBeFocused();
    await expect(box).toContainText("No, it is optional");
    await expect(row.getByLabel("What you have to meet")).toHaveValue(MINE);
    expect(sent.length).toBe(0);

    await pressInRow(row, "Keep mine and save", row.getByText("Changed by you today."));
    expect(sent.length).toBe(1);
    const saved = await one("TECH-001");
    expect([saved.requirement_text, saved.mandatory]).toEqual([MINE, false]);
  });

  await test.step("sent back with a note: it opens again by itself, with every change still there", async () => {
    const question = await askToSendBack(page);
    await question.getByLabel("What to look at again").fill(NOTE);
    await question.getByRole("button", { name: "Send back" }).click();
    // Nothing is reloaded: the page hears that the tender is read.
    const main = page.getByRole("main");
    await expect(main).toContainText("You sent this review back with this note:", {
      timeout: 120_000,
    });
    await expect(main).toContainText(NOTE);
    await expect(pageTitle(page)).toHaveText("Asha, the review needs your yes.");
    expect((await gatesOf(page, tenderId)).map((gate) => gate.status).sort()).toEqual([
      "changes_requested",
      "pending",
    ]);
    const kept = (await listed()).map((row) => [
      row.display_code,
      row.requirement_text,
      row.mandatory,
    ]);
    expect(kept).toEqual([
      ["STAFF-001", LEAD, false],
      ["TECH-001", MINE, false],
    ]);
    await expect(requirementRow(page, "TECH-001")).toContainText(MINE);
    await expect(requirementRow(page, "TECH-001")).toContainText("Changed by you");
  });

  await test.step("finished, and the Bid page says who and when", async () => {
    await finishRequirements(page);
    await expect(pageTitle(page)).toBeFocused();
    await page.goto(bid);
    const step = page
      .getByRole("region", { name: "The bid, start to finish" })
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: "Requirements" }) });
    await expect(step).toContainText("Done: Requirements");
    await expect(step).toContainText(/You confirmed them at \d\d:\d\d today\./);
  });

  await test.step("the tender replaced afterwards: both need another look, and still hold", async () => {
    await waitForReview(page, tenderId, "compliance_review");
    await page.goto(`${bid}/documents`);
    await page.getByRole("button", { name: `Change ${TENDER.name}` }).click();
    const choosing = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Replace it" }).click();
    await (await choosing).setFiles(TENDER_AGAIN);
    await page
      .getByRole("group", { name: `Put ${TENDER_AGAIN.name} in its place?` })
      .getByRole("button", { name: "Replace it" })
      .click();
    await expect(fileRow(page, TENDER_AGAIN.name)).toContainText("version 2");

    await page.goto(`${bid}/requirements`);
    await expect(marked(page)).toHaveText("two requirements need another look");
    const row = await openRow(page, "TECH-001");
    await expect(row).toContainText("Its file was replaced.");
    await expect(page.getByRole("button", { name: "Open p. 1 of the old version" })).toBeVisible();
    await expect(cited(page)).toHaveText(SERVICE);
    for (const code of ["TECH-001", "STAFF-001"]) {
      const still = await openRow(page, code);
      await pressInRow(still, "It still holds", still.getByText(/^Confirmed by you\b/).first());
    }
    await expect(pageTitle(page)).toHaveText("The requirements are confirmed.");
    await expect(marked(page)).toHaveCount(0);
  });
});

// The changes and decisions this page sends from now on.
function changesSent(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() === "PATCH" || DECISION.test(pathname)) sent.push(request.method());
  });
  return sent;
}

// Everything below is answered in this browser (support/madeUpRequirements.ts).

const PAGE_PATH = `${BID_PATH}/requirements`;
const HELD_MS = 550;

for (const width of [1440, 800, 380]) {
  test(`a double click decides nothing that nobody has read, at ${width} px`, async ({ page }) => {
    await registerPerson(page.context(), {
      name: "Asha Rao",
      organization: "Konark Infra Systems",
    });
    await page.goto(PAGE_PATH);
    await page.setViewportSize({ width, height: 900 });

    for (const [opens, asks, safe] of [
      ["Finish review", "Finish the requirements review?", "Not yet"],
      ["Send back", "Send it back for another reading?", "Keep working"],
      ["Stop the bid", "Stop this bid?", "Keep working"],
    ]) {
      await showRequirements(page, REQUIREMENTS_PAGES.nothingLeft);
      const sent = changesSent(page);
      await requirementsBar(page).getByRole("button", { name: opens, exact: true }).dblclick();
      await expect(requirementsBar(page).getByRole("group", { name: asks })).toBeVisible();
      await page.waitForTimeout(HELD_MS);
      await expect(requirementsBar(page).getByRole("group", { name: asks })).toBeVisible();
      expect(sent, opens).toEqual([]);

      // The buttons come back under the hand, and none of them asks anything.
      await requirementsBar(page).getByRole("button", { name: safe, exact: true }).dblclick();
      await expect(requirementsBar(page).getByRole("group"), safe).toHaveCount(0);
      await page.waitForTimeout(HELD_MS);
      await expect(requirementsBar(page).getByRole("group"), safe).toHaveCount(0);
      expect(sent, safe).toEqual([]);
    }

    // In the list: the next row opens by itself, and stays open and unanswered.
    for (const press of ["a double click", "Enter twice"]) {
      await showRequirements(page, REQUIREMENTS_PAGES.needsALook);
      const sent = changesSent(page);
      await page.waitForTimeout(HELD_MS);
      const right = requirementRow(page, "EXP-002").getByRole("button", {
        name: "It is right as it is",
      });
      if (press === "a double click") await right.dblclick();
      else {
        await right.focus();
        await page.keyboard.press("Enter");
        const next = requirementRow(page, "COM-002").getByRole("button", { name: "COM-002" });
        await expect(next).toBeFocused();
        await page.keyboard.press("Enter");
      }
      const next = requirementRow(page, "COM-002");
      await expect(next.getByRole("button", { name: "It is mandatory" })).toBeVisible();
      await page.waitForTimeout(HELD_MS);
      await expect(next.getByRole("button", { name: "It is mandatory" })).toBeVisible();
      await expect(next).toContainText("May be optional");
      expect(sent, press).toEqual(["PATCH"]);
    }
  });
}

const WIDTHS = [320, 380, 480, 640, 760, 800, 959, 960, 1024, 1280, 1440, 1920];

test("at every width nothing scrolls sideways", async ({ page }) => {
  test.setTimeout(4 * 60_000);
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto(PAGE_PATH);
  const atEveryWidth = async (what: string) => {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      expect(await widthFindings(page), `${what}, sideways at ${width}`).toEqual([]);
    }
  };

  // The longest words, names and places there are.
  await showRequirements(page, REQUIREMENTS_PAGES.many);
  await atEveryWidth("300 requirements");
  await showRequirements(page, REQUIREMENTS_PAGES.needsALook);
  await pressInRow(
    requirementRow(page, "EXP-002"),
    "Correct it",
    page.getByLabel("What you have to meet"),
  );
  await atEveryWidth("the form");
  for (const [opens, asks] of [
    ["Stop the bid", "Stop this bid?"],
    ["Send back", "Send it back for another reading?"],
  ]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    const question = await askInBar(page, opens, asks);
    await atEveryWidth(asks);
    await question.getByRole("button", { name: "Keep working" }).click();
    await page.waitForTimeout(HELD_MS);
  }
});

test("on a page with little on it the bar stands at the foot of the window", async ({ page }) => {
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto(PAGE_PATH);
  await showRequirements(page, REQUIREMENTS_PAGES.nothingFound);
  await expect(pageTitle(page)).toHaveText("Asha, the review needs you.");
  // At 760 and under it is in the flow, and still ends the page.
  for (const [width, height] of [
    [1440, 900],
    [800, 1000],
    [380, 844],
  ]) {
    await page.setViewportSize({ width, height });
    const foot = await requirementsBar(page).evaluate(
      (bar) => document.documentElement.clientHeight - bar.getBoundingClientRect().bottom,
    );
    expect(Math.abs(foot), `under the bar at ${width}`).toBeLessThan(1);
  }
});
