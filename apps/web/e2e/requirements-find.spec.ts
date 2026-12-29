import type { Locator, Page } from "@playwright/test";

import { expect, settle, test } from "./support/harnessTest.js";
import { BID_PATH } from "./support/madeUpBid.js";
import {
  REQUIREMENTS_PAGES,
  colleagueChanges,
  showRequirements,
} from "./support/madeUpRequirements.js";
import type { RequirementsPage } from "./support/madeUpRequirements.js";
import { registerPerson } from "./support/people.js";
import { changesSent, openRow, pressTwice, requirementRow } from "./support/requirements.js";

// Where the Requirements page stands as a person finds one of 300 and jumps in
// the list: typing, clearing, "See all", a jump, and every key. All of it is
// measured from the boxes on the screen, typed letter by letter, and answered
// in this browser (support/madeUpRequirements.ts). Which rows are found and
// what is said of them are unit tests.

const PAGE_PATH = `${BID_PATH}/requirements`;
// What index.css leaves between the row with the search and what is under it.
const ROOM = 8;
const HELD_MS = 550;

const box = (page: Page) => page.getByRole("searchbox", { name: "Find a requirement" });
const row = (page: Page, code: string) =>
  page.getByRole("button", { name: new RegExp(`\\b${code}\\b`) });
const jumpTo = (page: Page) => page.getByRole("button", { name: "Jump to", exact: true });
const line = (page: Page, words: string) =>
  page.locator(".jump-to__panel").getByRole("button", { name: words });
const openRows = (page: Page) => page.locator('.requirement__row[aria-expanded="true"]');
const cross = (page: Page) => page.getByRole("button", { name: "Clear the search" });
const topOf = (locator: Locator) => locator.evaluate((el) => el.getBoundingClientRect().top);

// A press on something in the row that stays, as a mouse makes it: there, where
// it is on the screen. Playwright's own click first asks the browser to bring
// it into view, and that moves the page: the row lies where nothing should.
async function pressOn(page: Page, control: Locator): Promise<void> {
  await expect(control).toBeInViewport();
  const { x, y, width, height } = (await control.boundingBox())!;
  await page.mouse.click(x + width / 2, y + height / 2);
}
// By mouse and by keyboard: after a key, useStickyEdge.ts brings the heading out
// from under the row as well, so only a press shows where the jump itself went.
async function jump(page: Page, words: string, by: "mouse" | "key" = "mouse"): Promise<void> {
  await pressOn(page, jumpTo(page));
  // The panel takes no press for half a second after the jump before this one.
  await page.clock.fastForward(HELD_MS);
  const chosen = line(page, words);
  if (by === "mouse") {
    // Its place in the panel, which can scroll inside.
    await chosen.evaluate((el: HTMLElement) => {
      el.closest(".jump-to__panel")!.scrollTop = el.offsetTop;
    });
    await pressOn(page, chosen);
  } else {
    await chosen.evaluate((el: HTMLElement) => el.focus({ preventScroll: true }));
    await page.keyboard.press("Enter");
  }
  await expect(page.locator(".jump-to__panel")).toHaveCount(0);
}

async function open(page: Page, width: number, height = 900): Promise<void> {
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.setViewportSize({ width, height });
  await page.goto(PAGE_PATH);
  await openAgain(page);
}
async function openAgain(page: Page): Promise<void> {
  await showRequirements(page, REQUIREMENTS_PAGES.many);
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(page.locator(".requirement__row")).toHaveCount(300);
  await settle(page);
}

// What is on the screen now, from its top.
async function screen(page: Page) {
  await settle(page);
  return page.evaluate(() => {
    const of = (selector: string) =>
      document.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect();
    const bar = document.querySelector(".finish-bar")!;
    return {
      y: window.scrollY,
      box: of(".find-row__input").top,
      foot: of(".find-row").bottom,
      heading: of(".requirement-list h2").top,
      first: { top: of(".requirement__row").top, bottom: of(".requirement__row").bottom },
      // Where what can be read ends.
      bar:
        getComputedStyle(bar).position === "sticky"
          ? bar.getBoundingClientRect().top
          : window.innerHeight,
    };
  });
}

function near(is: number, should: number, what: string): void {
  expect(Math.abs(is - should), `${what}: ${is}, and not ${should}`).toBeLessThanOrEqual(1);
}

async function scrollTo(page: Page, y: number): Promise<void> {
  await page.evaluate((y) => window.scrollTo(0, y), y);
  await settle(page);
}
// This row 300px from the top of the window, far down in the list.
async function goDownTo(page: Page, code: string): Promise<void> {
  const { y } = await screen(page);
  await scrollTo(page, y + (await topOf(row(page, code))) - 300);
}

// Every request to the api from now on.
function requestsSent(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/")) sent.push(`${request.method()} ${pathname}`);
  });
  return sent;
}

for (const width of [1440, 1024, 800, 390]) {
  test(`typing, clearing and jumping keep the place, at ${width} px`, async ({ page }) => {
    await open(page, width);

    await test.step("typed far down, the first found is right under the row at every letter", async () => {
      await goDownTo(page, "TECH-150");
      await pressOn(page, box(page));
      const before = await screen(page);
      for (const letter of "cable") {
        await box(page).press(letter);
        const now = await screen(page);
        near(now.box, before.box, `the box, after "${letter}"`);
        near(now.heading, now.foot + ROOM, `the first heading, after "${letter}"`);
        expect(now.first.top, `the first found, after "${letter}"`).toBeGreaterThan(now.foot);
        expect(now.first.bottom, `the first found, after "${letter}"`).toBeLessThan(now.bar);
      }
    });

    await test.step("a page shorter than the window leaves the box where it is", async () => {
      await box(page).fill("");
      // Higher than one row with all that is under the list.
      await page.setViewportSize({ width, height: 1_800 });
      await goDownTo(page, "TECH-150");
      const before = await screen(page);
      await box(page).pressSequentially("turnover");
      await expect(page.locator(".requirement__row")).toHaveCount(1);
      const now = await screen(page);
      near(now.box, before.box, "the box");
      near(now.heading, now.foot + ROOM, "the first heading");
      await box(page).press("Escape");
      await page.setViewportSize({ width, height: 900 });
    });

    await test.step("cleared, the page is where it was, to the pixel", async () => {
      await goDownTo(page, "TECH-150");
      const before = await screen(page);
      await box(page).pressSequentially("turnover");
      await box(page).press("Escape");
      await expect(page.locator(".requirement__row")).toHaveCount(300);
      near(await topOf(row(page, "TECH-150")), 300, "the row they were at");
      near((await screen(page)).y, before.y, "the page");
      await expect(box(page)).toBeFocused();
    });

    await test.step("cleared with a found row opened, that row does not move", async () => {
      await box(page).pressSequentially("cable");
      await goDownTo(page, "TECH-200");
      await row(page, "TECH-200").click();
      await expect(openRows(page)).toHaveCount(1);
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      const before = await topOf(row(page, "TECH-200"));
      await pressOn(page, cross(page));
      await expect(page.locator(".requirement__row")).toHaveCount(300);
      await settle(page);
      near(await topOf(row(page, "TECH-200")), before, "the row they opened");
      await expect(row(page, "TECH-200")).toHaveAttribute("aria-expanded", "true");
    });

    await test.step("cleared with that row scrolled away, the page is where it was before", async () => {
      await openAgain(page);
      await goDownTo(page, "TECH-150");
      await box(page).pressSequentially("cable");
      await row(page, "TECH-014").click();
      await expect(row(page, "TECH-014")).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      await goDownTo(page, "TECH-120");
      await pressOn(page, cross(page));
      await expect(page.locator(".requirement__row")).toHaveCount(300);
      await settle(page);
      near(await topOf(row(page, "TECH-150")), 300, "the row they were at");
    });

    await test.step("a jump leaves the heading clear of the row, whatever its height", async () => {
      for (const words of ["", "cable"]) {
        await box(page).fill(words);
        await goDownTo(page, "TECH-150");
        await jump(page, "The work itself");
        const heading = page.getByRole("heading", { name: "The work itself" });
        await expect(heading).toBeFocused();
        near(await topOf(heading), (await screen(page)).foot + ROOM, `the heading, "${words}"`);

        await jump(page, "Did TenderOS miss anything?");
        const missed = page.getByRole("heading", { name: "Did TenderOS miss anything?" });
        await expect(missed).toBeFocused();
        const { foot, bar } = await screen(page);
        const top = await topOf(missed);
        expect(top, `under the row, "${words}"`).toBeGreaterThanOrEqual(foot);
        expect(top + 24, `over the bar, "${words}"`).toBeLessThan(bar);

        await jump(page, "The work itself", "key");
        await expect(heading).toBeFocused();
        near(await topOf(heading), (await screen(page)).foot + ROOM, `by a key, "${words}"`);
      }
    });

    await test.step("See all: the first heading under the row and focus on it, or the open row still", async () => {
      await openAgain(page);
      await page.getByRole("button", { name: "Mandatory 199" }).click();
      await goDownTo(page, "TECH-150");
      await box(page).pressSequentially("cable");
      const seeAll = page.getByRole("button", { name: /^See all/ });
      await pressOn(page, seeAll);
      await expect(seeAll).toHaveCount(0);
      const now = await screen(page);
      near(now.heading, now.foot + ROOM, "the first heading");
      await expect(page.locator(".requirement-list h2").first()).toBeFocused();
      await expect(box(page)).toHaveValue("cable");

      await page.getByRole("button", { name: /^Mandatory/ }).click();
      await goDownTo(page, "TECH-151");
      // The list takes no press for half a second after "See all".
      await page.clock.fastForward(HELD_MS);
      await row(page, "TECH-151").click();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      const before = await topOf(row(page, "TECH-151"));
      await pressOn(page, seeAll);
      await expect(seeAll).toHaveCount(0);
      await settle(page);
      near(await topOf(row(page, "TECH-151")), before, "the row they opened");
      await expect(row(page, "TECH-151")).toBeFocused();
    });

    await test.step("no row with focus is under the row with the search, or under the bar", async () => {
      await openAgain(page);
      await box(page).pressSequentially("cable");
      await box(page).press("ArrowDown");
      await expect(row(page, "TECH-014")).toBeFocused();
      const isClear = async (after: string) => {
        const { foot, bar } = await screen(page);
        const at = await page.evaluate(() => {
          const { top, bottom } = document.activeElement!.getBoundingClientRect();
          return { top, bottom };
        });
        expect(at.top, `under the row, after ${after}`).toBeGreaterThanOrEqual(foot);
        expect(at.bottom, `under the bar, after ${after}`).toBeLessThanOrEqual(bar);
      };
      for (const [key, times] of [
        ["ArrowDown", 25],
        ["ArrowUp", 20],
      ] as const) {
        for (let n = 1; n <= times; n += 1) {
          await page.keyboard.press(key);
          await isClear(`${key} ${n}`);
        }
      }
      // From the far end of the page back into the list.
      await page.getByRole("button", { name: "Stop the bid" }).focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");
      await isClear("Shift+Tab");
      // Nor does the page move as focus comes back into the row with the search.
      await goDownTo(page, "TECH-150");
      await pressOn(page, jumpTo(page));
      await page.keyboard.press("Escape");
      const { y } = await screen(page);
      await page.keyboard.press("Shift+Tab");
      await expect(box(page)).toBeFocused();
      expect((await screen(page)).y).toBe(y);
    });
  });
}

for (const width of [1440, 1024, 800]) {
  test(`typing at the top of the page moves nothing, at ${width} px`, async ({ page }) => {
    // As if a keyboard took nearly half of the window: a wide one stays.
    await seenOnly(page, 500);
    await open(page, width);
    await pressOn(page, box(page));
    const before = await screen(page);
    for (const letter of "cable") {
      await box(page).press(letter);
      const now = await screen(page);
      expect(now.y, `the page, after "${letter}"`).toBe(before.y);
      near(now.box, before.box, `the box, after "${letter}"`);
      // The hint and what was found are as high, so the list does not jump.
      near(now.heading, before.heading, `the first heading, after "${letter}"`);
    }
    await box(page).press("Escape");
    expect((await screen(page)).y).toBe(before.y);
  });
}

test("the room kept for a short list goes once the search is cleared", async ({ page }) => {
  await open(page, 1440, 1_800);
  await showRequirements(page, REQUIREMENTS_PAGES.long);
  const looks = page.getByRole("button", { name: /^Need a look/ });
  const height = () => page.evaluate(() => document.documentElement.scrollHeight);
  await looks.click();
  await expect(page.locator(".requirement__row")).toHaveCount(2);
  await settle(page);
  const before = await height();
  await page.getByRole("button", { name: /^All/ }).click();

  await goDownTo(page, "TECH-030");
  await box(page).pressSequentially("turnover");
  await settle(page);
  expect(await height(), "the room is kept").toBeGreaterThan(before);
  await box(page).press("Escape");
  await looks.click();
  await expect(page.locator(".requirement__row")).toHaveCount(2);
  await settle(page);
  expect(await height()).toBe(before);
});

// ------------------------------------------------------------ over a phone's keyboard

// visualViewport as a phone has it with its keyboard up. No browser test can
// open a real one.
type Shortened = { __seen?: number };
async function seenOnly(page: Page, height: number): Promise<void> {
  await page.addInitScript((height) => {
    const own = Object.getOwnPropertyDescriptor(VisualViewport.prototype, "height")!;
    (window as Shortened).__seen = height;
    Object.defineProperty(VisualViewport.prototype, "height", {
      configurable: true,
      get(this: VisualViewport) {
        return Math.min((window as Shortened).__seen!, own.get!.call(this) as number);
      },
    });
  }, height);
}

test("on a phone the first found can be seen over the keyboard", async ({ page }) => {
  const SEEN = 500;
  await seenOnly(page, SEEN);
  await open(page, 390, 844);
  const seesTheFirst = async (after: string) => {
    const now = await screen(page);
    expect(now.first.top, `under the row, after ${after}`).toBeGreaterThanOrEqual(now.foot);
    // The one of 900 characters is higher than what is left: it begins there.
    if (now.first.bottom - now.first.top < SEEN - now.foot - 60) {
      expect(now.first.bottom, `over the keyboard, after ${after}`).toBeLessThanOrEqual(SEEN);
    } else near(now.heading, now.foot + ROOM, `the first heading, after ${after}`);
    expect(now.box, `the box, after ${after}`).toBeGreaterThanOrEqual(0);
    await expect(box(page)).toBeFocused();
  };

  // As the page opens the first row is lower than a person could see.
  const opened = await screen(page);
  expect(opened.first.bottom).toBeGreaterThan(SEEN);
  await pressOn(page, box(page));
  for (const letter of "turnover") {
    await box(page).press(letter);
    await seesTheFirst(`"${letter}"`);
  }
  // A narrow letter stands right between its quotes, with no gap.
  await box(page).fill("t");
  const gap = await page.locator(".find-row__cut").evaluate((el) => {
    const words = document.createRange();
    words.selectNodeContents(el);
    return el.getBoundingClientRect().width - words.getBoundingClientRect().width;
  });
  expect(gap).toBeLessThan(0.5);
  await box(page).press("Escape");
  near((await screen(page)).y, opened.y, "the page, cleared");

  // The keyboard comes up after the letter.
  await page.evaluate(() => void ((window as Shortened).__seen = 844));
  await box(page).press("c");
  await page.evaluate((height) => {
    (window as Shortened).__seen = height;
    window.visualViewport!.dispatchEvent(new Event("resize"));
  }, SEEN);
  await seesTheFirst("the keyboard");
});

// ------------------------------------------------------------ what it costs, and the keys

test("typing, clearing and jumping ask the api nothing, and a held Enter opens nothing", async ({
  page,
}) => {
  await open(page, 1440);
  const sent = requestsSent(page);
  await box(page).pressSequentially("cable");
  await expect(openRows(page)).toHaveCount(0);

  await page.keyboard.down("Enter");
  await expect(row(page, "TECH-014")).toBeFocused();
  // Without letting go: the key comes again, as a held one does.
  for (let n = 0; n < 5; n += 1) await page.keyboard.down("Enter");
  await expect(openRows(page)).toHaveCount(0);
  await page.keyboard.up("Enter");

  await jump(page, "Did TenderOS miss anything?");
  await pressOn(page, cross(page));
  // The row it had closed is open again, from what the page still holds.
  await expect(openRows(page)).toHaveCount(1);
  await expect(page.locator(".paper-figure")).toHaveCount(1);
  await page.waitForTimeout(1_500);
  expect(sent).toEqual([]);

  // Let go and pressed again, it opens the row, for one request.
  await box(page).pressSequentially("cable");
  await box(page).press("Enter");
  await page.keyboard.press("Enter");
  await expect(row(page, "TECH-014")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".paper-figure")).toHaveCount(1);
  expect(sent).toHaveLength(1);
});

test("a row that is being saved stays while something else is typed", async ({ page }) => {
  await open(page, 1440);
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(
    (url) => url.pathname.startsWith("/api/requirements/"),
    async (route) => {
      if (route.request().method() === "PATCH") await held;
      await route.fallback();
    },
  );
  const saving = requirementRow(page, "TECH-013");
  await page.waitForTimeout(HELD_MS);
  await saving.getByRole("button", { name: "It is right as it is" }).click();
  await box(page).pressSequentially("turnover");
  await expect(page.locator(".requirement__row")).toHaveCount(2);
  await expect(row(page, "TECH-013")).toHaveAttribute("aria-expanded", "true");
  const before = await screen(page);

  answer();
  await expect(saving).toContainText("Confirmed by you");
  await expect(box(page)).toBeFocused();
  // On the screen, and not in `y`: the title over the list says less now.
  const now = await screen(page);
  near(now.box, before.box, "the box");
  near(now.heading, before.heading, "the heading over the row");
  near(now.first.top, before.first.top, "the row");
  await expect(openRows(page)).toHaveCount(1);

  await box(page).press("Backspace");
  await expect(page.locator(".requirement__row")).toHaveCount(1);
  await expect(openRows(page)).toHaveCount(0);
});

// Each of these takes the button that was pressed off the page. The row in hand
// stays where it is, and when its head is over the window it comes right under
// the row with the search, so that focus is never off the screen.
for (const [width, height] of [
  [1440, 900],
  [800, 1300],
  [390, 1500],
]) {
  test(`splitting, joining, changing and leaving a form keep the row in place, at ${width} by ${height}`, async ({
    page,
  }) => {
    test.setTimeout(3 * 60_000);
    await openLong(page, width, height);
    const own = requirementRow(page, "ELIG-002");
    const pressByKey = async (name: string, preventScroll = true) => {
      await heldIsOver(page);
      const button = own.getByRole("button", { name, exact: true });
      await button.evaluate(
        (el: HTMLElement, preventScroll) => el.focus({ preventScroll }),
        preventScroll,
      );
      await page.keyboard.press("Enter");
    };
    const splitting = async () => {
      await pressByKey("Split it", false);
      await own.getByLabel("First part").fill("The turnover must be ₹48 crore.");
      await own.getByLabel("Second part").fill("It is the average of three years.");
    };
    // The one that goes stands over it.
    const joining = async () => {
      await pressByKey("Join it", false);
      await heldIsOver(page);
      await own.getByRole("radio", { name: /ELIG-001/ }).check();
    };
    const changing = async () => {
      await pressByKey("Change it", false);
      await own.getByLabel("What you have to meet").fill("The turnover must be ₹48 crore.");
    };
    // A colleague changed it meanwhile, which "Save" finds.
    const crossing = async (made: RequirementsPage) => {
      await changing();
      colleagueChanges(made, "ELIG-002", "The turnover must be ₹50 crore, each year.");
      // The page's own reading of it is no longer new.
      await page.clock.setFixedTime((await page.evaluate(() => Date.now())) + 60_000);
      await pressByKey("Save", false);
      await own.getByRole("button", { name: "Use theirs" }).waitFor();
    };
    const changed = own.getByText("Changed by you today.");
    for (const [ready, press, then] of [
      [splitting, "Split it", own.getByText("Split by you today.")],
      [splitting, "Keep it as one", own.getByRole("button", { name: "Join it" })],
      [joining, "Join them", own.getByText("Joined by you today.")],
      [joining, "Keep them apart", own.getByRole("button", { name: "Join it" })],
      [changing, "Save", changed],
      [changing, "Leave it as it was", own.getByRole("button", { name: "Join it" })],
      [crossing, "Use theirs", own.getByRole("button", { name: "Join it" })],
      [crossing, "Keep mine and save", changed],
    ] as const) {
      for (const from of [60, -60]) {
        const what = `"${press}", its head ${from}px under the search`;
        const made = await openLongAgain(page);
        await openRow(page, "ELIG-002");
        await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
        await ready(made);
        const { y, foot } = await screen(page);
        await scrollTo(page, y + (await topOf(row(page, "ELIG-002"))) - foot - from);
        const before = await topOf(row(page, "ELIG-002"));
        near(before, foot + from, what);
        await pressByKey(press);
        await expect(then, what).toBeVisible();
        await settle(page);
        near(await topOf(row(page, "ELIG-002")), Math.max(before, foot + ROOM), what);
        await expect(own.locator(":focus"), what).toBeInViewport();
      }
    }

    await test.step("a part that is taken away", async () => {
      await openLongAgain(page);
      await openRow(page, "ELIG-002");
      await splitting();
      await pressByKey("Add a part", false);
      const { y, foot } = await screen(page);
      await scrollTo(page, y + (await topOf(row(page, "ELIG-002"))) - foot - 60);
      const before = await topOf(row(page, "ELIG-002"));
      await pressByKey("Take it away, the third part");
      await expect(own.getByLabel("Second part")).toBeFocused();
      await settle(page);
      near(await topOf(row(page, "ELIG-002")), before, "the row");
    });
  });
}

// ------------------------------------------------------------ a double click

// Until a part that has just changed takes a press again. The page has
// Playwright's clock already (showBid), so nobody waits for it.
const heldIsOver = (page: Page) => page.clock.fastForward(HELD_MS);

// What a second press could have done on the page, all of it.
const stands = (page: Page) =>
  page.evaluate(() => ({
    open: [...document.querySelectorAll('.requirement__row[aria-expanded="true"]')].map(
      (el) => el.id,
    ),
    forms: document.querySelectorAll(".requirement__open form, .requirement__open textarea").length,
    chips: [...document.querySelectorAll('.reqs__list [aria-pressed="true"]')].map(
      (el) => el.textContent,
    ),
    asked: document.querySelectorAll('.finish-bar [role="group"]').length,
    panel: document.querySelectorAll(".jump-to__panel").length,
  }));

async function openLong(page: Page, width: number, height = 900): Promise<void> {
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.setViewportSize({ width, height });
  await page.goto(PAGE_PATH);
  await openLongAgain(page);
}
async function openLongAgain(page: Page): Promise<RequirementsPage> {
  const made = await showRequirements(page, REQUIREMENTS_PAGES.long);
  await expect(page.locator(".requirement__row")).toHaveCount(70);
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await settle(page);
  return made;
}

for (const width of [1440, 1024, 800, 390]) {
  test(`a double click on a line of "Jump to" only jumps, at ${width} px`, async ({ page }) => {
    test.setTimeout(4 * 60_000);
    await openLong(page, width);
    const sent = changesSent(page);
    const lines = page.locator(".jump-to__line");
    await pressOn(page, jumpTo(page));
    const count = await lines.count();
    expect(count).toBe(10);
    await page.keyboard.press("Escape");

    for (let at = 0; at < count; at += 1) {
      for (const nth of [0, 1]) {
        // Each part of the line has other things of the list under it. The last
        // line's is not in the list, so the first section's rows are open for it.
        const section = page.locator(".requirement-list section").nth(at === count - 1 ? 0 : at);
        const rowIn = section.locator(".requirement__row").nth(nth);
        await heldIsOver(page);
        if ((await rowIn.getAttribute("aria-expanded")) !== "true") await rowIn.click();
        await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
        const before = await stands(page);
        expect(before.open).toHaveLength(1);
        for (const across of [0.03, 0.4, 0.95]) {
          await heldIsOver(page);
          await pressOn(page, jumpTo(page));
          const chosen = lines.nth(at);
          const words = await chosen.textContent();
          await chosen.evaluate((el: HTMLElement) => {
            el.closest(".jump-to__panel")!.scrollTop = el.offsetTop;
          });
          await pressTwice(page, chosen, across);
          const what = `"${words}" at ${across} with row ${nth + 1} open`;
          expect(await stands(page), what).toEqual(before);
          await expect(page.locator("h2:focus"), what).toHaveCount(1);
          expect(sent, what).toEqual([]);
        }
      }
    }
  });
}

for (const [width, height] of [
  [1440, 900],
  [1440, 600],
  [800, 900],
  [390, 844],
]) {
  test(`a double click on what moves the page does only that, at ${width} by ${height}`, async ({
    page,
  }) => {
    await openLong(page, width, height);
    const sent = changesSent(page);

    await test.step('"Jump to" where the panel has no room: the page moves, and nothing is chosen', async () => {
      const { y } = await screen(page);
      await pressTwice(page, jumpTo(page));
      const after = await stands(page);
      expect(after.open).toHaveLength(1);
      expect(after.forms).toBe(0);
      // Where it did not have to move, the second press closes it.
      expect(after.panel).toBe((await screen(page)).y === y ? 0 : 1);
      expect(sent).toEqual([]);
      if (after.panel > 0) await page.keyboard.press("Escape");
    });

    const chip = (name: string) => page.getByRole("button", { name: new RegExp(`^${name} \\d+$`) });
    // Each of these with the list at its top and far down.
    for (const down of [false, true]) {
      const where = down ? "far down" : "at the top";
      const place = async () => {
        // Opening the page again renews the session.
        sent.length = 0;
        await heldIsOver(page);
        if (down) await goDownTo(page, "TECH-030");
      };
      await test.step(`the ways out of a search that finds nothing, ${where}`, async () => {
        for (const [under, words, press] of [
          ["Need a look", "turnover", "See all 6"],
          ["Need a look", "turnover", "Clear the search"],
          ["All", "helicopter", "Clear the search"],
          ["Optional", "UDIN", "See it"],
        ]) {
          await openLongAgain(page);
          await place();
          const [own] = (await stands(page)).open;
          await box(page).pressSequentially(words);
          await chip(under).click();
          const none = page.locator(".reqs__none");
          const before = await stands(page);
          const button = none.getByRole("button", { name: press });
          // In a low window it is under the bar, and a person scrolls to it.
          await expect(button).toBeVisible();
          await button.evaluate((el) => el.scrollIntoView({ block: "center" }));
          await pressTwice(page, button, 0.3);
          await expect(none).toHaveCount(0);
          const after = await stands(page);
          expect({ ...after, open: [], chips: [] }, press).toEqual({
            ...before,
            open: [],
            chips: [],
          });
          // The row that the search had closed is open again once it is cleared,
          // and no other ever is.
          expect(after.open, `${press}, ${where}`).toEqual(
            press === "Clear the search" ? [own] : [],
          );
          expect(sent, press).toEqual([]);
        }
      });

      await test.step(`"See all" in the line under the box, ${where}`, async () => {
        await openLongAgain(page);
        await chip("Mandatory").click();
        await place();
        await box(page).pressSequentially("turnover");
        await pressTwice(page, page.locator(".find-row__way"));
        await expect(page.locator(".find-row__way")).toHaveCount(0);
        expect((await stands(page)).open).toEqual([]);
        expect(sent).toEqual([]);
      });
    }
  });
}

test('a double click on "See where they all came from" only goes there', async ({ page }) => {
  for (const [width, height] of [
    [1440, 900],
    [1440, 600],
    [1024, 900],
  ]) {
    await openLong(page, width, height);
    const sent = changesSent(page);
    const before = await stands(page);
    const link = page.getByRole("button", { name: "See where they all came from" });
    await link.scrollIntoViewIfNeeded();
    const opened: string[] = [];
    page.on("popup", (popup) => opened.push(popup.url()));
    await pressTwice(page, link);
    await expect(page.getByRole("heading", { name: "Did TenderOS miss anything?" })).toBeFocused();
    expect(await stands(page)).toEqual(before);
    // A tab that opens says so a moment later.
    await page.waitForTimeout(300);
    expect(opened).toEqual([]);
    expect(sent).toEqual([]);
  }
});

// ------------------------------------------------------------ the panel, and low windows

test("the panel fits between its button and the finish bar", async ({ page }) => {
  await open(page, 1440);
  for (const [width, height] of [
    [1440, 900],
    [1440, 600],
    [800, 700],
    [390, 700],
  ]) {
    await page.setViewportSize({ width, height });
    for (const y of [0, 5_000]) {
      await scrollTo(page, y);
      await pressOn(page, jumpTo(page));
      const panel = page.locator(".jump-to__panel");
      const { bar } = await screen(page);
      const at = await panel.evaluate((el) => {
        const { top, bottom, left, right } = el.getBoundingClientRect();
        return { top, bottom, left, right };
      });
      const where = `at ${width} by ${height}, ${y} down`;
      expect(at.bottom, `over the bar, ${where}`).toBeLessThanOrEqual(bar);
      expect(at.bottom - at.top, `four lines at least, ${where}`).toBeGreaterThanOrEqual(4 * 44);
      expect(at.left, where).toBeGreaterThanOrEqual(0);
      expect(at.right, where).toBeLessThanOrEqual(width);
      // Its last line is reached inside it.
      await line(page, "Did TenderOS miss anything?").scrollIntoViewIfNeeded();
      await expect(line(page, "Did TenderOS miss anything?")).toBeInViewport();
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await expect(jumpTo(page)).toBeFocused();
    }
  }
});

test("the section the reader is in is marked in the panel", async ({ page }) => {
  await open(page, 1440);
  const marked = page.locator('.jump-to__line[aria-current="true"]');
  await pressOn(page, jumpTo(page));
  await expect(marked).toHaveCount(0);
  await page.keyboard.press("Escape");
  await jump(page, "The work itself");
  await pressOn(page, jumpTo(page));
  await expect(marked).toHaveCount(1);
  await expect(marked).toContainText("The work itself");
});

test("in a window 500px high or less the row does not stay, and focus is never off the screen", async ({
  page,
}) => {
  await open(page, 1440, 501);
  await scrollTo(page, 5_000);
  await expect(box(page)).toBeInViewport();
  for (const height of [500, 480]) {
    await page.setViewportSize({ width: 1440, height });
    await scrollTo(page, 5_000);
    await expect(box(page), `at ${height}`).not.toBeInViewport();
  }

  await scrollTo(page, 0);
  await box(page).pressSequentially("cable");
  await goDownTo(page, "TECH-200");
  await row(page, "TECH-200").click();
  await scrollTo(page, 0);
  await box(page).press("Escape");
  await expect(page.locator(":focus")).toBeInViewport();
});

test("the browser's own find has every row to find", async ({ page }) => {
  await open(page, 390, 844);
  await expect(page.locator(".requirement__row")).toHaveCount(300);
  // Drawn, and not only there: content that is skipped has no height.
  const flat = await page
    .locator(".requirement__row")
    .evaluateAll((rows) => rows.filter((el) => el.getBoundingClientRect().height < 40).length);
  expect(flat).toBe(0);
});
