import type { Locator, Page } from "@playwright/test";

import { DECISION, apiGet, apiSend, gatesOf } from "./support/bid.js";
import {
  COMPLIANCE_DONE,
  answerRow,
  answers,
  askToConfirmAll,
  askToFinishCompliance,
  askToSendComplianceBack,
  codesThatBlock,
  complianceBar,
  everyAnswerIsHere,
  finishButton,
  nothingYet,
  openAnswer,
  openCompliance,
  openForm,
  theyAsk,
  yesTo,
  youHave,
} from "./support/compliance.js";
import { fileRow, sentByTheClient } from "./support/documents.js";
import { expect, test } from "./support/harnessTest.js";
import { RESUME, addToLibrary } from "./support/library.js";
import { BID_PATH } from "./support/madeUpBid.js";
import {
  COMPLIANCE_PAGES,
  DECIDED,
  colleagueAnswers,
  showCompliance,
} from "./support/madeUpCompliance.js";
import type { CompliancePage } from "./support/madeUpCompliance.js";
import { madeUpPdf } from "./support/madeUpPdf.js";
import { addPerson, registerPerson } from "./support/people.js";
import {
  HELD_MS,
  finishRequirements,
  heldIsOver,
  openRequirements,
  opener,
  pageTitle,
  pressInRow,
  pressTwice,
  tabTo,
} from "./support/requirements.js";
import { isLiveProviderRun } from "./support/runWait.js";

// The Compliance page on a real bid, against the api on the stack: two people in
// two windows answer the same requirements, and for each act the other one was
// first once. An answer is opened again because its proof was archived, one goes
// from no proof to an answer that blocks nothing, a requirement is checked for the
// first time, and the review is sent back and finished with the keyboard alone.
// Then, on made-up answers, a double click on every button. The words of every
// other case are unit tests; how the page looks is harness.spec.ts's.
//
// The fake model answers "met" when it is offered a person from the library, and
// names no proof when there is none. So one person, archived and brought back,
// moves its answers.

const SERVICE = "The bidder shall provide the requested service.";
const LEAD = "The bidder shall name a qualified delivery lead.";
const TENDER = madeUpPdf("Depot_lighting_works.pdf", [["Depot lighting works", SERVICE, LEAD]]);
const TECH = ["TECH-001", "TECH-002", "TECH-003", "TECH-004", "TECH-005", "TECH-006", "TECH-007"];
const STREAM = /\/events\/stream/;
const CHECK_MS = 60_000;

type Requirement = { id: string; display_code: string; requirement_text: string };
type Answer = {
  id: string;
  requirement_id: string;
  status: string;
  human_approved: boolean;
  decided_by: string;
  blocks: string[];
  reasoning_summary: string | null;
};

// What this page has asked the api to do since it was last looked at, counted from
// the browser's own requests.
const ACT = /\/(approve|take-tenderos-answer|confirm|compliance-check|decision)$/;
function actsSent(page: Page): () => string[] {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET") return;
    const { pathname } = new URL(request.url());
    if (ACT.test(pathname)) sent.push(ACT.exec(pathname)![1]);
    else if (/\/api\/compliance\/[^/]+$/.test(pathname)) sent.push("change");
  });
  return () => sent.splice(0);
}

// One press, once the row takes it.
async function press(within: Locator, name: string): Promise<void> {
  await within.page().waitForTimeout(HELD_MS);
  await within.getByRole("button", { name, exact: true }).click();
}

// The form of an open row filled in, and not saved.
async function answerWith(row: Locator, answer: RegExp, why: string): Promise<Locator> {
  const form = await openForm(row);
  await form.getByRole("radio", { name: answer }).check();
  await form.getByLabel("Why?").fill(why);
  return form;
}
const save = (row: Locator) => pressInRow(row, "Save the answer", row.getByText(/changed by you$/));

test("a real bid's answers: confirmed, changed, taken and opened again by two people, checked, sent back, and finished by keyboard", async ({
  page,
  trap,
}) => {
  test.skip(isLiveProviderRun(process.env), "the answers are the fake model's");
  test.setTimeout(20 * 60_000);
  // A press that finds nothing says so, and not after the whole 20 minutes.
  page.setDefaultTimeout(30_000);
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto("/tenders/new");
  await page.getByLabel("Bid name").waitFor();
  const vikram = await addPerson(page, trap, { role: "bid_manager", name: "Vikram Menon" });
  const person = await addToLibrary(page);

  await page.getByLabel("Bid name").fill("Depot lighting");
  await page.getByRole("button", { name: "Create bid" }).click();
  await expect(page).toHaveURL(/\/tenders\/[0-9a-f-]{36}$/);
  const bid = new URL(page.url()).pathname;
  const tenderId = bid.split("/")[2];
  const here = `${bid}/compliance`;
  const requirement = async (code: string) =>
    (await apiGet<Requirement[]>(page, `${bid}/requirements`)).find(
      (one) => one.display_code === code,
    )!;
  const answerOf = async (code: string) => {
    const { id } = await requirement(code);
    const all = await apiGet<Answer[]>(page, `${bid}/compliance`);
    return all.find((one) => one.requirement_id === id)!;
  };
  const split = async (code: string, parts: string[]) => {
    const { id, requirement_text } = await requirement(code);
    await apiSend(page, "POST", `/requirements/${id}/split`, {
      data: {
        expected_text: requirement_text,
        new_items: parts.map((words) => ({ requirement_text: words })),
      },
    });
  };
  // The other window, on the answers as they are now.
  const inVikramsWindow = async (code: string) => {
    await vikram.page.goto(here);
    return openAnswer(vikram.page, code);
  };
  const sent = actsSent(page);

  await page.goto(`${bid}/documents`);
  await sentByTheClient(page).locator('input[type="file"]').setInputFiles(TENDER);
  await expect(fileRow(page, TENDER.name).getByText("Read", { exact: true })).toBeVisible({
    timeout: 120_000,
  });
  await page.getByRole("link", { name: "Go to the bid and start" }).click();
  await page.getByRole("button", { name: "Start the run" }).click();
  await openRequirements(page, tenderId);
  // Two requirements are too few for what follows.
  await split(
    "TECH-001",
    TECH.map((_, at) => `Bay ${at + 1} of the depot shall be lit by night.`),
  );
  await page.reload();
  await finishRequirements(page);
  await openCompliance(page, tenderId);

  await test.step("each is met, with the tender's words and our own document's beside each other", async () => {
    await expect(pageTitle(page)).toHaveText("Asha, all eight are met.");
    expect(await everyAnswerIsHere(page, tenderId)).toEqual(["STAFF-001", ...TECH]);
    await openAnswer(page, "TECH-001");
    await expect(theyAsk(page)).toContainText(SERVICE);
    await expect(theyAsk(page)).toContainText(TENDER.name);
    const { evidence } = await apiGet<{ evidence: { excerpt: string }[] }>(
      page,
      `/compliance/${(await answerOf("TECH-001")).id}/trace`,
    );
    await expect(youHave(page)).toContainText(evidence[0].excerpt.trim().slice(0, 80));
    await expect(youHave(page)).toContainText(RESUME);
  });

  await test.step("confirm: a colleague was first, and it is said once and sent once", async () => {
    const row = await openAnswer(page, "TECH-002");
    const theirs = await inVikramsWindow("TECH-002");
    await pressInRow(theirs, "Confirm it is met", theirs.getByText(/confirmed by you$/));

    sent();
    await press(row, "Confirm it is met");
    const said = row.getByText("Vikram Menon confirmed this just now.");
    await expect(said).toBeFocused();
    await expect(row).toContainText("confirmed by Vikram Menon");
    await expect(row.getByRole("button", { name: "Confirm it is met" })).toHaveCount(0);
    expect(sent()).toEqual(["approve"]);
  });

  await test.step("change: a colleague was first, and what was typed is kept until it is sent again", async () => {
    const why = "Bay 3 has no power at night.";
    const row = await openAnswer(page, "TECH-003");
    const form = await answerWith(row, /^Partly met/, why);
    const theirs = await inVikramsWindow("TECH-003");
    await answerWith(theirs, /^Not met/, "Bay 3 is closed for the year.");
    await save(theirs);

    sent();
    await press(form, "Save the answer");
    const box = form.getByRole("group", {
      name: "Vikram Menon changed this to not met while you were writing.",
    });
    await expect(box).toBeFocused();
    await expect(box).toContainText("Bay 3 is closed for the year.");
    await expect(form.getByRole("radio", { name: /^Partly met/ })).toBeChecked();
    await expect(form.getByLabel("Why?")).toHaveValue(why);
    expect(sent()).toEqual(["change"]);
    expect((await answerOf("TECH-003")).status).toBe("non_compliant");

    await press(form, "Keep mine and save");
    await expect(row).toContainText("changed by you");
    expect(sent()).toEqual(["change"]);
    expect(await answerOf("TECH-003")).toMatchObject({
      status: "partially_compliant",
      reasoning_summary: why,
      blocks: [],
    });
  });

  await test.step("the person behind the proof is archived: every answer that rests on them blocks", async () => {
    await person.archive();
    await page.goto(here);
    await expect(pageTitle(page)).toHaveText(
      "Asha, nothing needs you, but eight still block the sign-off.",
    );
    await openAnswer(page, "TECH-004");
    await expect(youHave(page)).toContainText(
      "This was archived in your library, so it does not count.",
    );
  });

  await test.step("take: opened again for real, and a colleague kept the answer first", async () => {
    const row = await openAnswer(page, "TECH-003");
    sent();
    await press(row, "Check it again");
    await expect(row).toContainText(
      "TenderOS checked it again and says something else than you did. It needs you.",
      { timeout: CHECK_MS },
    );
    await expect(row).toContainText("You said partly met today. TenderOS now says no proof:");
    expect(sent()).toEqual(["compliance-check"]);

    const theirs = await inVikramsWindow("TECH-003");
    await pressInRow(theirs, "Keep partly met", theirs.getByText(/confirmed by you$/));
    await press(row, "Take “no proof”");
    await expect(row.getByText("Vikram Menon confirmed this just now.")).toBeFocused();
    expect(sent()).toEqual(["take-tenderos-answer"]);
    expect(await answerOf("TECH-003")).toMatchObject({
      status: "partially_compliant",
      human_approved: true,
    });
  });

  await test.step("no proof, then met by a person: the form says beforehand that it still blocks", async () => {
    const row = await openAnswer(page, "TECH-004");
    await press(row, "Check it again");
    await expect(row).toContainText("TenderOS checked it again and says no proof now.", {
      timeout: CHECK_MS,
    });
    await expect(row).toContainText("TenderOS could not name any proof for this.");
    await expect(nothingYet(page)).toBeVisible();
    await expect(row.getByRole("button", { name: "Add the proof" })).toHaveClass(/btn--primary/);

    const form = await answerWith(row, /^Met/, "The certificate comes on Monday.");
    await expect(form).toContainText("Met without proof that counts still blocks the sign-off");
    await save(row);
    await expect(row).toContainText("no proof that counts stands behind it");
    await expect(row).toContainText(
      "It blocks the sign-off until there is proof that counts, or an approver waives it.",
    );
    await expect(row.getByRole("button", { name: "Add the proof" })).toHaveClass(/btn--primary/);
    expect((await answerOf("TECH-004")).blocks).toEqual([
      "compliant_decision_without_valid_evidence",
    ]);
  });

  await test.step("the proof is there again: TenderOS's answer is taken, and nothing blocks", async () => {
    await person.bringBack();
    await page.goto(here);
    const same = await openAnswer(page, "TECH-004");
    await press(same, "Check it again");
    await expect(same).toContainText("You said met today. TenderOS says met now too:", {
      timeout: CHECK_MS,
    });
    // Keeping it would keep it without proof, so the other one is the bold one.
    const take = same.getByRole("button", { name: "Use TenderOS's answer and its proof" });
    await expect(take).toHaveClass(/btn--primary/);
    await expect(same.getByRole("button", { name: "Keep my answer, met" })).toBeVisible();
    await expect(same).toContainText(
      "It blocks the sign-off until you take the new one. Your answer has no proof that counts, so it would still block it.",
    );
    sent();
    await press(same, "Use TenderOS's answer and its proof");
    await expect.poll(async () => (await answerOf("TECH-004")).blocks).toEqual([]);
    expect(sent()).toEqual(["take-tenderos-answer"]);
    expect(await answerOf("TECH-004")).toMatchObject({
      status: "fully_compliant",
      human_approved: true,
      decided_by: "analysis",
    });

    const other = await openAnswer(page, "TECH-003");
    await press(other, "Check it again");
    // Vikram Menon confirmed it last. It is still the answer this person gave.
    await expect(other).toContainText("You said partly met today. TenderOS now says met:", {
      timeout: CHECK_MS,
    });
    await pressInRow(other, "Take met", other.getByText(/confirmed by you$/));
    expect(await codesThatBlock(page, tenderId)).toEqual([]);
  });

  await test.step("confirm all: a colleague changed one first, and it is named and left out", async () => {
    await page.goto(here);
    const question = await askToConfirmAll(page);
    await expect(question).toHaveAccessibleName("Confirm the other five as met?");
    const theirs = await inVikramsWindow("TECH-005");
    await answerWith(theirs, /^Partly met/, "Bay 5 has light on one side.");
    await save(theirs);

    sent();
    await yesTo(question).click();
    await expect(answers(page)).toContainText(
      "Four are confirmed. TECH-005 was checked again or changed while you were looking.",
    );
    expect(sent()).toEqual(["confirm"]);
    expect(await answerOf("TECH-005")).toMatchObject({ status: "partially_compliant" });
    const others = ["TECH-001", "TECH-006", "TECH-007", "STAFF-001"];
    for (const code of others) expect((await answerOf(code)).human_approved).toBe(true);
  });

  await test.step("new words and new parts: nobody can answer one before it is checked", async () => {
    await split("STAFF-001", [
      "The bidder shall name a delivery lead.",
      "The lead shall be on site every day.",
      "The lead shall speak Hindi.",
    ]);
    await page.goto(here);
    await expect(pageTitle(page)).toHaveText("Asha, three requirements need you.");
    for (const code of ["STAFF-002", "STAFF-003"]) {
      const row = await openAnswer(page, code);
      await expect(row).toContainText("Nobody can answer it until it is checked.");
      await expect(row.getByRole("button", { name: "Change the answer" })).toHaveCount(0);
      sent();
      await press(row, "Check it");
      await expect(row).toContainText("TenderOS has checked it and says met.", {
        timeout: CHECK_MS,
      });
      expect(sent()).toEqual(["compliance-check"]);
    }
    const changed = await openAnswer(page, "STAFF-001");
    await expect(changed).toContainText("Its words changed after it was answered.");
    await press(changed, "Check it again");
    await expect(changed).toContainText("TenderOS has answered the new words:", {
      timeout: CHECK_MS,
    });
  });

  await test.step("finish with the box: one was changed first, so nothing is finished", async () => {
    const question = await askToFinishCompliance(page);
    const box = question.getByRole("checkbox", {
      name: "Confirm the other two met ones too. Nobody has yet.",
    });
    await expect(box).not.toBeChecked();
    await box.check();
    const theirs = await inVikramsWindow("STAFF-003");
    await answerWith(theirs, /^Not met/, "Nobody on the team speaks Hindi.");
    await save(theirs);

    sent();
    await question.getByRole("button", { name: "Finish and move on" }).click();
    await expect(question.getByRole("alert")).toHaveText(
      "One is confirmed. STAFF-003 was checked again or changed while you were looking. The review is not finished yet.",
    );
    expect(sent()).toEqual(["confirm"]);
    const reviews = await gatesOf(page, tenderId);
    expect(reviews.find((one) => one.gate_type === "compliance_review")!.status).toBe("pending");
  });

  await test.step("finish: a colleague had sent it back already, and this says who", async () => {
    // Without the stream, which would show it before the press.
    await page.route(STREAM, (route) => route.abort());
    await page.goto(here);
    const question = await askToFinishCompliance(page);
    await vikram.page.goto(here);
    const theirs = await askToSendComplianceBack(vikram.page);
    await theirs.getByLabel("What to look at again").fill("Look at the bays once more.");
    const decided = vikram.page.waitForResponse((answer) => DECISION.test(answer.url()));
    await theirs.getByRole("button", { name: "Send back" }).click();
    expect((await decided).ok()).toBe(true);

    sent();
    await question.getByRole("button", { name: "Finish and move on" }).click();
    await expect(page.getByRole("main")).toContainText("Vikram Menon");
    await expect(finishButton(page)).toHaveCount(0);
    expect(sent()).toEqual(["decision"]);
    await page.unroute(STREAM);
  });

  await test.step("open again: every answer is as people left it", async () => {
    await openCompliance(page, tenderId);
    const main = page.getByRole("main");
    await expect(main).toContainText("This review was sent back by Vikram Menon with this note:");
    await expect(main).toContainText("Look at the bays once more.");
    const now = async (code: string) => {
      const { status, human_approved } = await answerOf(code);
      return [status, human_approved];
    };
    expect(await now("TECH-005")).toEqual(["partially_compliant", true]);
    expect(await now("STAFF-003")).toEqual(["non_compliant", true]);
    expect(await now("TECH-004")).toEqual(["fully_compliant", true]);
    expect(await now("STAFF-001")).toEqual(["fully_compliant", false]);
    expect(await codesThatBlock(page, tenderId)).toEqual(["STAFF-001", "STAFF-003"]);
  });

  await test.step("the keyboard alone, from the first row to the finish", async () => {
    await page.goto(here);
    await expect(pageTitle(page)).toHaveText("Asha, one answer needs you again.");
    const keys = page.keyboard;
    // Enter, once the half second after the last change is over.
    const enter = async (control: Locator) => {
      await tabTo(control);
      await page.waitForTimeout(HELD_MS);
      await keys.press("Enter");
    };

    // The first row needs somebody, so it is open.
    const first = await openAnswer(page, "STAFF-001");
    await tabTo(opener(page, "STAFF-001"));
    sent();
    await enter(first.getByRole("button", { name: "Confirm it is met" }));
    // Nothing is left to look at, so focus is on the title.
    await expect(pageTitle(page)).toBeFocused();
    expect(sent()).toEqual(["approve"]);

    // The list is one stop, and the arrow keys go through it.
    await tabTo(opener(page, "STAFF-001"));
    const target = opener(page, "TECH-006");
    for (let step = 0; step < 12; step += 1) {
      if (await target.evaluate((element) => element === document.activeElement)) break;
      await keys.press("ArrowDown");
    }
    await expect(target).toBeFocused();
    await enter(target);
    await expect(target).toHaveAttribute("aria-expanded", "true");
    const row = answerRow(page, "TECH-006");
    await enter(row.getByRole("button", { name: "Change the answer" }));
    await expect(row.getByRole("radio", { name: /^Met/ })).toBeFocused();
    await page.waitForTimeout(HELD_MS);
    await keys.press("ArrowDown");
    await expect(row.getByRole("radio", { name: /^Partly met/ })).toBeChecked();
    await tabTo(row.getByLabel("Why?"));
    await keys.type("Bay 6 has light on one side.");
    await enter(row.getByRole("button", { name: "Save the answer" }));
    await expect(row).toContainText("changed by you");
    expect(sent()).toEqual(["change"]);

    await enter(finishButton(page));
    const question = page.getByRole("group", { name: "Finish the compliance review?" });
    await expect(question.getByRole("button", { name: "Not yet" })).toBeFocused();
    await expect(question).toContainText("One answer still blocks the sign-off.");
    await enter(question.getByRole("button", { name: "Finish and move on" }));
    await expect(pageTitle(page)).toHaveText(COMPLIANCE_DONE, { timeout: 30_000 });
    await expect(pageTitle(page)).toBeFocused();
    expect(sent()).toEqual(["decision"]);
  });
});

// ------------------------------------------------------------ on made-up answers

// A double click with the real mouse on every button of the page, on answers made
// up in this browser (support/madeUpCompliance.ts), because a real bid does not
// show them all. What the page sends is counted from the browser's own requests.
// The three questions of the bar as they close are list-pages.spec.ts's.

const { needsYou, words, moved, bothSets, unchecked, finished } = COMPLIANCE_PAGES;

// The button, whose answer it is on, what one press of it sends, and the row that
// is open afterwards: the next that needs a person after a yes, else the same.
const ACTS: [button: string, bid: CompliancePage, code: string, sends: string, then: string][] = [
  ["Confirm there is no proof", needsYou, "ELIG-005", "approve", "TECH-005"],
  ["Confirm we have to ask", needsYou, "TECH-005", "approve", "SEC-001"],
  ["Confirm it is not met", needsYou, "SEC-001", "approve", "EXP-003"],
  ["Confirm it is partly met", needsYou, "EXP-003", "approve", "ELIG-005"],
  ["Confirm it is met", needsYou, "TECH-003", "approve", "TECH-004"],
  ["It is still met", words, "ELIG-002", "approve", "ELIG-002"],
  ["Keep my answer, met", moved, "TECH-006", "approve", "TECH-006"],
  ["Take partly met", moved, "TECH-006", "take-tenderos-answer", "TECH-006"],
  ["Use TenderOS's answer and its proof", bothSets, "ELIG-005", "take-tenderos-answer", "ELIG-005"],
  ["Check it again", words, "ELIG-002", "compliance-check", "ELIG-002"],
  ["Check it", unchecked, "STAFF-001", "compliance-check", "STAFF-001"],
];

const openCodes = (page: Page) =>
  page
    .locator('.requirement__row[aria-expanded="true"]')
    .evaluateAll((rows) => rows.map(({ id }) => /[A-Z]+-\d{3}$/.exec(id)![0]));

for (const width of [1440, 390]) {
  test.describe(`a double click, 30 and 140 ms apart, at ${width} px`, () => {
    test.beforeEach(async ({ page }) => {
      test.setTimeout(3 * 60_000);
      page.setDefaultTimeout(30_000);
      await registerPerson(page.context(), {
        name: "Asha Rao",
        organization: "Konark Infra Systems",
      });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${BID_PATH}/compliance`);
    });

    // A button of the page, in the middle of the window, once it takes a press.
    const ready = async (page: Page, name: string | RegExp): Promise<Locator> => {
      const button = page.getByRole("main").getByRole("button", { name, exact: true });
      await button.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await heldIsOver(page);
      return button;
    };
    const nothingGoes = (page: Page) => expect(page.locator('[aria-busy="true"]')).toHaveCount(0);

    test("each act is sent once, and no other row opens", async ({ page }) => {
      const sent = actsSent(page);
      for (const apart of [30, 140]) {
        for (const [name, bid, code, sends, then] of ACTS) {
          const what = `"${name}" on ${code}, ${apart} ms apart`;
          await showCompliance(page, bid);
          const row = await openAnswer(page, code);
          const button = await ready(page, name);
          sent();
          const at = await pressTwice(page, button, 0.5, apart);
          // Of this row: the next one can have a button of the same name.
          await expect(row.getByRole("button", { name, exact: true }), what).toHaveCount(0);
          await nothingGoes(page);
          // Where the button was, now that the answer has come.
          await page.mouse.click(...at, { clickCount: 2 });
          expect(sent(), what).toEqual([sends]);
          expect(await openCodes(page), what).toEqual([then]);
        }
      }
    });

    test("a yes that was refused is not sent again by a press that was meant for the first", async ({
      page,
    }) => {
      const sent = actsSent(page);
      await showCompliance(page, needsYou, { saves: "fails" });
      const row = await openAnswer(page, "SEC-001");
      const button = await ready(page, "Confirm it is not met");
      sent();
      const at = await pressTwice(page, button, 0.5, 140);
      await expect(row.getByRole("alert")).toContainText("TenderOS could not save it.");
      await page.mouse.click(...at, { clickCount: 2 });
      expect(sent()).toEqual(["approve"]);
    });

    test("the form opens, is left, and is saved once", async ({ page }) => {
      const sent = actsSent(page);
      for (const apart of [30, 140]) {
        const made = await showCompliance(page, needsYou);
        const row = await openAnswer(page, "SEC-001");
        const form = row.getByRole("group", { name: "Change the answer" });
        const chosen = form.getByRole("radio", { checked: true });
        const twice = async (name: string) => pressTwice(page, await ready(page, name), 0.5, apart);
        sent();

        await twice("Change the answer");
        await expect(chosen).toHaveAccessibleName("Not met, as TenderOS says");
        await twice("Leave it as it was");
        await expect(form).toHaveCount(0);

        await twice("Change the answer");
        await heldIsOver(page);
        await form.getByRole("radio", { name: /^Partly met/ }).check();
        // Without a reason nothing is sent, and it says so.
        await twice("Save the answer");
        await expect(form).toContainText("Say why.");
        expect(sent(), `${apart} ms apart, with no reason`).toEqual([]);

        await form.getByLabel("Why?").fill("Logs are kept for a year from January.");
        colleagueAnswers(made, "SEC-001", "approve");
        await twice("Save the answer");
        await expect(form).toContainText("Vikram Menon confirmed this while you were writing.");
        expect(sent(), `${apart} ms apart, and somebody was first`).toEqual(["change"]);
        await twice("Keep mine and save");
        await expect(row).toContainText("changed by you");
        await nothingGoes(page);
        expect(sent(), `${apart} ms apart, mine`).toEqual(["change"]);
        expect(await openCodes(page)).toEqual(["SEC-001"]);
      }
    });

    test("what sends nothing sends nothing", async ({ page, context }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const sent = actsSent(page);
      for (const apart of [30, 140]) {
        const twice = async (name: string | RegExp) =>
          pressTwice(page, await ready(page, name), 0.5, apart);
        await showCompliance(page, needsYou);
        await openAnswer(page, "TECH-005");
        await twice("Copy the question");
        await expect(page.getByText("Copied.", { exact: true })).toBeVisible();
        expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
          /^Is the 0\.5 seconds in clause 5\.7/,
        );
        expect(await openCodes(page)).toEqual(["TECH-005"]);

        // A chip is not a switch: the second press does not let go of it.
        await twice(/^Need you/);
        await expect(page.getByRole("button", { name: /^Need you/ })).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        expect(await openCodes(page)).toEqual(["TECH-005"]);

        await showCompliance(page, needsYou, { proof: "fails" });
        await openAnswer(page, "SEC-001");
        await twice("Try again");
        await expect(youHave(page)).toContainText("The proof could not be read.");
        expect(await openCodes(page)).toEqual(["SEC-001"]);

        await showCompliance(page, needsYou);
        await openAnswer(page, "ELIG-005");
        await twice("Add the proof");
        await expect(page).toHaveURL(/\/talent$/);
        await page.goBack();
        await expect(page).toHaveURL(/\/compliance#ELIG-005$/);

        await showCompliance(page, finished);
        await pressTwice(page, page.getByRole("link", { name: "Go to the team" }), 0.5, apart);
        await expect(page).toHaveURL(/\/team$/);
        expect(sent(), `${apart} ms apart`).toEqual([]);
        // Waits for the page: an answer still on its way fails the next test.
        await page.goto(`${BID_PATH}/compliance`);
        await expect(pageTitle(page)).toHaveText(COMPLIANCE_DONE);
      }
    });

    test("nobody knows whether it was saved: a double click looks once more, and sends nothing", async ({
      page,
    }) => {
      const sent = actsSent(page);
      await showCompliance(page, needsYou);
      const row = await openAnswer(page, "SEC-001");
      // Neither the yes nor the look at what became of it gets an answer.
      const one = (url: URL) =>
        /\/api\/compliance\/[^/]+SEC-001-answer(\/approve)?$/.test(url.pathname);
      await page.route(one, (route) => route.abort());
      sent();
      await pressTwice(page, await ready(page, "Confirm it is not met"), 0.5, 140);
      await expect(row).toContainText("It is not known whether it was saved.");
      await page.unroute(one);
      await pressTwice(page, await ready(page, "Check again"), 0.5, 140);
      await expect(row.getByRole("button", { name: "Check again" })).toHaveCount(0);
      await expect(row).toContainText("the change is not on the bid. Try again.");
      expect(sent()).toEqual(["approve"]);
      expect(await openCodes(page)).toEqual(["SEC-001"]);
    });

    test("all the met ones are confirmed once, and only from their question", async ({ page }) => {
      const sent = actsSent(page);
      for (const apart of [30, 140]) {
        const twice = async (name: string) => pressTwice(page, await ready(page, name), 0.5, apart);
        await showCompliance(page, needsYou);
        const question = answers(page).getByRole("group", { name: "Confirm all 34 as met?" });
        sent();
        await twice("Confirm all 34");
        await expect(question).toBeVisible();
        await twice("Not yet");
        await expect(question).toHaveCount(0);
        expect(sent(), `${apart} ms apart, only asked`).toEqual([]);

        const open = await openCodes(page);
        await twice("Confirm all 34");
        const at = await twice("Confirm all 34");
        await expect(question).toHaveCount(0);
        await page.mouse.click(...at, { clickCount: 2 });
        await expect(answers(page)).toContainText("You confirmed all of these.");
        expect(sent(), `${apart} ms apart`).toEqual(["confirm"]);
        expect(await openCodes(page), "no other row opens").toEqual(open);
      }
    });

    test("the review is decided once, and the met ones before it", async ({ page }) => {
      const sent = actsSent(page);
      const bar = complianceBar(page);
      const inBar = (name: string) => bar.getByRole("button", { name, exact: true });
      const ask = async (opens: string) => {
        await heldIsOver(page);
        await inBar(opens).click();
        await heldIsOver(page);
        sent();
      };
      for (const apart of [30, 140]) {
        await showCompliance(page, needsYou, { decides: DECIDED.finished });
        await ask("Finish review");
        const box = bar.getByRole("checkbox", {
          name: "Confirm the 34 met ones too. Nobody has yet.",
        });
        await box.check();
        await pressTwice(page, inBar("Finish and move on"), 0.5, apart);
        await expect(pageTitle(page)).toHaveText("The compliance review is finished.");
        expect(sent(), `finish with the box, ${apart} ms apart`).toEqual(["confirm", "decision"]);

        await showCompliance(page, needsYou, { decides: DECIDED.sentBack });
        await ask("Send back");
        // Without a note nothing is sent, and it says so.
        await pressTwice(page, inBar("Send back"), 0.5, apart);
        await expect(bar).toContainText("Say what to look at again.");
        expect(sent(), `send back without a note, ${apart} ms apart`).toEqual([]);
        await bar.getByLabel("What to look at again").fill("The access logs, please.");
        await heldIsOver(page);
        await pressTwice(page, inBar("Send back"), 0.5, apart);
        await expect(pageTitle(page)).toHaveText("TenderOS is checking all 38 again.");
        expect(sent(), `send back, ${apart} ms apart`).toEqual(["decision"]);

        await showCompliance(page, needsYou, { decides: DECIDED.stopped });
        await ask("Stop the bid");
        await pressTwice(page, inBar("Stop the bid"), 0.5, apart);
        await expect(pageTitle(page)).toHaveText("This bid is stopped.");
        expect(sent(), `stop, ${apart} ms apart`).toEqual(["decision"]);
      }
    });
  });
}
