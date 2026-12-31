import type { Page } from "@playwright/test";

import { expect, test } from "./support/harnessTest.js";
import { openAnswer, theyAsk, youHave } from "./support/compliance.js";
import { BID_PATH } from "./support/madeUpBid.js";
import {
  COMPLIANCE_PAGES,
  DECIDED,
  colleagueAnswers,
  showCompliance,
} from "./support/madeUpCompliance.js";
import {
  REQUIREMENTS_PAGES,
  reviewDecided,
  showRequirements,
} from "./support/madeUpRequirements.js";
import type { RequirementsPage } from "./support/madeUpRequirements.js";
import { registerPerson } from "./support/people.js";
import {
  changesSent,
  heldIsOver,
  openRow,
  opener,
  pageTitle,
  pressTwice,
  requirementsBar,
  tabTo,
} from "./support/requirements.js";

// What the Requirements page and the Compliance page do alike and only a browser
// can show, on answers made up in it: as a question in the bar closes, the second
// press of a double click reaches nothing behind the bar; and when what had focus
// far down the list goes, focus stays at its row and the page does not move. The
// rest of each page is requirements-page.spec.ts's and compliance-page.spec.ts's.

type Shown = {
  decides?: (made: RequirementsPage) => void;
  paper?: () => "works" | "fails";
};
const finished = (made: RequirementsPage): void => {
  made.bid.reviews = [reviewDecided({ when: [0, "14:00"] })];
  made.bid.bid = { ...made.bid.bid, run: { status: "running", step: "running_specialists" } };
};
const LISTS = [
  {
    name: "Requirements",
    path: `${BID_PATH}/requirements`,
    finish: "Finish the requirements review?",
    back: "Send it back for another reading?",
    finished,
    done: "The requirements are confirmed.",
    show: (page: Page, shown?: Shown) =>
      showRequirements(page, REQUIREMENTS_PAGES.nothingLeft, shown),
    long: (page: Page, shown?: Shown) => showRequirements(page, REQUIREMENTS_PAGES.long, shown),
  },
  {
    name: "Compliance",
    path: `${BID_PATH}/compliance`,
    finish: "Finish the compliance review?",
    back: "Send it back for another check?",
    finished: DECIDED.finished,
    done: "The compliance review is finished.",
    show: (page: Page, shown?: Shown) => showCompliance(page, COMPLIANCE_PAGES.needsYou, shown),
    long: (page: Page, shown?: Shown) => showCompliance(page, COMPLIANCE_PAGES.seventy, shown),
  },
];

const signIn = (page: Page) =>
  registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });

// ------------------------------------------------------------ the bar's hold

// Keeps every click that something outside the bar hears of. A press that is held is
// stopped before the document has it. By the way the click came: a button of the
// bar has left the page by now.
const watchBehind = (page: Page) =>
  page.evaluate(() => {
    document.body.dataset.heard = "";
    document.addEventListener("click", (click) => {
      const way = click.composedPath().filter((one) => one instanceof Element);
      if (way.some((one) => one.matches(".finish-bar"))) return;
      document.body.dataset.heard += `${way[0]?.outerHTML}\n`;
    });
  });
const heardBehind = (page: Page) => page.evaluate(() => document.body.dataset.heard);
const isBehindBar = (page: Page, at: [number, number]) =>
  page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest(".finish-bar") === null, at);
const openRows = (page: Page) =>
  page
    .locator('.requirement__row[aria-expanded="true"]')
    .evaluateAll((rows) => rows.map(({ id }) => id));

for (const list of LISTS) {
  for (const width of [1440, 390]) {
    test(`${list.name}, a question in the bar closes: a double click reaches nothing behind it, at ${width} px`, async ({
      page,
    }) => {
      test.setTimeout(3 * 60_000);
      await signIn(page);
      await page.setViewportSize({ width, height: 900 });
      await page.goto(list.path);
      const sent = changesSent(page);
      const bar = requirementsBar(page);
      const inBar = (name: string) => bar.getByRole("button", { name, exact: true });
      const ask = async (opens: string, question: string) => {
        // Down the list, so that rows and papers are behind the bar.
        await page.evaluate(() => window.scrollTo(0, 700));
        await inBar(opens).click();
        await expect(bar.getByRole("group", { name: question })).toBeVisible();
        await heldIsOver(page);
      };

      const landedBehind: string[] = [];
      for (const apart of [30, 140]) {
        await list.show(page);
        await watchBehind(page);
        await heldIsOver(page);
        const open = await openRows(page);
        sent.length = 0;
        for (const [opens, question, leaves] of [
          ["Finish review", list.finish, "Not yet"],
          ["Send back", list.back, "Keep working"],
          ["Stop the bid", "Stop this bid?", "Keep working"],
        ]) {
          const what = `"${leaves}" after "${opens}", ${apart} ms apart`;
          await ask(opens, question);
          const at = await pressTwice(page, inBar(leaves), 0.5, apart);
          await expect(bar.getByRole("group"), what).toHaveCount(0);
          if (await isBehindBar(page, at)) landedBehind.push(what);
          expect(await heardBehind(page), what).toBe("");
          expect(await openRows(page), what).toEqual(open);
          expect(sent, what).toEqual([]);

          // The keyboard is not held: focus is on the button that asked.
          await expect(inBar(opens), what).toBeFocused();
          await page.keyboard.press("Enter");
          await expect(bar.getByRole("group", { name: question }), what).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(bar.getByRole("group"), what).toHaveCount(0);
          await heldIsOver(page);
        }

        // The yes, after which the bar is gone.
        await list.show(page, { decides: list.finished });
        await watchBehind(page);
        await heldIsOver(page);
        sent.length = 0;
        await ask("Finish review", list.finish);
        const what = `the yes, ${apart} ms apart`;
        await pressTwice(page, inBar("Finish and move on"), 0.5, apart);
        await expect(pageTitle(page), what).toHaveText(list.done);
        await expect(bar, what).toHaveCount(0);
        expect(await heardBehind(page), what).toBe("");
        expect(sent, what).toHaveLength(1);
      }
      // Else the place of the press proves nothing: a note makes this one high. On a
      // phone the bar ends the page, and its buttons come back to where the press was.
      if (width > 760) {
        expect(landedBehind).toEqual(
          expect.arrayContaining([expect.stringContaining('after "Send back"')]),
        );
      }
    });
  }
}

// ------------------------------------------------------------ where focus goes

// Two frames on, as something may still move the page in the next one.
const scrolled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((give) =>
        requestAnimationFrame(() => requestAnimationFrame(() => give(window.scrollY))),
      ),
  );
const ONE_LINE = 24;
// Older than the 10 seconds for which a page counts its own reading as new.
const comeBack = async (page: Page) => {
  await page.clock.fastForward(10_500);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
};

for (const width of [1440, 380]) {
  for (const list of LISTS) {
    test(`${list.name}, "Try again" far down a long list: focus stays at the row and nothing moves, at ${width} px`, async ({
      page,
    }) => {
      test.setTimeout(2 * 60_000);
      await signIn(page);
      await page.setViewportSize({ width, height: 900 });
      await page.goto(list.path);
      for (const by of ["the mouse", "the keys"]) {
        let read: "works" | "fails" = "fails";
        await list.long(page, { paper: () => read });
        const far = page.locator(".requirement__row").nth(60);
        await far.click();
        await expect(far).toHaveAttribute("aria-expanded", "true");
        const again = page.getByRole("button", { name: "Try again" });
        await expect(again).toBeVisible();
        await heldIsOver(page);
        if (by === "the keys") await tabTo(again);
        else await again.scrollIntoViewIfNeeded();
        const before = await scrolled(page);
        expect(before, "it is far down").toBeGreaterThan(1_000);

        read = "works";
        if (by === "the keys") await page.keyboard.press("Enter");
        else await again.click();
        await expect(again).toHaveCount(0);
        await expect(far, by).toBeFocused();
        expect(await scrolled(page), by).toBe(before);
      }
    });
  }

  test(`Compliance, a colleague confirms the answer whose proof has focus: it goes to the row and nothing moves, at ${width} px`, async ({
    page,
  }) => {
    await signIn(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${BID_PATH}/compliance`);
    for (const by of ["the mouse", "the keys"]) {
      const made = await showCompliance(page, COMPLIANCE_PAGES.needsYou);
      const row = await openAnswer(page, "SEC-001");
      const proof = youHave(page).getByRole("button", { name: /^Open p\. 14/ });
      // A press of the mouse leaves focus on it, and opens the file elsewhere.
      if (by === "the mouse") {
        await proof.scrollIntoViewIfNeeded();
        await proof.evaluate((button) => button.focus({ preventScroll: true }));
      } else await tabTo(proof);
      const before = await scrolled(page);
      expect(before, "it is down the page").toBeGreaterThan(100);

      colleagueAnswers(made, "SEC-001", "approve");
      await comeBack(page);
      await expect(row).toContainText("confirmed by Vikram Menon");
      const head = opener(row, "SEC-001");
      await expect(head, by).toBeFocused();
      const moved = Math.abs((await scrolled(page)) - before);
      if (by === "the mouse" || width <= 760) {
        // The name takes one more line on a phone, over what they are reading.
        expect(moved, by).toBeLessThanOrEqual(width > 760 ? 0 : ONE_LINE);
      } else {
        // The row's button is over the window, and with the keys the page shows what
        // has focus (useStickyEdge.ts): it comes as far as that, and no further.
        const { top } = await head.evaluate((button) => button.getBoundingClientRect());
        expect(top, by).toBeGreaterThanOrEqual(0);
        expect(top, by).toBeLessThan(ONE_LINE);
      }
    }
  });

  test(`Requirements, a colleague takes the one off the bid whose page has focus: focus goes to the title, at ${width} px`, async ({
    page,
  }) => {
    await signIn(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${BID_PATH}/requirements`);
    const made = await showRequirements(page, REQUIREMENTS_PAGES.long);
    await openRow(page, "SEC-001");
    await tabTo(page.getByRole("button", { name: /^Open p\. / }).first());

    made.all = made.all.filter(({ code }) => code !== "SEC-001");
    await comeBack(page);
    await expect(opener(page, "SEC-001")).toHaveCount(0);
    await expect(pageTitle(page)).toBeFocused();
    await expect(pageTitle(page)).toBeInViewport();
  });
}

test("Compliance, the proof is read again in the open row: focus on the other sheet stays where it is", async ({
  page,
}) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BID_PATH}/compliance`);
  const made = await showCompliance(page, COMPLIANCE_PAGES.needsYou);
  const row = await openAnswer(page, "SEC-001");
  const theirs = theyAsk(page).getByRole("button", { name: /^Open p\. / });
  await tabTo(theirs);
  colleagueAnswers(made, "SEC-001", "approve");
  await comeBack(page);
  await expect(row).toContainText("confirmed by Vikram Menon");
  await expect(theirs).toBeFocused();
});
