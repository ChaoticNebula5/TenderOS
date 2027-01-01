import type { Locator, Page } from "@playwright/test";

import {
  answerRow,
  answers,
  complianceBar,
  openAnswer,
  openForm,
  youHave,
} from "./support/compliance.js";
import { expect, test } from "./support/harnessTest.js";
import { BID_PATH } from "./support/madeUpBid.js";
import {
  COMPLIANCE_PAGES,
  DECIDED,
  closesNow,
  showCompliance,
} from "./support/madeUpCompliance.js";
import type { CompliancePage } from "./support/madeUpCompliance.js";
import { registerPerson } from "./support/people.js";
import { heldIsOver, opener, pageTitle, rowIn, tabTo } from "./support/requirements.js";

// The Compliance page for a solution architect, who answers requirements and may
// not open the company's money papers. An answer that was written after reading one
// is closed to them: the api leaves its reason out and refuses what they would do
// with it. Here is what only a browser can show of that: what is really sent, where
// focus goes, and that nothing moves as an answer closes under their hands.
//
// A company's papers cannot be added through the api yet, so the answers are made up
// in this browser (support/madeUpCompliance.ts), and refused there as the api does it
// (tests/route/test_money_paper_text.py). The words are unit tests, and how each
// state looks is harness.spec.ts's.

const ARCHITECT = { role: "solution_architect" } as const;
const { closed, closedNewer } = COMPLIANCE_PAGES;

// What each answer offers them that decides it. ELIG-003 and COM-004 are met.
const OFFERED: [bid: CompliancePage, code: string, buttons: string[]][] = [
  [closed, "ELIG-002", []],
  [closed, "ELIG-005", []],
  [closed, "ELIG-003", []],
  [closed, "COM-004", []],
  [closed, "TECH-005", ["Confirm we have to ask", "Change the answer"]],
  [closed, "SEC-001", ["Confirm it is not met", "Change the answer"]],
  [closed, "EXP-003", ["Confirm it is partly met", "Change the answer"]],
  [closed, "TECH-003", ["Confirm it is met", "Change the answer"]],
  // Their own answer, and TenderOS's newer one is closed.
  [closedNewer, "ELIG-002", ["Keep my answer, partly met"]],
];
const DECIDES = /^(Confirm|Keep|Take|Use TenderOS|Change)/;
const THEIRS_MET = 31;
const CLOSED = ["COM-004", "ELIG-002", "ELIG-003", "ELIG-005"];

// The code of every answer that something was sent for, from here on, and what the
// api refused. Heard from the browser's own requests.
function watchActs(page: Page) {
  const sentFor: string[] = [];
  const refused: string[] = [];
  const codesIn = (text: string) => [...text.matchAll(/([A-Z]+-\d{3})-answer/g)].map(([, c]) => c);
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() === "GET" || !pathname.includes("/compliance")) return;
    sentFor.push(...codesIn(pathname), ...codesIn(request.postData() ?? ""));
  });
  page.on("response", (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.startsWith("/api/") && response.status() >= 400) {
      refused.push(`${response.status()} ${pathname}`);
    }
  });
  return {
    sentFor: () => sentFor.splice(0).sort(),
    refused: () => refused.splice(0),
  };
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(3 * 60_000);
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BID_PATH}/compliance`);
});

test("every button that a closed answer, and one beside it, offers is one that the api takes", async ({
  page,
}) => {
  const acts = watchActs(page);
  for (const [bid, code, buttons] of OFFERED) {
    await showCompliance(page, bid, ARCHITECT);
    const row = await openAnswer(page, code);
    await expect(youHave(page).or(page.getByText("You have nothing yet")).first()).toBeVisible();
    const there = await row.getByRole("button").allTextContents();
    expect(
      there.filter((words) => DECIDES.test(words)),
      code,
    ).toEqual(buttons);

    for (const words of buttons) {
      await showCompliance(page, bid, ARCHITECT);
      await openAnswer(page, code);
      await heldIsOver(page);
      acts.sentFor();
      acts.refused();
      if (words === "Change the answer") {
        const form = await openForm(row);
        await heldIsOver(page);
        await form
          .getByRole("radio", { name: /^(Partly met|Not met)/ })
          .first()
          .check();
        await form.getByLabel("Why?").fill("The client has agreed to this.");
        await form.getByRole("button", { name: "Save the answer" }).click();
        await expect(row).toContainText("changed by you");
      } else {
        await row.getByRole("button", { name: words, exact: true }).click();
        await expect(row).toContainText("confirmed by you");
      }
      expect(acts.sentFor(), `${words}, on ${code}`).toEqual([code]);
      expect(acts.refused(), `${words}, on ${code}`).toEqual([]);
    }
  }
});

test("all the met ones at once, and the box that finishes the review, send none that is closed", async ({
  page,
}) => {
  const acts = watchActs(page);
  const none = async (what: string) => {
    const sent = acts.sentFor();
    expect(sent, what).toHaveLength(THEIRS_MET);
    expect(
      sent.filter((code) => CLOSED.includes(code)),
      what,
    ).toEqual([]);
    expect(acts.refused(), what).toEqual([]);
  };

  await showCompliance(page, closed, ARCHITECT);
  const list = answers(page);
  acts.refused();
  await list.getByRole("button", { name: "Confirm 31 of these 33" }).click();
  const question = list.getByRole("group", { name: "Confirm 31 of these 33 as met?" });
  await expect(question).toContainText("The other two stay as they are.");
  await heldIsOver(page);
  await question.getByRole("button", { name: "Confirm 31", exact: true }).click();
  await expect(question).toHaveCount(0);
  await expect(answerRow(page, "TECH-003")).toContainText("confirmed by you");
  await expect(answerRow(page, "ELIG-003")).not.toContainText("confirmed");
  await none("Confirm 31");

  await showCompliance(page, closed, { ...ARCHITECT, decides: DECIDED.finished });
  acts.refused();
  const bar = complianceBar(page);
  await heldIsOver(page);
  await bar.getByRole("button", { name: "Finish review" }).click();
  await heldIsOver(page);
  await bar
    .getByRole("checkbox", {
      name: "Confirm 31 of the 33 met ones too. Nobody has yet. The other two wait for somebody else.",
    })
    .check();
  await bar.getByRole("button", { name: "Finish and move on" }).click();
  await expect(pageTitle(page)).toHaveText("The compliance review is finished.");
  await none("the box");
});

test("with the keys, each yes goes on to the next of theirs and never to a closed one", async ({
  page,
}) => {
  const acts = watchActs(page);
  await showCompliance(page, closed, ARCHITECT);
  const isOpen = (code: string) =>
    expect(opener(answers(page), code)).toHaveAttribute("aria-expanded", "true");
  for (const [code, says] of [
    ["TECH-005", "Confirm we have to ask"],
    ["SEC-001", "Confirm it is not met"],
    ["EXP-003", "Confirm it is partly met"],
  ]) {
    await isOpen(code);
    await tabTo(answerRow(page, code).getByRole("button", { name: says }));
    await heldIsOver(page);
    await page.keyboard.press("Enter");
  }
  await expect(pageTitle(page)).toHaveText("Asha, two answers wait for somebody else.");
  await expect(pageTitle(page)).toBeFocused();
  expect(acts.sentFor()).toEqual(["EXP-003", "SEC-001", "TECH-005"]);
});

// ------------------------------------------------------------ one that closes

// Two frames on, as something may still move the page in the next one.
const scrolled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((give) =>
        requestAnimationFrame(() => requestAnimationFrame(() => give(window.scrollY))),
      ),
  );
const edgesOf = (part: Locator) =>
  part.evaluate((element) => {
    const { top, bottom } = element.getBoundingClientRect();
    return { top, bottom };
  });
// Older than the 10 seconds for which a page counts its own reading as new.
const comeBack = async (page: Page) => {
  await page.clock.fastForward(10_500);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
};
const REASON = "TenderOS read Audited accounts 2025-26 for this answer";

// Somebody corrects the kind of a paper that TenderOS read for an answer, which was
// put in as a policy, while this person is at that answer.
for (const width of [1440, 380]) {
  for (const by of ["the mouse", "the keys"]) {
    test(`an answer that closes under their hands stays where it is, with focus at its row, at ${width} px, by ${by}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      // By a press that is refused, and by a read that finds it closed. Once among all
      // of them, and once under the chip that it does not belong to any more.
      for (const closes of ["a press", "a read"]) {
        for (const chip of ["All", "Need you"]) {
          const what = `${closes}, under "${chip}"`;
          const made = await showCompliance(page, closed, ARCHITECT);
          await page.getByRole("button", { name: new RegExp(`^${chip} \\d+$`) }).click();
          const row = await openAnswer(page, "SEC-001");
          const yes = row.getByRole("button", { name: "Confirm it is not met" });
          await expect(yes).toBeVisible();
          await heldIsOver(page);
          if (by === "the keys") await tabTo(yes);
          else {
            await yes.evaluate((button) => {
              button.scrollIntoView({ block: "center" });
              button.focus({ preventScroll: true });
            });
          }
          const before = await scrolled(page);
          const codes = await answers(page).getByRole("listitem").allTextContents();
          const head = opener(answers(page), "SEC-001");
          // What they see of it: the row's own button, or its second sheet when that
          // button is over the window.
          const { top: edge, bottom } = await edgesOf(head);
          const seen = bottom > 0 ? head : youHave(page);
          const stood = (await edgesOf(seen)).top;

          closesNow(made, "SEC-001");
          if (closes === "a read") await comeBack(page);
          else if (by === "the keys") await page.keyboard.press("Enter");
          else await yes.click();

          await expect(row, what).toContainText(REASON);
          await expect(yes, what).toHaveCount(0);
          if (closes === "a press") {
            await expect(row.getByRole("alert"), what).toContainText("Nothing was saved.");
          }
          await expect(head, what).toBeFocused();
          await expect(head, what).toHaveAttribute("aria-expanded", "true");
          // No row has gone or come, and this one is where it was among them.
          const after = await answers(page).getByRole("listitem").allTextContents();
          const at = codes.findIndex((words) => words.includes("SEC-001"));
          expect(after, what).toHaveLength(codes.length);
          expect(after[at], what).toContain("SEC-001");

          const now = await scrolled(page);
          if (width > 760 && by === "the keys" && edge < 0) {
            // The window's edge cut the row's button off, and with the keys the page shows
            // what has focus (useStickyEdge.ts): just as far as that, and the room that
            // index.css leaves over it.
            const { top } = await edgesOf(head);
            expect(top, what).toBeGreaterThanOrEqual(0);
            expect(top, what).toBeLessThan(10);
          } else {
            // It is where they saw it. On a wide window the page has not scrolled either.
            // On a phone it may: the words over what they see take more lines than before.
            if (width > 760) expect(now, what).toBe(before);
            expect(Math.abs((await edgesOf(seen)).top - stood), what).toBeLessThanOrEqual(1);
          }

          // Opened afresh it stands with the others that wait, and the page is at the
          // next of theirs.
          await showCompliance(page, made, ARCHITECT);
          const waits = answers(page).getByRole("region", {
            name: "These wait for somebody else",
          });
          await expect(waits.getByRole("listitem"), what).toHaveCount(3);
          await expect(rowIn(waits, "SEC-001"), what).toContainText(REASON);
          await expect(head, what).toHaveAttribute("aria-expanded", "false");
          await expect(opener(answers(page), "TECH-005"), what).toHaveAttribute(
            "aria-expanded",
            "true",
          );
        }
      }
    });
  }
}
