import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

// The self-hosted fonts, in a real browser against the production nginx
// build and its Content Security Policy (font-src 'self'). Two checks:
//   1. Login, a first visit, fetches one font file, archivo-latin.woff2 (the
//      one index.html preloads), and no Noto file;
//   2. a page showing a Devanagari name and a Tamil name fetches the two
//      Noto files and draws each name with its own Noto face, while the
//      Latin digits beside the Tamil name still come from Archivo.
// Neither load may raise a CSP violation. src/styles/fonts.test.ts checks
// the @font-face rules against public/fonts/ without a browser; this spec
// is the one that shows the browser fetching only what a page needs.

// Already an audited value in .secrets.baseline (golden-path.spec.ts's).
const TEST_USER_PHRASE = "correct horse battery staple 1";
const DEVANAGARI_NAME = "अनन्या शर्मा";
const TAMIL_BID_NAME = "சென்னை குடிநீர் திட்டம்";

type Watch = { violations: string[] };

// Runs in every page before the page's own scripts.
function watchThePage() {
  const watch: Watch = { violations: [] };
  (window as unknown as { __fontWatch: Watch }).__fontWatch = watch;
  document.addEventListener("securitypolicyviolation", (event) => {
    watch.violations.push(`${event.violatedDirective} ${event.blockedURI}`);
  });
}

async function violations(page: Page) {
  return page.evaluate(() => (window as unknown as { __fontWatch: Watch }).__fontWatch.violations);
}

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

test.beforeEach(async ({ page }) => {
  await page.addInitScript(watchThePage);
});

test("Login fetches only archivo-latin.woff2, and no Noto file", async ({ page }) => {
  const fontResponses = recordFontResponses(page);
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "TenderOS" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState("networkidle");

  expect(
    fontResponses,
    "This guards the first visit's font weight: Login should fetch archivo-latin.woff2 " +
      "and nothing else. If a rebuilt Login now sets text in another face, update this " +
      "list on purpose, and DESIGN.md's Font loading with it.",
  ).toEqual(["archivo-latin.woff2 200"]);
  expect(await loadedFamilies(page)).toEqual(["Archivo"]);
  expect(await violations(page)).toEqual([]);
});

test("a Devanagari and a Tamil name fetch and draw with their Noto faces", async ({ page }) => {
  const fontResponses = recordFontResponses(page);
  const suffix = `${Date.now()}`;

  // Register: a fresh organization whose admin has a Devanagari name.
  await page.goto("/login");
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.getByLabel("Email").fill(`e2e-fonts-${suffix}@example.com`);
  await page.getByLabel("Password").fill(TEST_USER_PHRASE);
  await page.getByLabel("Organization name").fill(`E2E Fonts Org ${suffix}`);
  await page.getByLabel("Your display name").fill(DEVANAGARI_NAME);
  await page.locator("form").getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveURL("/");

  // A bid named in Tamil, with Latin digits after it.
  const bidName = `${TAMIL_BID_NAME} ${suffix}`;
  await page.goto("/tenders/new");
  await page.getByLabel("Name", { exact: true }).fill(bidName);
  await page.getByRole("button", { name: "Create bid" }).click();
  await expect(page).toHaveURL("/");

  // The dashboard shows both: the name in the top bar, the bid as a link.
  await expect(page.locator(".topbar__name")).toHaveText(DEVANAGARI_NAME);
  const bidLink = page.getByRole("link", { name: bidName });
  await expect(bidLink).toBeVisible();
  await bidLink.evaluate((link) => link.setAttribute("data-font-probe", "tamil"));
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState("networkidle");

  expect(fontResponses).toEqual(
    expect.arrayContaining(["noto-sans-devanagari.woff2 200", "noto-sans-tamil.woff2 200"]),
  );
  expect(await loadedFamilies(page)).toEqual(
    expect.arrayContaining(["Archivo", "Noto Sans Devanagari", "Noto Sans Tamil"]),
  );

  const nameFonts = await fontsDrawing(page, ".topbar__name");
  expect(
    nameFonts.map((font) => font.family),
    listDrawn(nameFonts),
  ).toContain("Noto Sans Devanagari");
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

  expect(await violations(page)).toEqual([]);
});
