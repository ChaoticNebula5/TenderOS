import { AxeBuilder } from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import { CHAPTERS, SIZES, THEMES, expect, faint, goTo, ground, open, settle, test, toggle } from "./support.ts";
import type { Chapter, Drawn } from "./support.ts";

// The page in both themes at 1440 and 380 px, in every chapter: axe, the contrast of
// its text against the pixels behind it, the keyboard, the header's theme button, and
// reduced motion.

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];
const HIDE_TEXT =
  "header *, main *, footer *, #labels * { color: transparent !important; text-decoration-color: transparent !important }";
const HIDE_RING = "* { outline-color: transparent !important }";

// The states a chapter shows once it is used. Statements 1, 3 and 5 of the draft are the
// supported, the unsupported and the flagged one.
const STATES: Partial<Record<Chapter, string[]>> = {
  proof: [".cls li:nth-child(1) button", ".cls li:nth-child(3) button", ".cls li:nth-child(5) button"],
  stress: [".causes button:nth-child(1)"],
};

for (const [size, viewport] of Object.entries(SIZES)) {
  for (const theme of THEMES) {
    test.describe(`${theme} at ${size} px`, () => {
      test.use({ viewport, colorScheme: theme });

      test("axe finds nothing, and every text is measured and clear", async ({ page }) => {
        await open(page);
        const found: string[] = [];
        const look = async (where: string, end = false) => {
          // axe reads the whole page wherever it is scrolled to.
          if (!end) found.push(...(await axeFindings(page)).map((f) => `${where}: ${f}`));
          found.push(...(await faint(page, await textOnScreen(page), HIDE_TEXT)).map((f) => `${where}: ${f}`));
        };
        for (const chapter of CHAPTERS) {
          for (const end of size === "380" ? [false, true] : [false]) {
            await goTo(page, chapter, end);
            await look(chapter, end);
            for (const button of STATES[chapter] ?? []) {
              await page.locator(`#${chapter} ${button}`).click();
              await page.mouse.move(0, 0);
              await goTo(page, chapter, end);
              await look(`${chapter}, ${button}`, end);
            }
          }
        }
        await page.evaluate(() => scrollTo({ top: document.body.scrollHeight, behavior: "instant" }));
        await settle(page);
        await look("the end");
        found.push(...(await neverMeasured(page)));
        expect(found).toEqual([]);
      });

      test("Tab reaches every control in order, with a ring that shows", async ({ page }) => {
        await open(page);
        const controls = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>("a[href], button")]
            .filter((el) => el.offsetParent !== null || el.closest("header"))
            .filter((el) => el.getClientRects().length > 0)
            .map((el) => el.ariaLabel ?? (el.textContent ?? "").trim()),
        );
        const reached: string[] = [];
        const found: string[] = [];
        await page.evaluate(() => {
          document.body.tabIndex = -1;
          document.body.focus();
          document.body.removeAttribute("tabindex");
        });
        for (;;) {
          await page.keyboard.press("Tab");
          await settle(page);
          const stop = await ringOnScreen(page);
          if (!stop || reached.length > controls.length) break;
          reached.push(stop.name);
          if (!/^solid 2px /.test(stop.outline)) found.push(`${stop.name}: its ring is ${stop.outline}`);
          // Chromium scrolls a control only just into view, so the window may cut one side.
          if (stop.boxes.length < 3) found.push(`${stop.name}: its ring is cut off by the window ${stop.where}`);
          found.push(...(await faint(page, [stop], HIDE_RING)));
        }
        expect(reached).toEqual(controls);
        expect(found).toEqual([]);
      });

      test("the theme button is an icon of its own, apart from the links", async ({ page }) => {
        await open(page);
        const button = toggle(page);
        await expect(button).toHaveRole("button");
        // The header's last item, and no part of its navigation.
        expect(await button.evaluate((el) => el.matches("header > :last-child"))).toBe(true);
        expect(await button.evaluate((el) => el.closest("nav"))).toBeNull();

        const box = await boxOf(button);
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        // It reaches into the header's padding: the header is no taller for it.
        const header = await boxOf(page.locator("header"));
        expect(header.height).toBe(59);
        expect(box.y).toBeGreaterThanOrEqual(header.y);
        expect(box.y + box.height).toBeLessThanOrEqual(header.y + header.height);
        await expect(button).toHaveCSS("border-style", "none");
        await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

        const icon = await boxOf(button.locator("svg"));
        const links = page.getByRole("navigation").getByRole("link");
        if (size === "380") {
          // No empty navigation is left for a screen reader to announce.
          await expect(page.getByRole("navigation")).toHaveCount(0);
        } else {
          const [evidence, impact] = [await boxOf(links.nth(2)), await boxOf(links.nth(3))];
          const betweenLinks = impact.x - (evidence.x + evidence.width);
          expect(icon.x - (impact.x + impact.width)).toBeGreaterThan(2 * betweenLinks);
          const rule = theme === "light" ? "rgba(30, 25, 19, 0.13)" : "rgba(243, 236, 225, 0.14)";
          await expect(page.getByRole("navigation")).toHaveCSS("border-right", `1px solid ${rule}`);
        }

        // Its own pixels against the header's ground: a thin line covers little of its box.
        const ink = async (state: string): Promise<string[]> => {
          const colour = await ground(page);
          const boxes = [[icon.x, icon.y, icon.width, icon.height]];
          return faint(page, [{ name: `the icon ${state}`, colour, min: 3, boxes, share: 0.95 }], "");
        };
        expect(await ink("at rest")).toEqual([]);
        await button.hover();
        expect(await ink("under the pointer")).toEqual([]);
        // The amber the links turn under the pointer.
        await expect(button).toHaveCSS("color", theme === "light" ? "rgb(133, 86, 32)" : "rgb(201, 138, 71)");
      });
    });
  }

  test(`reduced motion at ${size} px: every chapter stands still, and the toggle does not fade`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: "light" });
    await open(page);
    const moved: string[] = [];
    for (const chapter of CHAPTERS) {
      await goTo(page, chapter);
      if (await moves(page)) moved.push(chapter);
    }
    expect(moved).toEqual([]);
    await toggle(page).click();
    await settle(page);
    expect(await ground(page)).toBe("rgb(21, 17, 13)");
  });
}

test("the heading's band draws in once, then marks a cited line, and never runs again", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // Every event of the band, with its width and the cited lines on the documents then.
  await page.addInitScript(() => {
    const seen: unknown[] = ((window as unknown as { __band: unknown[] }).__band = []);
    for (const kind of ["transitionrun", "transitionend", "animationstart"]) {
      document.addEventListener(
        kind,
        ({ target }) => {
          if (!(target instanceof Element) || !target.matches("h1 .cited")) return;
          const cited = document.querySelectorAll('[data-s="cited"]').length;
          seen.push([kind, parseFloat(getComputedStyle(target).backgroundSize), cited]);
        },
        true,
      );
    }
  });
  const seen = () =>
    page.evaluate(() => (window as unknown as { __band: [string, number, number][] }).__band);

  await open(page);
  const band = page.locator("h1 .cited");
  await expect.poll(seen).toHaveLength(2);
  const [start, end] = await seen();
  expect([start[0], start[2]]).toEqual(["transitionrun", 0]);
  // The event comes a frame or two after the start, when the band is still narrow.
  expect(start[1]).toBeLessThan(40);
  expect(end).toEqual(["transitionend", 100, 0]);
  await expect(page.locator('[data-s="cited"] .ct')).toHaveText("ISO/IEC 27001:2022");
  await expect(band).toHaveCSS("transition-property", "background-size");
  await expect(band).toHaveCSS("transition-duration", "0.65s");

  // Away and back: the document's mark goes with the overview, and the band stays.
  await goTo(page, "match");
  await expect(page.locator('[data-s="cited"]')).toHaveCount(0);
  await goTo(page, "top");
  await expect(page.locator('[data-s="cited"]')).toHaveCount(1);
  await page.waitForTimeout(1_000);
  await expect(band).toHaveCSS("background-size", "100% 100%");
  expect(await seen()).toHaveLength(2);
});

test("with reduced motion both highlights are simply there, and wait for nothing", async ({ page }) => {
  // The sweep waits for the fonts. Here that never ends, so nothing is ever drawn in.
  await page.addInitScript(() => {
    Object.defineProperty(document.fonts, "ready", { value: new Promise(() => {}) });
  });
  await open(page);
  const band = page.locator("h1 .cited");
  await expect(page.locator('[data-s="cited"] .ct')).toHaveText("ISO/IEC 27001:2022");
  await expect(band).toHaveCSS("background-size", "100% 100%");
  await expect(band).not.toHaveClass(/drawn/);
});

test("the header marks the link of the chapter on screen, and none in the first and last", async ({
  page,
}) => {
  await open(page);
  const links = page.getByRole("navigation").getByRole("link");
  await expect(links).toHaveText(["Analysis", "Eligibility", "Evidence", "Impact"]);
  const marked: Record<string, string[]> = {};
  // Down the page and back up, so a mark left behind is seen.
  for (const chapter of [...CHAPTERS, "match", "top"] as Chapter[]) {
    await goTo(page, chapter);
    marked[chapter] = await links.and(page.locator("[aria-current]")).allTextContents();
  }
  expect(marked).toEqual({
    top: [],
    pack: ["Analysis"],
    match: ["Eligibility"],
    proof: ["Evidence"],
    stress: ["Impact"],
    bid: [],
  });
});

test("with motion allowed the documents turn, so the stillness above is not a frozen page", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page);
  expect(await moves(page)).toBe(true);
});

async function boxOf(part: Locator) {
  const box = await part.boundingBox();
  if (!box) throw new Error("not on the page");
  return box;
}

/** Whether the page goes on moving once a chapter has settled. */
async function moves(page: Page): Promise<boolean> {
  await page.waitForTimeout(1_000);
  const before = await page.screenshot();
  await page.waitForTimeout(1_000);
  return !before.equals(await page.screenshot());
}

/**
 * axe's violations, and what it could not decide. The document world lies behind all of
 * the page's text, so axe leaves every contrast undecided; faint() measures those, and
 * neverMeasured() says if one was missed. The documents' own text is decoration to a
 * screen reader, and tokens.test.ts computes its colours.
 */
async function axeFindings(page: Page): Promise<string[]> {
  // Without preload: axe would fetch Google's stylesheet by script, which the page's
  // policy refuses, and the trap would take that for the page's own doing.
  const { violations, incomplete } = await new AxeBuilder({ page })
    .options({ runOnly: WCAG, preload: false })
    .analyze();
  return [...violations, ...incomplete.filter((rule) => rule.id !== "color-contrast")].flatMap(
    (rule) => rule.nodes.map((node) => `${rule.id} on ${node.target.join(" ")}`),
  );
}

/** Every text in view with its colour and boxes. Marks each as measured. */
function textOnScreen(page: Page): Promise<Drawn[]> {
  return page.evaluate(() => {
    const measured = ((window as unknown as { __measured?: Set<Node> }).__measured ??= new Set());
    const below = (document.querySelector("header") as HTMLElement).getBoundingClientRect().bottom;
    const found: Drawn[] = [];
    for (const root of document.querySelectorAll("header, main, footer, #labels")) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const el = node.parentElement as HTMLElement;
        const style = getComputedStyle(el);
        if (!node.textContent?.trim() || style.visibility === "hidden" || el.closest(".reader")) continue;
        // A label still fading in with its document has no colour of its own yet.
        const label = el.closest<HTMLElement>(".lb");
        if (label && getComputedStyle(label).opacity !== "1") continue;

        const range = document.createRange();
        range.selectNodeContents(node);
        const boxes = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
        const top = root.tagName === "HEADER" ? 0 : below;
        const inView = (r: DOMRect) =>
          r.top >= top && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
        if (boxes.length === 0 || !boxes.every(inView)) continue;
        measured.add(node);
        const large = parseFloat(style.fontSize) >= 24;
        found.push({
          name: `"${node.textContent.trim().slice(0, 40)}"`,
          colour: style.color,
          min: large ? 3 : 4.5,
          boxes: boxes.map((r) => [r.left, r.top, r.width, r.height]),
        });
      }
    }
    return found;
  });
}

/** The text of the header, the chapters and the footer that no state above measured. */
function neverMeasured(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const { __measured: measured } = window as unknown as { __measured: Set<Node> };
    const missed: string[] = [];
    for (const root of document.querySelectorAll("header, main, footer")) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const el = node.parentElement as HTMLElement;
        if (!node.textContent?.trim() || el.closest(".reader")) continue;
        if (el.getClientRects().length > 0 && !measured.has(node)) {
          missed.push(`never measured: "${node.textContent.trim().slice(0, 40)}"`);
        }
      }
    }
    return missed;
  });
}

/** The focused control and the four sides of its ring, or null when focus has left the page. */
function ringOnScreen(page: Page): Promise<(Drawn & { outline: string; where: string }) | null> {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || el === document.body) return null;
    const style = getComputedStyle(el);
    const width = parseFloat(style.outlineWidth);
    const out = width + parseFloat(style.outlineOffset);
    const r = el.getBoundingClientRect();
    const [left, top, right, bottom] = [r.left - out, r.top - out, r.right + out, r.bottom + out];
    const sides = [
      [left, top, right - left, width],
      [left, bottom - width, right - left, width],
      [left, top, width, bottom - top],
      [right - width, top, width, bottom - top],
    ];
    return {
      name: el.ariaLabel ?? (el.textContent ?? "").trim(),
      colour: style.outlineColor,
      outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`,
      min: 3,
      where: `(${[left, top, right, bottom].map(Math.round).join(", ")} in ${innerWidth} x ${innerHeight})`,
      // What the window shows of each side; a side wholly outside it is left out.
      boxes: sides
        .map(([x, y, w, h]) => [
          Math.max(0, x),
          Math.max(0, y),
          Math.min(innerWidth, x + w) - Math.max(0, x),
          Math.min(innerHeight, y + h) - Math.max(0, y),
        ])
        .filter(([, , w, h]) => w > 0 && h > 0),
    };
  });
}
