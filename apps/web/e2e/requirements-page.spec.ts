import type { Page } from "@playwright/test";

import { DECISION, apiGet, gatesOf, waitForReview } from "./support/bid.js";
import { widthFindings } from "./support/checks.js";
import { fileRow, sentByTheClient } from "./support/documents.js";
import { expect, test } from "./support/harnessTest.js";
import { BID_PATH } from "./support/madeUpBid.js";
import { madeUpPdf } from "./support/madeUpPdf.js";
import { REQUIREMENTS_PAGES, showRequirements } from "./support/madeUpRequirements.js";
import type { RequirementsPage } from "./support/madeUpRequirements.js";
import { addPerson, registerPerson } from "./support/people.js";
import {
  askInBar,
  askToSendBack,
  changesSent as everyChangeSent,
  finishRequirements,
  openRequirements,
  openRow,
  pageTitle,
  pressInRow,
  pressTwice,
  requirementRow,
  requirementsBar,
} from "./support/requirements.js";
import { isLiveProviderRun } from "./support/runWait.js";

// The Requirements page on a real bid, against the api on the stack: a person
// corrects one, makes one optional, sets one aside and brings it back, meets a
// colleague's change, sends the review back, finds one in a list of 62, splits
// one and joins two, finishes it, and has the tender replaced afterwards. Then,
// on made-up answers, what needs a browser and no api: a double click, the
// widths between the harness's two, and where the bar stands. The words of every
// other case are unit tests; how the page looks is harness.spec.ts's.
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

type Row = {
  id: string;
  display_code: string;
  requirement_text: string;
  category: string;
  mandatory: boolean;
};
const asItWas = ({ display_code, requirement_text, category, mandatory }: Row) => [
  display_code,
  requirement_text,
  category,
  mandatory,
];

// 61 parts, each with its own words. One of them is found by its words.
const CABIN = "The signalling cabin shall have emergency lighting.";
const SIXTY_ONE = Array.from({ length: 61 }, (_, at) =>
  at === 39 ? CABIN : `Bay ${at + 1} of the depot shall be lit by night.`,
);
const THREE_PARTS = [
  "The bidder shall provide the requested service by night.",
  "The service shall run for three years.",
  "The service shall start in April.",
];
const JOINED = "The bidder shall provide the requested service by night, from April.";

test("a real bid's requirements: corrected, set aside, changed by two people, sent back, found among 62, split, joined, finished, and its tender replaced", async ({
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
  // By the api and not by a button, as the person on this page.
  const post = async <T>(at: string, data: object): Promise<T> => {
    const token = await page.evaluate(() => sessionStorage.getItem("tenderos_access_token"));
    const answer = await page.request.post(`/api${at}`, {
      headers: { Authorization: `Bearer ${token}` },
      data,
    });
    expect(answer.ok(), `a change answered ${answer.status()}`).toBe(true);
    return (await answer.json()) as T;
  };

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

  // The search is there from 61 on, and this tender gives two. So 61 are made
  // here by the api, and joined again by it.
  await test.step("a list of 62: one found by its words, all by their page, and a jump", async () => {
    const before = await listed();
    const lead = await one("STAFF-001");
    const parts = await post<Row[]>(`/requirements/${lead.id}/split`, {
      expected_text: lead.requirement_text,
      new_items: SIXTY_ONE.map((words) => ({ requirement_text: words })),
    });
    expect(parts).toHaveLength(61);

    await page.reload();
    const rows = page.locator(".requirement__row");
    await expect(rows).toHaveCount(62);
    const find = page.getByRole("searchbox", { name: "Find a requirement" });
    await find.pressSequentially("emergency");
    await expect(page.locator(".find-row__line")).toContainText("1 of 62 says “emergency”.");
    await expect(rows).toHaveCount(1);
    // By its keys: Down goes to the one that was found, Enter opens it.
    await find.press("ArrowDown");
    await expect(rows).toBeFocused();
    await expect(rows).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Enter");
    await expect(requirementRow(page, parts[39].display_code)).toContainText(CABIN);
    // The page of the one it was a part of. No line there says these words.
    await expect(page.locator(".paper-figure")).toContainText(LEAD);
    await expect(cited(page)).toHaveCount(0);

    await find.fill("p. 1");
    await expect(page.locator(".find-row__line")).toContainText("62 of 62 come from p. 1.");
    await find.fill("p. 2");
    await expect(
      page.getByRole("heading", { name: "No requirement came from p. 2." }),
    ).toBeVisible();
    await find.press("Escape");
    await expect(rows).toHaveCount(62);

    await page.getByRole("button", { name: "Jump to", exact: true }).click();
    await page
      .locator(".jump-to__panel")
      .getByRole("button", { name: "Your people 61", exact: true })
      .click();
    const heading = page.getByRole("heading", { name: "Your people" });
    await expect(heading).toBeFocused();
    const under = await heading.evaluate(
      (el) =>
        el.getBoundingClientRect().top -
        document.querySelector(".find-row")!.getBoundingClientRect().bottom,
    );
    expect(under, "the heading is clear of the row with the search").toBeGreaterThanOrEqual(0);

    await post(`/requirements/merge`, {
      requirement_ids: parts.map(({ id }) => id),
      merged_text: lead.requirement_text,
      category: lead.category,
      mandatory: lead.mandatory,
    });
    expect((await listed()).map(asItWas)).toEqual(before.map(asItWas));
    await page.reload();
    await expect(rows).toHaveCount(2);
    await expect(find).toHaveCount(0);
  });

  await test.step("one made into three, and two of them into one, by the page's own buttons", async () => {
    const sent = everyChangeSent(page);
    const sentWith = (field: string) => sent.filter((each) => each.includes(`"${field}"`)).length;
    const row = await openRow(page, "TECH-001");
    await pressInRow(row, "Split it", row.getByLabel("First part"));
    await pressInRow(row, "Add a part", row.getByLabel("Third part", { exact: true }));
    for (const [at, part] of ["First part", "Second part", "Third part"].entries()) {
      await row.getByLabel(part, { exact: true }).fill(THREE_PARTS[at]);
    }
    const made = row.getByText("The new parts are TECH-002 and TECH-003, right under it.");
    await pressInRow(row, "Split it", made);
    expect(sentWith("expected_text")).toBe(1);
    await expect(page.locator(".requirement__row")).toHaveCount(4);
    expect(
      (await listed())
        .filter((each) => each.display_code.startsWith("TECH"))
        .map((each) => each.requirement_text),
    ).toEqual(THREE_PARTS);

    await pressInRow(row, "Join it", row.getByText("Join it with which one?"));
    await page.waitForTimeout(HELD_MS);
    await row.getByRole("radio", { name: /TECH-003/ }).check();
    await expect(row).toContainText("This cannot be undone. TECH-003 is deleted.");
    await row.getByLabel("What the one requirement says").fill(JOINED);
    await pressInRow(row, "Join them", row.getByText("TECH-003 is part of it now."));
    expect(sentWith("requirement_ids")).toBe(1);
    await expect(page.locator(".requirement__row")).toHaveCount(3);
    expect((await listed()).map((each) => [each.display_code, each.requirement_text])).toEqual([
      ["STAFF-001", LEAD],
      ["TECH-001", JOINED],
      ["TECH-002", THREE_PARTS[1]],
    ]);

    // The same for whoever opens the page next, its page of the tender too.
    await page.reload();
    await expect(page.getByRole("button", { name: "All 3" })).toBeVisible();
    await expect(pageTitle(page)).toHaveText("Asha, the review needs your yes.");
    for (const code of ["TECH-001", "TECH-002"]) {
      await openRow(page, code);
      await expect(page.locator(".paper-figure")).toContainText(SERVICE);
    }
  });

  await test.step("finished with the number that is left, and the Bid page says who and when", async () => {
    await finishRequirements(page, "TenderOS checks compliance against these three.");
    await expect(pageTitle(page)).toBeFocused();
    await page.goto(bid);
    const step = page
      .getByRole("region", { name: "The bid, start to finish" })
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: "Requirements" }) });
    await expect(step).toContainText("Done: Requirements");
    await expect(step).toContainText(/You confirmed them at \d\d:\d\d today\./);
  });

  await test.step("the tender replaced afterwards: all three need another look, and still hold", async () => {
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
    await expect(marked(page)).toHaveText("three requirements need another look");
    const row = await openRow(page, "TECH-001");
    await expect(row).toContainText("Its file was replaced.");
    await expect(page.getByRole("button", { name: "Open p. 1 of the old version" })).toBeVisible();
    await expect(cited(page)).toHaveText(SERVICE);
    for (const code of ["TECH-001", "TECH-002", "STAFF-001"]) {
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

// ------------------------------------------------------------ "Split it" and "Join it"

// A join deletes a requirement and nothing brings it back, so no press may send
// one that the person did not mean for "Join them". Each press here is a real
// double click, and what is counted is every request that is not a GET.

const heldIsOver = (page: Page) => page.clock.fastForward(HELD_MS);

// What a press could have done to the page, all of it.
const pageStands = (page: Page) =>
  page.evaluate(() => ({
    open: [...document.querySelectorAll('.requirement__row[aria-expanded="true"]')].map(
      (row) => row.id,
    ),
    rows: document.querySelectorAll(".requirement__row").length,
    boxes: [...document.querySelectorAll<HTMLTextAreaElement>(".requirement-form textarea")].map(
      (box) => box.value,
    ),
    chosen: [...document.querySelectorAll(".requirement-form input:checked")].map(
      (input) => input.closest("label")!.textContent,
    ),
    says: [
      ...document.querySelectorAll('.requirement-form [role="alert"], .form-field__error'),
    ].map((words) => words.textContent),
    asked: document.querySelectorAll('.finish-bar [role="group"]').length,
  }));

const GUARANTEE =
  "The bidder must give bid security of ₹96 lakh as a bank guarantee valid for 225 days.";
const AMOUNT = "The bidder must give bid security of ₹96 lakh.";
const VALIDITY = "The bid security must be a bank guarantee valid for 225 days.";

for (const width of [1440, 800, 380]) {
  test(`a double click splits once and joins once, and only from the form, at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(3 * 60_000);
    await registerPerson(page.context(), {
      name: "Asha Rao",
      organization: "Konark Infra Systems",
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(PAGE_PATH);
    const sent = everyChangeSent(page);
    // Whatever is there, brought to the middle of the window first.
    const inRow = async (code: string, name: string) => {
      const button = requirementRow(page, code).getByRole("button", { name, exact: true });
      await button.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await heldIsOver(page);
      return button;
    };
    // A join reads both again before it is sent, so a second one would be late.
    const nothingGoes = () => expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    const openAt = async (code: string, made: RequirementsPage, saves?: "fails") => {
      await showRequirements(page, made, { saves });
      await openRow(page, code);
      await nothingGoes();
      sent.length = 0;
      return pageStands(page);
    };

    await test.step("opening and leaving a form does only that, wherever the button is pressed", async () => {
      const before = await openAt("ELIG-005", REQUIREMENTS_PAGES.nothingLeft);
      for (const [opens, leaves] of [
        ["Split it", "Keep it as one"],
        ["Join it", "Keep them apart"],
      ]) {
        for (const across of [0.1, 0.5, 0.9]) {
          const what = `"${opens}" at ${across}`;
          await pressTwice(page, await inRow("ELIG-005", opens), across);
          expect(await pageStands(page), what).toEqual({
            ...before,
            boxes: opens === "Split it" ? [GUARANTEE, GUARANTEE] : [],
          });
          // The second press takes no focus either.
          const row = requirementRow(page, "ELIG-005");
          await expect(
            opens === "Split it" ? row.getByLabel("First part") : row.getByRole("radio").first(),
            what,
          ).toBeFocused();
          await pressTwice(page, await inRow("ELIG-005", leaves), across);
          expect(await pageStands(page), `${what}, and "${leaves}"`).toEqual(before);
          expect(sent, what).toEqual([]);
        }
      }
    });

    await test.step("a part comes and goes one at a time", async () => {
      await (await inRow("ELIG-005", "Split it")).click();
      await pressTwice(page, await inRow("ELIG-005", "Add a part"));
      expect((await pageStands(page)).boxes).toHaveLength(3);
      await (await inRow("ELIG-005", "Add a part")).click();
      await pressTwice(page, await inRow("ELIG-005", "Take it away, the third part"));
      expect((await pageStands(page)).boxes).toHaveLength(3);
      // Three times what is wrong takes room over the buttons.
      await pressTwice(page, await inRow("ELIG-005", "Split it"));
      const { boxes, says } = await pageStands(page);
      expect([boxes.length, says.length]).toEqual([3, 3]);
      expect(sent).toEqual([]);
    });

    await test.step("one split is sent, and what it brings takes no press yet", async () => {
      await openAt("ELIG-005", REQUIREMENTS_PAGES.nothingLeft);
      await (await inRow("ELIG-005", "Split it")).click();
      const row = requirementRow(page, "ELIG-005");
      await row.getByLabel("First part").fill(AMOUNT);
      await row.getByLabel("Second part").fill(VALIDITY);
      const at = await pressTwice(page, await inRow("ELIG-005", "Split it"));
      await expect(row).toContainText("The new part is ELIG-006, right under it.");
      // Where the button was, now that the answer has come.
      await page.mouse.click(...at, { clickCount: 2 });
      await nothingGoes();
      expect(sent).toHaveLength(1);
      expect(await pageStands(page)).toMatchObject({ rows: 39, boxes: [], asked: 0 });
      expect((await pageStands(page)).open).toHaveLength(1);
      await expect(row.getByRole("button", { name: "ELIG-005" })).toBeFocused();
    });

    await test.step("a choice is the one that was pressed, also where the list was longer", async () => {
      await openAt("ELIG-002", REQUIREMENTS_PAGES.nothingLeft);
      const row = requirementRow(page, "ELIG-002");
      const choice = (code: string) =>
        row.locator("label.docs-choice").filter({ hasText: new RegExp(`${code}$`) });
      await (await inRow("ELIG-002", "Join it")).click();
      const chosen = async (code: string) => {
        await heldIsOver(page);
        await choice(code).evaluate((el) => el.scrollIntoView({ block: "center" }));
        await pressTwice(page, choice(code));
        const { chosen: is } = await pageStands(page);
        expect(is, code).toHaveLength(1);
        expect(is[0]).toMatch(new RegExp(`${code}$`));
      };
      await chosen("ELIG-003");
      // ELIG-003 stands over what is found, until the next letter.
      await row.getByLabel("Find another").fill("signalling");
      await expect(row.locator("label.docs-choice")).toHaveCount(5);
      await expect(choice("ELIG-003")).toHaveCount(1);
      await chosen("EXP-001");
      expect(sent).toEqual([]);
    });

    await test.step("one join is sent, and the other goes", async () => {
      await openAt("ELIG-002", REQUIREMENTS_PAGES.nothingLeft);
      const row = requirementRow(page, "ELIG-002");
      await (await inRow("ELIG-002", "Join it")).click();
      // What it says takes room over the buttons, and focus goes to the choices.
      await pressTwice(page, await inRow("ELIG-002", "Join them"));
      expect(await pageStands(page), "with nothing chosen").toMatchObject({
        chosen: [],
        says: ["Choose the one to join it with."],
      });
      expect(sent, "with nothing chosen").toEqual([]);
      await heldIsOver(page);

      await row.getByRole("radio", { name: /ELIG-001/ }).check();
      const at = await pressTwice(page, await inRow("ELIG-002", "Join them"));
      await expect(row).toContainText("ELIG-001 is part of it now.");
      await page.mouse.click(...at, { clickCount: 2 });
      await nothingGoes();
      expect(sent).toHaveLength(1);
      expect(await pageStands(page)).toMatchObject({ rows: 37, boxes: [], asked: 0 });
      expect((await pageStands(page)).open).toHaveLength(1);
      await expect(row.getByRole("button", { name: "ELIG-002" })).toBeFocused();
    });

    await test.step("a refused one is not sent again by a press that was meant for the first", async () => {
      await openAt("ELIG-002", REQUIREMENTS_PAGES.nothingLeft, "fails");
      const row = requirementRow(page, "ELIG-002");
      await (await inRow("ELIG-002", "Join it")).click();
      await heldIsOver(page);
      await row.getByRole("radio", { name: /ELIG-003/ }).check();
      await pressTwice(page, await inRow("ELIG-002", "Join them"));
      await expect(row.getByRole("alert")).toContainText("TenderOS could not save it.");
      const button = row.getByRole("button", { name: "Join them" });
      const { x, y, width: wide, height } = (await button.boundingBox())!;
      await page.mouse.click(x + wide / 2, y + height / 2, { clickCount: 2 });
      await nothingGoes();
      expect(sent).toHaveLength(1);
    });
  });
}

// A form that gets shorter brings the next row to where the hand is. With a
// hand's time between the two presses, because some of it comes with an answer.
for (const width of [1440, 390]) {
  test(`a double click as a form gets shorter opens no other row, at ${width} px`, async ({
    page,
  }) => {
    test.setTimeout(3 * 60_000);
    await registerPerson(page.context(), {
      name: "Asha Rao",
      organization: "Konark Infra Systems",
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(PAGE_PATH);
    const sent = everyChangeSent(page);
    const CODE = "ELIG-002";
    const row = requirementRow(page, CODE);
    const presses = [30, 140].flatMap((apart) => [0.1, 0.5, 0.9].map((at) => [at, apart]));

    // Another row is under the hand now, and this one is still the open one.
    const pressed = async (name: string, across: number, apart: number) => {
      const button = row.getByRole("button", { name, exact: true });
      await button.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await heldIsOver(page);
      const at = await pressTwice(page, button, across, apart);
      const what = `"${name}" at ${across}, ${apart} ms apart`;
      await expect(page.locator('[aria-busy="true"]'), what).toHaveCount(0);
      const under = await page.evaluate(
        ([x, y]) => document.elementFromPoint(x, y)?.closest("li")?.textContent ?? "",
        at,
      );
      expect(under, `${what}: another row has come under the hand`).toMatch(/[A-Z]+-\d{3}/);
      expect(under, `${what}: another row has come under the hand`).not.toContain(CODE);
      const { open } = await pageStands(page);
      expect(open, what).toHaveLength(1);
      await expect(row.getByRole("button", { name: CODE }), what).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      return what;
    };
    const openIt = async (): Promise<RequirementsPage> => {
      const made = await showRequirements(page, REQUIREMENTS_PAGES.nothingLeft);
      await openRow(page, CODE);
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      await heldIsOver(page);
      sent.length = 0;
      return made;
    };
    const join = async (code: string) => {
      await row.getByRole("button", { name: "Join it" }).click();
      await heldIsOver(page);
      await row.getByRole("radio", { name: new RegExp(code) }).check();
    };

    await test.step("a part that is taken away", async () => {
      await openIt();
      await row.getByRole("button", { name: "Split it" }).click();
      for (const [across, apart] of presses) {
        await heldIsOver(page);
        await row.getByRole("button", { name: "Add a part" }).click();
        const what = await pressed("Take it away, the third part", across, apart);
        expect((await pageStands(page)).boxes, what).toHaveLength(2);
      }
      expect(sent).toEqual([]);
    });

    await test.step("a join whose other one a colleague has just taken off the bid", async () => {
      for (const [across, apart] of presses) {
        const made = await openIt();
        await join("ELIG-003");
        made.all = made.all.filter((one) => one.code !== "ELIG-003");
        const what = await pressed("Join them", across, apart);
        // The person sees why it was not joined.
        expect((await pageStands(page)).says, what).toEqual([
          "ELIG-003 is not on the bid any more. Choose another.",
        ]);
        expect(sent, what).toEqual([]);
      }
    });

    // On a phone alone: beside the paper the words take fewer lines.
    if (width > 760) return;
    await test.step("a box that starts again from the two", async () => {
      await openIt();
      await join("ELIG-003");
      for (const [across, apart] of presses) {
        await heldIsOver(page);
        await row.getByRole("radio", { name: /ELIG-003/ }).check();
        await row
          .getByLabel("What the one requirement says")
          .fill("Words that take more lines than the two sentences together do. ".repeat(8));
        await row.getByRole("radio", { name: /ELIG-001/ }).check();
        await pressed("Start from these two", across, apart);
      }
      expect(sent).toEqual([]);
    });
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
  // Five parts, each with what is wrong with it, and a join that is refused.
  await showRequirements(page, REQUIREMENTS_PAGES.laterStep, {
    differing: {
      "ELIG-002": "clarification_required, decided by reviewer, approved",
      "ELIG-001": "partially_compliant, decided by analysis, not approved",
    },
  });
  const turnover = await openRow(page, "ELIG-002");
  await pressInRow(turnover, "Split it", turnover.getByLabel("First part"));
  for (const part of ["Third part", "Fourth part", "Fifth part"]) {
    await pressInRow(turnover, "Add a part", turnover.getByLabel(part, { exact: true }));
  }
  await pressInRow(turnover, "Split it", turnover.getByText("still says all of it").first());
  await atEveryWidth("a split into five");
  await pressInRow(
    turnover,
    "Keep it as one",
    turnover.getByRole("button", { name: "Join it", exact: true }),
  );
  await pressInRow(turnover, "Join it", turnover.getByLabel("Find another"));
  await page.waitForTimeout(HELD_MS);
  await turnover.getByRole("radio", { name: /ELIG-001/ }).check();
  await pressInRow(turnover, "Join them", turnover.getByText("Their compliance answers differ,"));
  await atEveryWidth("a refused join");
  await showRequirements(page, REQUIREMENTS_PAGES.needsALook);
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
  // At 760 and under it is in the flow, and still ends the page. The files under
  // "Did TenderOS miss anything?" take 1300px there, so the window is higher.
  for (const [width, height] of [
    [1440, 900],
    [800, 1000],
    [380, 1500],
  ]) {
    await page.setViewportSize({ width, height });
    const foot = await requirementsBar(page).evaluate(
      (bar) => document.documentElement.clientHeight - bar.getBoundingClientRect().bottom,
    );
    expect(Math.abs(foot), `under the bar at ${width}`).toBeLessThan(1);
  }
});
