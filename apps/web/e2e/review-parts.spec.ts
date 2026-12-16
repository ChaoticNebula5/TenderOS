import type { Page } from "@playwright/test";

import { expect, test } from "./support/harnessTest.js";
import { serveKit } from "./support/kit.js";
import { SCREENS } from "./support/screens.js";

// How the parts of a review page work, on their gallery pages (kit/): the tab a
// document opens in, and where a slip can be pressed. Needs the running stack.

const pathOf = (id: string) => SCREENS.find((screen) => screen.id === id)!.path;

async function openKit(page: Page, id: string, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await serveKit(page);
  await page.goto(pathOf(id));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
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
