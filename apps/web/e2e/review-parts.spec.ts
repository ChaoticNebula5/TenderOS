import type { Page } from "@playwright/test";

import { expect, settle, test } from "./support/harnessTest.js";
import { serveKit } from "./support/kit.js";
import { SCREENS } from "./support/screens.js";

// How the parts of a review page work together, on their gallery pages (kit/):
// where the columns go, that the finish bar and the outcome lines never hide
// what has focus, where focus goes in the bar's question and after a decision,
// and the tab a document opens in. Needs the running stack.
//
// Focus and scrolling differ between browsers. CI runs Chromium; this file is
// the one to run by hand in Firefox and WebKit when the bar, the lines or the
// queue change. WebKit reports an inline style of its own for every <select>, so
// a test on the bar's own page ends there with that and nothing else.

const pathOf = (id: string) => SCREENS.find((screen) => screen.id === id)!.path;

async function openKit(page: Page, id: string, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await serveKit(page);
  await page.goto(pathOf(id));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

const box = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!;

// The half second for which the bar takes no press after a question in it opens
// or closes (src/hooks/useHeldStill.ts).
const waitUntilTaken = (page: Page) => page.waitForTimeout(550);

test.describe("the columns of a review page", () => {
  for (const [width, columns] of [
    [1440, 3],
    [1240, 3],
    [1239, 2],
    [761, 2],
    [760, 1],
    [380, 1],
  ]) {
    test(`are ${columns} at ${width} px`, async ({ page }) => {
      await openKit(page, "kit-review", { width, height: 900 });
      const queue = await box(page, ".review__queue");
      const work = await box(page, ".review__work");
      const rail = await box(page, ".review__rail");

      const beside = (left: typeof work, right: typeof work) => {
        expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);
        expect(right.y).toBeCloseTo(left.y, 0);
      };
      const below = (top: typeof work, under: typeof work) => {
        expect(under.x).toBeCloseTo(top.x, 0);
        expect(under.y).toBeGreaterThanOrEqual(top.y + top.height);
      };
      if (columns === 1) below(queue, work);
      else beside(queue, work);
      if (columns === 3) beside(work, rail);
      else below(work, rail);

      const { needs, has } = await page.evaluate(() => ({
        needs: document.documentElement.scrollWidth,
        has: document.documentElement.clientWidth,
      }));
      expect(needs).toBeLessThanOrEqual(has);
    });
  }

  for (const [size, position] of [
    [{ width: 1440, height: 900 }, "sticky"],
    [{ width: 761, height: 501 }, "sticky"],
    [{ width: 760, height: 900 }, "static"],
    [{ width: 1440, height: 500 }, "static"],
  ] as const) {
    test(`end in a ${position} bar at ${size.width} by ${size.height}`, async ({ page }) => {
      await openKit(page, "kit-review", size);
      await expect(page.locator(".finish-bar")).toHaveCSS("position", position);
    });
  }
});

// How far the control with focus, and the ring round it, is under the bar or
// over the top of the window. Null when focus is in the bar or on the page.
const hidden = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const bar = document.querySelector(".finish-bar")!;
    if (el === document.body || bar.contains(el)) return null;
    const { top, bottom } = el.getBoundingClientRect();
    const name = (el.textContent || el.tagName).slice(0, 30);
    const by = Math.max(bottom + 4 - bar.getBoundingClientRect().top, 4 - top);
    return { name, by: Math.round(by) };
  });

test.describe("the finish bar never hides what has focus", () => {
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1100, height: 800 },
    { width: 1440, height: 600 },
  ]) {
    for (const bar of ["as it is", "with a field open in it"]) {
      test(`at ${size.width} by ${size.height}, ${bar}`, async ({ page }) => {
        await openKit(page, "kit-review", size);
        if (bar !== "as it is") {
          await page.getByRole("button", { name: "Send back" }).click();
          await expect(page.getByLabel("What to look at again")).toBeVisible();
        }
        for (const key of ["Tab", "Shift+Tab"]) {
          // From the top of the page going down, and from its end going up.
          await page.evaluate((up) => {
            const all = [...document.querySelectorAll<HTMLElement>("button, textarea")];
            (up ? all[all.length - 1] : all[0]).focus();
          }, key === "Shift+Tab");
          const seen: { name: string; by: number }[] = [];
          // More presses than there are controls, and none past the last.
          for (let i = 0; i < 30; i++) {
            await page.keyboard.press(key);
            await settle(page);
            if (await page.evaluate(() => document.activeElement === document.body)) break;
            const stop = await hidden(page);
            if (stop) seen.push(stop);
          }
          expect(seen.length, key).toBeGreaterThan(12);
          expect(
            seen.filter(({ by }) => by > 0),
            key,
          ).toEqual([]);
        }
      });
    }
  }

  // For a text area a browser shows the line with the caret, not the box. The
  // shared one sees to itself; the bar is what helps any other.
  test("a plain text area too, in full", async ({ page }) => {
    await openKit(page, "kit-review", { width: 1440, height: 900 });
    await page.evaluate(() => {
      const note = document.createElement("textarea");
      note.rows = 12;
      note.setAttribute("aria-label", "Note");
      document.querySelector(".review__work")!.append(note);
      const buttons = document.querySelectorAll<HTMLElement>(".review__work button");
      buttons[buttons.length - 1].focus();
      // Its first line shows, so the browser has nothing to scroll to.
      const bar = document.querySelector(".finish-bar")!.getBoundingClientRect();
      window.scrollBy(0, note.getBoundingClientRect().top - (bar.top - 60));
    });
    await settle(page);
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Note")).toBeFocused();
    await settle(page);
    expect((await hidden(page))!.by).toBeLessThanOrEqual(0);
  });

  test("a row reached with the arrow keys too", async ({ page }) => {
    await openKit(page, "kit-review", { width: 1440, height: 600 });
    const last = page.getByRole("button", { name: /^R-014/ });
    // It starts out under the bar, or this would prove nothing.
    const bar = await box(page, ".finish-bar");
    const row = (await last.boundingBox())!;
    expect(row.y + row.height).toBeGreaterThan(bar.y);

    await page.getByRole("button", { name: /^R-012/ }).focus();
    await page.keyboard.press("End");
    await expect(last).toBeFocused();
    await settle(page);
    expect((await hidden(page))!.by).toBeLessThanOrEqual(0);
  });

  // The bar's own controls are always in sight, so nothing has to move.
  test("and what is in the bar never moves the page", async ({ page }) => {
    await openKit(page, "kit-review", { width: 1440, height: 600 });
    await page.evaluate(() => scrollTo({ top: 60, behavior: "instant" }));
    await settle(page);
    const places: Record<string, number> = {};
    const place = async (after: string) => {
      await settle(page);
      places[after] = await page.evaluate(() => scrollY);
    };
    await place("the start");
    for (const [open, close] of [
      ["Finish review", "Not yet"],
      ["Send back", "Keep working"],
      ["Stop the bid", "Keep working"],
    ]) {
      await page.locator(".finish-bar").getByRole("button", { name: open }).press("Enter");
      await place(open);
      if (open === "Send back") {
        await page.keyboard.type("Look at p. 25.\nAnd at p. 40.");
        await place("a note typed");
      }
      await page.keyboard.press("Tab");
      await place(`Tab in "${open}"`);
      await waitUntilTaken(page);
      await page.getByRole("button", { name: close }).press("Enter");
      await place(`${close}, from "${open}"`);
      await waitUntilTaken(page);
    }
    // There is more page to move to.
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight - innerHeight),
    ).toBeGreaterThan(100);
    expect([...new Set(Object.values(places))], JSON.stringify(places)).toEqual([60]);
  });

  // On a phone the bar is the page's end, and a box measured short for a moment
  // would leave the page scrolled up by as much.
  test("and a note grows with its words, and never moves the page", async ({ page }) => {
    for (const viewport of [
      { width: 380, height: 844 },
      { width: 1440, height: 900 },
    ]) {
      await openKit(page, "kit-review", viewport);
      await page.locator(".finish-bar").getByRole("button", { name: "Send back" }).press("Enter");
      const note = page.getByLabel("What to look at again");
      await expect(note).toBeFocused();
      const heights = () =>
        note.evaluate((el) => ({ shown: el.clientHeight, words: el.scrollHeight }));
      const empty = await heights();
      await page.keyboard.type("Look at p. 25.\nAnd at p. 40.\nThen at p. 41.\nAnd at the forms.");
      const typed = await heights();
      expect(typed.shown).toBeGreaterThan(empty.shown);
      expect(typed.words).toBe(typed.shown);

      await page.evaluate(() => scrollTo({ top: 1e6, behavior: "instant" }));
      await settle(page);
      const before = await page.evaluate(() => scrollY);
      expect(before).toBeGreaterThan(100);
      await page.keyboard.type(" All of them.");
      await settle(page);
      expect(await page.evaluate(() => scrollY)).toBe(before);

      // A very long one scrolls in its box, and the page stays in sight.
      await note.fill("One more line.\n".repeat(60));
      const long = await heights();
      expect(long.words).toBeGreaterThan(long.shown);
      expect(long.shown).toBeLessThanOrEqual(viewport.height * 0.3);
    }
  });

  test("and a press never moves the page under the pointer", async ({ page }) => {
    await openKit(page, "kit-review", { width: 1440, height: 600 });
    // The keyboard was used last.
    await page.keyboard.press("Tab");
    await settle(page);

    // Confirm, with its lower half under the bar.
    const confirm = page.getByRole("button", { name: "Confirm" });
    const reason = page.getByLabel("Your reason");
    for (const control of [confirm, reason]) {
      await page.setViewportSize({ width: 1100, height: 600 });
      await control.evaluate((el) => {
        const bar = document.querySelector(".finish-bar")!.getBoundingClientRect();
        const its = el.getBoundingClientRect();
        window.scrollBy({ top: its.top + its.height / 2 - bar.top, behavior: "instant" });
      });
      // WebKit moves one pixel more, about 230 ms after a script's scroll, and
      // does so with no press at all.
      await page.waitForTimeout(500);
      const before = await page.evaluate(() => scrollY);
      const at = (await control.boundingBox())!;
      const bar = await box(page, ".finish-bar");
      expect(at.y + at.height).toBeGreaterThan(bar.y + 10);

      await page.mouse.move(at.x + at.width / 2, at.y + 8);
      await page.mouse.down();
      await settle(page);
      expect(await page.evaluate(() => scrollY)).toBe(before);
      await page.mouse.up();
    }
    await expect(reason).toBeFocused();
  });
});

// The question a review's bar asks takes the place of the button that opened
// it, so focus has to be put in it, and back.
test.describe("the question in the finish bar", () => {
  const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
  const press = async (page: Page, name: string) => {
    await button(page, name).focus();
    await page.keyboard.press("Enter");
  };

  // The question opens under the pointer, so the second press of a double click
  // is over an answer. It is not one: nothing is sent, and focus stays put.
  for (const width of [1440, 800, 380]) {
    test(`a double click does not answer it, at ${width} px`, async ({ page }) => {
      for (const [opener, question] of [
        ["Finish review", "Finish the compliance review?"],
        ["Send back", "Send back for another check?"],
        ["Stop the bid", "Stop this bid?"],
      ]) {
        await openKit(page, "kit-finish", { width, height: 900 });
        const at = (await button(page, opener).boundingBox())!;
        const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
        await page.mouse.dblclick(x, y);
        await settle(page);
        await expect(page.getByRole("group", { name: question })).toBeVisible();
        // The one that is under the pointer then, or this would prove little.
        if (opener === "Finish review" && width > 380) {
          const under = ([left, top]: number[]) =>
            document.elementFromPoint(left, top)?.closest("button")?.textContent;
          expect(await page.evaluate(under, [x, y])).toBe("Finish and move on");
        }
        const holds = opener === "Send back" ? page.getByLabel("What to look at again") : null;
        const safe = opener === "Finish review" ? "Not yet" : "Keep working";
        await expect(holds ?? button(page, safe)).toBeFocused();
        // A decision that was sent shows as saving, and then as refused.
        await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
        await expect(page.getByRole("alert")).toHaveCount(0);
      }
      // The same place takes a press once the question has been there a moment.
      await waitUntilTaken(page);
      await button(page, "Stop the bid").click();
      await expect(button(page, "Stopping...")).toBeVisible();
    });
  }

  test("opens on its safe button, and gives focus back", async ({ page }) => {
    await openKit(page, "kit-finish", { width: 1440, height: 900 });
    for (const [opener, safe] of [
      ["Finish review", "Not yet"],
      ["Stop the bid", "Keep working"],
    ]) {
      await press(page, opener);
      await expect(button(page, safe)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(button(page, opener)).toBeFocused();
      await waitUntilTaken(page);
      await page.keyboard.press("Enter");
      await expect(button(page, safe)).toBeFocused();
      await waitUntilTaken(page);
      await page.keyboard.press("Enter");
      await expect(button(page, opener)).toBeFocused();
      await waitUntilTaken(page);
    }
  });

  test("keeps focus on the button through saving and a refusal", async ({ page }) => {
    await openKit(page, "kit-finish", { width: 1440, height: 900 });
    await press(page, "Finish review");
    await waitUntilTaken(page);
    await press(page, "Finish and move on");
    await expect(button(page, "Finishing...")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(button(page, "Finishing...")).toBeFocused();
    await expect(page.getByRole("alert")).toHaveText(
      "Your decision has not been saved. Try again.",
    );
    await expect(button(page, "Finish and move on")).toBeFocused();
  });

  test("goes to the note when there is none, and to the first step of a sign-off", async ({
    page,
  }) => {
    await openKit(page, "kit-finish", { width: 1440, height: 900 });
    const note = page.getByLabel("What to look at again");
    await press(page, "Send back");
    await expect(note).toBeFocused();
    await waitUntilTaken(page);
    await press(page, "Send back");
    await expect(note).toBeFocused();
    await expect(page.getByText("Say what to look at again.")).toBeVisible();

    await page
      .getByLabel("The bar for")
      .selectOption({ label: "A sign-off, which goes back to a step" });
    await press(page, "Send back");
    await expect(button(page, "Requirements")).toBeFocused();
  });
});

test.describe("the outcome lines never hide what has focus", () => {
  // How far the control with focus, and the ring round it, is under the lines
  // or past the foot of the window. Null when focus is in them or on the page.
  const covered = (page: Page) =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const lines = document.querySelector(".outcome-lines")!;
      if (el === document.body || lines.contains(el)) return null;
      const { top, bottom } = el.getBoundingClientRect();
      const by = Math.max(
        lines.getBoundingClientRect().bottom - (top - 4),
        bottom + 4 - document.documentElement.clientHeight,
      );
      return { name: el.textContent, by: Math.round(by) };
    });

  for (const size of [
    { width: 1440, height: 600 },
    { width: 380, height: 844 },
  ]) {
    test(`on the way down and back up, at ${size.width} px`, async ({ page }) => {
      await openKit(page, "kit-outcome-line", size);
      await page.getByRole("button", { name: "Say them again in a moment" }).focus();
      for (const key of ["Tab", "Shift+Tab"]) {
        const seen: { name: string | null; by: number }[] = [];
        for (let i = 0; i < 13; i++) {
          await page.keyboard.press(key);
          await settle(page);
          seen.push((await covered(page))!);
        }
        expect(new Set(seen.map(({ name }) => name)).size, key).toBe(13);
        expect(
          seen.filter(({ by }) => by > 0),
          key,
        ).toEqual([]);
      }
    });
  }

  test("when they come over it", async ({ page }) => {
    await openKit(page, "kit-outcome-line", { width: 1440, height: 600 });
    const dismiss = page.getByRole("button", { name: "Dismiss" });
    for (let left = 3; left > 0; left--) {
      await expect(dismiss).toHaveCount(left);
      await dismiss.first().click();
    }
    await expect(page.locator(".outcome-lines")).toHaveCount(0);

    await page.getByRole("button", { name: "Say them again in a moment" }).click();
    await page.getByRole("button", { name: "Item 4 on the page" }).evaluate((item) => {
      item.focus({ preventScroll: true });
      window.scrollBy({ top: item.getBoundingClientRect().top - 10, behavior: "instant" });
    });
    await expect(page.locator(".outcome-lines")).toBeVisible();
    await settle(page);
    const item = (await covered(page))!;
    expect(item.name).toBe("Item 4 on the page");
    expect(item.by).toBeLessThanOrEqual(0);
  });

  test("and do not stay in a window that is too low for them", async ({ page }) => {
    await openKit(page, "kit-outcome-line", { width: 844, height: 500 });
    await expect(page.locator(".outcome-lines")).toHaveCSS("position", "static");
    await page.setViewportSize({ width: 844, height: 501 });
    await expect(page.locator(".outcome-lines")).toHaveCSS("position", "sticky");
  });
});

test.describe("after a decision", () => {
  const row = (page: Page, code: string) =>
    page.getByRole("button", { name: new RegExp(`^${code} `) });
  const decide = async (page: Page) => {
    await page.getByRole("button", { name: "Confirm" }).focus();
    await page.keyboard.press("Enter");
  };

  test("focus goes to the next item to do, then to the queue's heading", async ({ page }) => {
    await openKit(page, "kit-review", { width: 1440, height: 900 });
    for (const [code, left] of [
      ["R-013", "2 need your judgement"],
      ["R-014", "1 need your judgement"],
    ]) {
      await decide(page);
      await expect(row(page, code)).toBeFocused();
      await expect(row(page, code)).toHaveAttribute("aria-current", "true");
      await expect(page.getByRole("heading", { name: left })).toBeVisible();
    }
    // R-011 was done before, so nothing is left to go round to.
    await decide(page);
    await expect(page.getByRole("heading", { name: "All reviewed" })).toBeFocused();
  });

  test("in one column it goes to the next item's own heading", async ({ page }) => {
    await openKit(page, "kit-review", { width: 380, height: 844 });
    await decide(page);
    const next = page.getByRole("heading", { name: "Average annual turnover" });
    await expect(next).toBeFocused();
    await expect(next).toBeInViewport();
  });
});

for (const width of [1440, 380]) {
  test(`focus stays in a queue whose focused row goes, at ${width} px`, async ({ page }) => {
    await openKit(page, "kit-queue", { width, height: 900 });
    const queue = page.locator(".queue").last();
    const row = (code: string) => queue.getByRole("button", { name: new RegExp(`^${code} `) });

    await page.getByRole("button", { name: "Take R-014 in a moment" }).click();
    await row("R-014").focus();
    await expect(row("R-014")).toBeHidden();
    await expect(row("R-011")).toBeFocused();
    // Tab goes on from there, not from the top of the page.
    await page.keyboard.press("ArrowDown");
    await expect(row("R-012")).toBeFocused();

    await page.getByRole("button", { name: "Take all in a moment" }).click();
    await row("R-013").focus();
    await expect(queue.getByText("Nothing is left to check.")).toBeVisible();
    await expect(queue.getByRole("heading", { name: "0 to check" })).toBeFocused();
  });
}

test.describe("a document", () => {
  const PDF = {
    contentType: "application/pdf",
    headers: { "content-disposition": 'inline; filename="Corrigendum 2.pdf"' },
    body: "%PDF-1.4\n%%EOF\n",
  };
  const openPdf = (page: Page) => page.getByRole("button", { name: "Open p. 3 in the document" });
  // With the keyboard: WebKit does not give a button focus for a click.
  const pressOpenPdf = async (page: Page) => {
    const opened = page.waitForEvent("popup");
    await openPdf(page).focus();
    await page.keyboard.press("Enter");
    return opened;
  };

  // Holds the API's answer back until the test lets it go.
  async function holdFile(page: Page, id: string, answer: Parameters<typeof page.route>[1]) {
    let letGo = () => {};
    const held = new Promise<void>((resolve) => (letGo = resolve));
    await page.route(`**/api/documents/${id}/file`, async (route, request) => {
      await held;
      await answer(route, request);
    });
    return letGo;
  }

  // Playwright's browsers say they show no PDFs, and then no tab is opened.
  const withPdfViewer = (page: Page) =>
    page.addInitScript(() =>
      Object.defineProperty(Navigator.prototype, "pdfViewerEnabled", { get: () => true }),
    );

  test("has its tab at the press, before the file has come, and is shown there", async ({
    page,
  }) => {
    await withPdfViewer(page);
    await openKit(page, "kit-paper", { width: 1440, height: 900 });
    const letGo = await holdFile(page, "live-pdf", (route) => route.fulfill(PDF));

    const tab = await pressOpenPdf(page);
    expect(await tab.title()).toBe("Opening Corrigendum 2.pdf...");
    expect(await tab.evaluate(() => window.opener)).toBeNull();
    await expect(page.getByRole("button", { name: "Opening..." }).last()).toBeFocused();

    // This browser has no viewer, so what the tab is sent to is saved by it.
    const sent = tab.waitForEvent("download");
    letGo();
    expect((await sent).url()).toMatch(/^blob:/);
    await expect(openPdf(page)).toBeFocused();
    expect(page.context().pages()).toHaveLength(2);
  });

  test("that is refused closes its tab, and says who can open it", async ({ page }) => {
    await withPdfViewer(page);
    await openKit(page, "kit-paper", { width: 1440, height: 900 });
    const letGo = await holdFile(page, "live-pdf", (route) =>
      route.fulfill({
        status: 403,
        json: { error: { code: "DOCUMENT_RESTRICTED", details: { restricted_to: "pricing" } } },
      }),
    );

    const tab = await pressOpenPdf(page);
    const closed = tab.waitForEvent("close");
    letGo();
    await closed;
    await expect(
      page.getByRole("alert").filter({ hasText: "Only pricing roles can open this file." }),
    ).toHaveCount(3);
    await expect(openPdf(page)).toBeFocused();
  });

  test("that is saved has no tab", async ({ page }) => {
    await withPdfViewer(page);
    await openKit(page, "kit-paper", { width: 1440, height: 900 });
    const letGo = await holdFile(page, "live-sheet", (route) =>
      route.fulfill({
        contentType: "application/octet-stream",
        headers: { "content-disposition": 'attachment; filename="Quantities.xlsx"' },
        body: "PK",
      }),
    );

    const saved = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download the document" }).last().click();
    expect(page.context().pages()).toHaveLength(1);
    letGo();
    expect((await saved).suggestedFilename()).toBe("Quantities.xlsx");
    expect(page.context().pages()).toHaveLength(1);
  });
});

test("an evidence slip is pressed anywhere on it", async ({ page }) => {
  await openKit(page, "kit-paper", { width: 1440, height: 900 });
  const hit = await page
    .locator(".slip")
    .first()
    .evaluate((slip) => {
      slip.scrollIntoView({ block: "center" });
      const { left, top, width, height } = slip.getBoundingClientRect();
      return [
        [left + 4, top + 4],
        [left + width / 2, top + height / 2],
        [left + width - 4, top + height - 4],
      ].map(([x, y]) => document.elementFromPoint(x, y)?.textContent);
    });
  expect(hit).toEqual(Array(3).fill("Open Metro line 4, signalling"));
});
