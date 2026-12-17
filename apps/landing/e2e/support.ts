import { expect, test as base } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

// What the browser tests share: a page that is only used once Google's fonts are on it,
// a Content Security Policy trap on every page, the six chapters and where each one
// rests, and contrast measured against the pixels really drawn behind a colour.

export { expect };

export const FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];
export const NO_FONTS =
  `Google's font hosts (${FONT_HOSTS.join(", ")}) are slow or unreachable, so this run ` +
  "says nothing about the page: it would be drawn in a fallback font.";

/** `test`, failing at its end if any page it opened broke the Content Security Policy. */
export const test = base.extend<{ cspTrap: void }>({
  cspTrap: [
    async ({ context }, use) => {
      const broken: string[] = [];
      await context.exposeBinding("__cspReport", (_source, text: string) => broken.push(text));
      await context.addInitScript(() => {
        document.addEventListener("securitypolicyviolation", (e) =>
          (window as unknown as { __cspReport(text: string): void }).__cspReport(
            `${e.violatedDirective} ${e.blockedURI}`,
          ),
        );
      });
      await use();
      // A moment for the last report to arrive. Not settle(): a page still waiting for
      // a stylesheet draws no frames.
      for (const page of context.pages()) await page.waitForTimeout(100);
      expect(broken, "Content Security Policy violations").toEqual([]);
    },
    { auto: true },
  ],
});

/** Waits until the frame loop has drawn the page as it now stands. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        let frames = 0;
        const next = () => (++frames > 8 ? done() : requestAnimationFrame(next));
        requestAnimationFrame(next);
      }),
  );
}

// Every face index.html asks Google for that the page uses, with a rupee sign, which
// Google keeps in a file of its own.
const FACES = [
  ...[200, 300].map((weight) => `${weight} 16px Newsreader`),
  "italic 200 16px Newsreader",
  ...[400, 500, 600, 700].map((weight) => `${weight} 16px Archivo`),
];

/** Throws NO_FONTS unless every face has loaded within `limit` ms. */
export async function needFonts(page: Page, limit = 15_000): Promise<void> {
  const missing = await page.evaluate(
    async ([faces, limit]) => {
      const end = performance.now() + limit;
      const none = (ms: number) =>
        new Promise<FontFace[]>((done) => setTimeout(() => done([]), Math.max(0, ms)));
      const loads = async (face: string) => {
        while (performance.now() < end) {
          // An empty list while the stylesheet is missing, an error when a font file is,
          // and no answer at all when Google's host hangs.
          const load = document.fonts.load(face, "A₹").catch((): FontFace[] => []);
          if ((await Promise.race([load, none(end - performance.now())])).length > 0) return true;
          await none(100);
        }
        return false;
      };
      const loaded = await Promise.all(faces.map(loads));
      return faces.filter((_, i) => !loaded[i]);
    },
    [FACES, limit] as const,
  );
  if (missing.length > 0) {
    throw new Error(`${NO_FONTS} Not loaded within ${limit / 1000} s: ${missing.join(", ")}.`);
  }
}

/** Opens the page, with its policy, and waits for its fonts and its world. */
export async function open(page: Page, limit?: number): Promise<void> {
  const answer = await page.goto("/", { waitUntil: "commit" });
  expect(answer?.headers()["content-security-policy"], "the page's policy").toContain(
    "default-src 'self'",
  );
  await needFonts(page, limit);
  await ready(page);
}

/** Loads the page again and waits as open() does. */
export async function reopen(page: Page): Promise<void> {
  await page.reload({ waitUntil: "commit" });
  await needFonts(page);
  await ready(page);
}

async function ready(page: Page) {
  // Not waitFor(): a document's wrapper has no size, which Playwright calls hidden.
  await page.waitForFunction(() => document.querySelector(".cw[style*='visible']") !== null);
  await settle(page);
}

export const THEMES = ["light", "dark"] as const;
export const SIZES = {
  1440: { width: 1440, height: 900 },
  380: { width: 380, height: 844 },
} as const;
export const CHAPTERS = ["top", "pack", "match", "proof", "stress", "bid"] as const;
export type Chapter = (typeof CHAPTERS)[number];

/**
 * Scrolls to where a chapter's documents rest, or, at its end, to the last line of its
 * text. On a phone a chapter's text runs past one screen.
 */
export async function goTo(page: Page, chapter: Chapter, end = false): Promise<void> {
  await page.evaluate(
    ([id, end]) => {
      const section = document.getElementById(id as string) as HTMLElement;
      const box = section.getBoundingClientRect();
      const top = box.top + scrollY;
      const stick = section.querySelector(".stick");
      const column = (section.querySelector(".col") as HTMLElement).getBoundingClientRect();
      let y = top + box.height / 2 - innerHeight / 2;
      if (end) y = column.bottom + scrollY - innerHeight;
      else if (stick && getComputedStyle(stick).position === "sticky") y = top + 40;
      else if (innerWidth <= 760) y = top;
      scrollTo({ top: Math.max(0, y), behavior: "instant" });
    },
    [chapter, end],
  );
  await settle(page);
}

/**
 * A colour, what it belongs to, and the boxes on screen it is drawn in. `share` is how
 * much of the boxes may fall short of `min`: 5 percent unless it says otherwise.
 */
export type Drawn = { name: string; colour: string; min: number; boxes: number[][]; share?: number };

/**
 * Each colour under its minimum contrast with the pixels behind it. `hide` is a style
 * that makes the colours themselves invisible while the picture is taken. The lowest 5
 * percent of the pixels are let off, so a 1 px line through a text does not decide.
 */
export async function faint(page: Page, drawn: Drawn[], hide: string): Promise<string[]> {
  // A constructed sheet, which the page's policy allows; a <style> tag it would refuse.
  await page.evaluate((css) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [sheet];
  }, hide);
  await settle(page);
  const picture = (await page.screenshot()).toString("base64");
  await page.evaluate(() => (document.adoptedStyleSheets = []));
  await settle(page);

  return page.evaluate(
    async ([picture, drawn]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${picture as string}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const paint = canvas.getContext("2d", { willReadFrequently: true });
      if (!paint) throw new Error("no canvas");
      paint.drawImage(image, 0, 0);

      const luminance = (rgb: ArrayLike<number>, at = 0) => {
        const [r, g, b] = [0, 1, 2].map((i) => {
          const s = rgb[at + i] / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return (drawn as Drawn[]).flatMap(({ name, colour, min, boxes, share = 0.05 }) => {
        const own = luminance((colour.match(/[\d.]+/g) ?? []).map(Number));
        const ratios: number[] = [];
        for (const [x, y, width, height] of boxes) {
          const { data } = paint.getImageData(
            Math.round(x),
            Math.round(y),
            Math.max(1, Math.round(width)),
            Math.max(1, Math.round(height)),
          );
          for (let at = 0; at < data.length; at += 4) {
            const behind = luminance(data, at);
            ratios.push((Math.max(own, behind) + 0.05) / (Math.min(own, behind) + 0.05));
          }
        }
        ratios.sort((a, b) => a - b);
        const low = ratios[Math.floor(ratios.length * share)];
        return low < min ? [`${name}: ${low.toFixed(2)}, needs ${min}`] : [];
      });
    },
    [picture, drawn] as const,
  );
}

/** The ground colour of the page. */
export const ground = (page: Page): Promise<string> =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);

/** The header's light and dark toggle. */
export const toggle = (page: Page): Locator => page.locator("#th");
