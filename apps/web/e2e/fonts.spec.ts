import type { Page } from "@playwright/test";

import { expect, test } from "./support/harnessTest.js";
import { signUpOn } from "./support/people.js";

// The self-hosted fonts, in a real browser against the production nginx
// build and its Content Security Policy (font-src 'self'). Two checks:
//   1. the sign-in page, a first visit, fetches archivo-latin.woff2 (the one
//      index.html preloads) and newsreader-latin.woff2 for its title; where
//      there is room for the letter, newsreader-latin-ext.woff2 too, which has
//      the ₹ of its price; and no Noto file, nor the signature's
//      (sign-in.spec.ts shows when that one comes);
//   2. a page showing a Devanagari name and a Tamil name fetches the two
//      Noto files and draws each name with its own Noto face, while the
//      Latin digits beside the Tamil name still come from Archivo.
// Neither load may raise a CSP violation, which harnessTest's `test` checks at
// the end of each one. src/styles/fonts.test.ts checks the @font-face rules
// against public/fonts/ without a browser; this spec is the one that shows
// the browser fetching only what a page needs.

const DEVANAGARI_NAME = "अनन्या शर्मा";
const TAMIL_BID_NAME = "சென்னை குடிநீர் திட்டம்";

// Every /fonts/ response the page gets, as "file status".
function recordFontResponses(page: Page): string[] {
  const seen: string[] = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.pathname.startsWith("/fonts/")) {
      seen.push(`${url.pathname.slice("/fonts/".length)} ${response.status()}`);
    }
  });
  return seen;
}

// The families document.fonts reports as loaded, without quotes.
async function loadedFamilies(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts]
      .filter((face) => face.status === "loaded")
      .map((face) => face.family.replace(/"/g, ""));
  });
}

type Drawn = { family: string; glyphs: number };

// The fonts Chromium used to draw the text inside the element the selector
// finds, each with the number of glyphs it drew, read through the DevTools
// protocol. A face's family is its file's own name: Archivo's default
// instance names itself "Archivo SemiBold".
async function fontsDrawing(page: Page, selector: string): Promise<Drawn[]> {
  const client = await page.context().newCDPSession(page);
  await client.send("DOM.enable");
  await client.send("CSS.enable");
  const { root } = await client.send("DOM.getDocument");
  const { nodeId } = await client.send("DOM.querySelector", { nodeId: root.nodeId, selector });
  expect(nodeId, `an element for ${selector}`).toBeGreaterThan(0);
  const { fonts } = await client.send("CSS.getPlatformFontsForNode", { nodeId });
  await client.detach();
  return fonts.map((font) => ({ family: font.familyName, glyphs: font.glyphCount }));
}

function listDrawn(drawn: Drawn[]): string {
  return drawn.map((font) => `${font.family}: ${font.glyphs}`).join(", ");
}

for (const [width, files] of [
  [1440, ["archivo-latin.woff2", "newsreader-latin-ext.woff2", "newsreader-latin.woff2"]],
  [380, ["archivo-latin.woff2", "newsreader-latin.woff2"]],
] as const) {
  test(`a first visit at ${width} px fetches ${files.length} font files`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const fontResponses = recordFontResponses(page);
    await page.goto("/sign-in");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState("networkidle");

    expect(
      fontResponses.sort(),
      "This guards the first visit's font weight. If the sign-in page now sets text in another " +
        "face, update this list on purpose, and DESIGN.md's Font loading with it.",
    ).toEqual(files.map((file) => `${file} 200`));
    expect([...new Set(await loadedFamilies(page))].sort()).toEqual(["Archivo", "Newsreader"]);
  });
}

test("a Devanagari and a Tamil name fetch and draw with their Noto faces", async ({ page }) => {
  const fontResponses = recordFontResponses(page);
  const suffix = `${Date.now()}`;

  // Register: a fresh organization whose admin has a Devanagari name.
  await signUpOn(page, {
    email: `e2e-fonts-${suffix}@example.com`,
    name: DEVANAGARI_NAME,
    organization: `E2E Fonts Org ${suffix}`,
  });

  // A bid named in Tamil, with Latin digits after it.
  const bidName = `${TAMIL_BID_NAME} ${suffix}`;
  await page.goto("/tenders/new");
  await page.getByLabel("Bid name").fill(bidName);
  await page.getByRole("button", { name: "Create bid" }).click();
  // New bid opens the bid's own page: back to Home for its row.
  await expect(page).toHaveURL(/\/tenders\/[0-9a-f-]{36}$/);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL("/");

  // Home shows both: the name in the account menu, the bid as a row's link.
  // The probe goes on the bid's name inside that link: Chromium reports the
  // fonts that drew a node's own text, and the link's text is all in children.
  await page.getByRole("button", { name: `अ, account: ${DEVANAGARI_NAME}` }).click();
  await expect(page.locator(".account__name")).toHaveText(DEVANAGARI_NAME);
  const bidLink = page.getByRole("link", { name: bidName });
  await expect(bidLink).toBeVisible();
  await bidLink
    .getByText(bidName, { exact: true })
    .evaluate((name) => name.setAttribute("data-font-probe", "tamil"));
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState("networkidle");

  expect(fontResponses).toEqual(
    expect.arrayContaining(["noto-sans-devanagari.woff2 200", "noto-sans-tamil.woff2 200"]),
  );
  expect(await loadedFamilies(page)).toEqual(
    expect.arrayContaining(["Archivo", "Noto Sans Devanagari", "Noto Sans Tamil"]),
  );

  // The whole name, and the one letter in the account button.
  for (const selector of [".account__name", ".account__button"]) {
    const nameFonts = await fontsDrawing(page, selector);
    expect(
      nameFonts.map((font) => font.family),
      `${selector}: ${listDrawn(nameFonts)}`,
    ).toContain("Noto Sans Devanagari");
  }
  const bidFonts = await fontsDrawing(page, '[data-font-probe="tamil"]');
  expect(
    bidFonts.map((font) => font.family),
    listDrawn(bidFonts),
  ).toContain("Noto Sans Tamil");
  // The suffix's digits come from Archivo, never a Noto face or the system:
  // Archivo draws at least as many glyphs as the suffix has digits. (It
  // also draws the spaces, which no Noto range covers, so a check that
  // Archivo drew anything at all would pass on the spaces alone.)
  const archivoGlyphs = bidFonts
    .filter((font) => font.family.startsWith("Archivo"))
    .reduce((sum, font) => sum + font.glyphs, 0);
  expect(archivoGlyphs, listDrawn(bidFonts)).toBeGreaterThanOrEqual(suffix.length);
});
