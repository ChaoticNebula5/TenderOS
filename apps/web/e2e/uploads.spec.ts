import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Locator, Page, Request } from "@playwright/test";

import { apiGet } from "./support/bid.js";
import { expect, test } from "./support/harnessTest.js";
import { smallPdf } from "./support/madeUpUploads.js";
import { registerPerson } from "./support/people.js";

// Adding a bid's documents from Home's card, against the running stack: a real
// file dropped or chosen goes to the real api, and the card, the line under
// the header and the bid's documents are read back. Only the speed of a send,
// and an answer the api would not give a good file, are arranged here, by
// holding or answering the send in the browser. How each state looks and its
// Tab path are harness.spec.ts's (support/screens.ts).

const SYNTHETIC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../data/synthetic/tender_a",
);
const RFP = "rfp.pdf";
const SEND = /\/api\/tenders\/[^/]+\/documents$/;

const needsYou = (page: Page) => page.getByRole("region", { name: "Needs you" });
const card = (page: Page) => needsYou(page).getByRole("listitem").first();
const line = (page: Page) => page.getByRole("region", { name: "Files you are adding" });
const isSend = (request: Request) => request.method() === "POST" && SEND.test(request.url());

// A new organisation with one bid, on Home, its card waiting for documents.
async function aBidOnHome(page: Page): Promise<{ name: string; tenderId: string }> {
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto("/");
  await page.getByRole("link", { name: "New bid" }).click();
  const name = `Port operations ${Date.now()}`;
  await page.getByLabel("Bid name").fill(name);
  await page.getByRole("button", { name: "Create bid" }).click();
  // New bid opens the bid's own page: back to Home.
  await expect(page).toHaveURL(/\/tenders\/[0-9a-f-]{36}$/);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL("/");
  await expect(card(page).getByRole("heading")).toHaveText("Add the tender documents");
  const href = await page
    .getByRole("region", { name: "Your bids" })
    .getByRole("link", { name })
    .getAttribute("href");
  return { name, tenderId: href!.split("/tenders/")[1] };
}

// Drops a file on a part of the page as a browser would: dragenter over the
// window, dragover, then the drop. Answers whether the page kept the browser
// from opening it.
async function dropOn(target: Locator, file: { name: string; type: string; bytes: number[] }) {
  return target.evaluate((element, { name, type, bytes }) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], name, { type }));
    const fire = (kind: string) => {
      const event = new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: data });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    fire("dragenter");
    fire("dragover");
    return fire("drop");
  }, file);
}

const rfpFile = () => ({
  name: RFP,
  type: "application/pdf",
  bytes: [...readFileSync(path.join(SYNTHETIC_DIR, RFP))],
});

// Holds each send for this long before the api has it, so a step can see the
// file on its way.
async function slowSends(page: Page, ms: number): Promise<void> {
  await page.route(SEND, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await new Promise((wait) => setTimeout(wait, ms));
    await route.continue();
  });
}

test("a PDF dropped on Home's card is added, and the card moves on once it is read", async ({
  page,
}) => {
  const { tenderId } = await aBidOnHome(page);
  await slowSends(page, 3_000);

  expect(await dropOn(card(page).locator(".drop-zone"), rfpFile())).toBe(true);

  // On its way: the card's file line. The line under the header leaves the
  // bid to its card, so the page does not grow as the file starts.
  await expect(card(page).getByRole("heading")).toHaveText("Adding 1 document");
  await expect(card(page).getByRole("listitem")).toContainText(RFP);
  await expect(card(page).getByRole("progressbar")).toBeVisible();
  await expect(line(page)).toHaveCount(0);

  // In: said on the card, with what happens next, until a read finds it prepared.
  await expect(
    card(page)
      .getByRole("heading", { name: "1 document added" })
      .or(needsYou(page).getByRole("heading", { name: "Start the run" })),
  ).toBeVisible({ timeout: 30_000 });
  const documents = await apiGet<{ filename: string }[]>(page, `/tenders/${tenderId}/documents`);
  expect(documents.map((one) => one.filename)).toEqual([RFP]);
  await expect(line(page)).toHaveCount(0);
  await expect(needsYou(page).getByRole("heading", { name: "Start the run" })).toBeVisible({
    timeout: 120_000,
  });
});

test("the same file chosen again is already on the bid, not an error", async ({ page }) => {
  const { tenderId } = await aBidOnHome(page);
  // Two sends of one file: the second finds it there (a 200, not a 202).
  await card(page)
    .locator('input[type="file"]')
    .setInputFiles([path.join(SYNTHETIC_DIR, RFP), path.join(SYNTHETIC_DIR, RFP)]);
  const lines = card(page).getByRole("listitem");
  await expect(lines.nth(1)).toContainText("Already on this bid", { timeout: 30_000 });
  await expect(lines.nth(0)).toContainText("Added");
  expect(await apiGet<unknown[]>(page, `/tenders/${tenderId}/documents`)).toHaveLength(1);
});

test("a .txt and an empty file are refused in the browser, and never sent", async ({ page }) => {
  await aBidOnHome(page);
  const sends: string[] = [];
  page.on("request", (request) => {
    if (isSend(request)) sends.push(request.url());
  });

  await card(page)
    .locator('input[type="file"]')
    .setInputFiles([
      { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a tender") },
      { name: "annexure.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(0) },
    ]);

  await expect(card(page).getByRole("heading")).toHaveText("No documents added");
  const [txt, empty] = await card(page).getByRole("listitem").all();
  await expect(txt).toContainText("Not added notes.txt");
  await expect(txt).toContainText("TenderOS takes PDF, Word (.docx) and Excel (.xlsx) files.");
  await expect(empty).toContainText("This file is empty. It was not sent.");
  await expect(card(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
  // The box is offered again for the right files.
  await expect(card(page).getByRole("button", { name: "browse" })).toBeVisible();
  expect(sends).toEqual([]);
});

test("a file dropped outside a drop zone is not opened, and goes nowhere", async ({ page }) => {
  await aBidOnHome(page);
  const sends: string[] = [];
  page.on("request", (request) => {
    if (isSend(request)) sends.push(request.url());
  });

  expect(await dropOn(page.getByRole("heading", { level: 1 }), rfpFile())).toBe(true);
  expect(await dropOn(page.locator("header"), rfpFile())).toBe(true);

  await expect(page).toHaveURL("/");
  await expect(card(page).getByRole("heading")).toHaveText("Add the tender documents");
  // The drop ended the drag: the zone is back to waiting.
  await expect(card(page)).toContainText("Drop the tender documents here");
  expect(sends).toEqual([]);
});

test("leaving Home mid-send, the file keeps going, and the line follows it", async ({ page }) => {
  const { name, tenderId } = await aBidOnHome(page);
  await slowSends(page, 4_000);
  await card(page).locator('input[type="file"]').setInputFiles(path.join(SYNTHETIC_DIR, RFP));
  await expect(card(page).getByRole("heading")).toHaveText("Adding 1 document");
  await expect(line(page)).toHaveCount(0);

  // Off Home, with no card to show it, the line does.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Bids" }).click();
  await expect(page).toHaveURL("/bids");
  await expect(line(page)).toContainText(`Sending 1 of 1 to ${name}`);

  // In, with no card to show it: the line has nothing more to say.
  await expect(line(page)).toHaveCount(0, { timeout: 30_000 });
  const documents = await apiGet<{ filename: string }[]>(page, `/tenders/${tenderId}/documents`);
  expect(documents.map((one) => one.filename)).toEqual([RFP]);
});

test("closing the tab while a file is on its way asks first", async ({ page }) => {
  await aBidOnHome(page);
  // The send is never answered while this test runs.
  await page.route(SEND, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
  });
  // A real press, which the browser needs before it will ask.
  const chooser = page.waitForEvent("filechooser");
  await card(page).getByRole("button", { name: "browse" }).click();
  await (await chooser).setFiles(path.join(SYNTHETIC_DIR, RFP));
  await expect(card(page).getByRole("heading")).toHaveText("Adding 1 document");

  const asked = page.waitForEvent("dialog");
  await page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  // Stay: the page is still there, the file still on its way.
  await dialog.dismiss();
  expect(page.isClosed()).toBe(false);
  await expect(card(page).getByRole("heading")).toHaveText("Adding 1 document");
});

test("a file not added is the card's on Home, then the line's on every other page until dismissed", async ({
  page,
}) => {
  const { name } = await aBidOnHome(page);
  await page.route(SEND, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({
      status: 415,
      json: { error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "Unsupported file type" } },
    });
  });
  const why =
    "This file's contents are not a PDF, Word or Excel file, or the file is damaged. It was not added.";
  await card(page).locator('input[type="file"]').setInputFiles(smallPdf("BOQ schedule.pdf"));
  await expect(card(page).getByRole("heading")).toHaveText("No documents added");
  // On Home the card alone shows it: once, and with no Try again, as the same
  // bytes would be refused again.
  await expect(card(page)).toContainText("Not added BOQ schedule.pdf");
  await expect(card(page)).toContainText(why);
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await expect(line(page)).toHaveCount(0);

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Bids" }).click();
  await expect(page).toHaveURL("/bids");
  const failed = line(page);
  await expect(failed).toContainText(`Not added BOQ schedule.pdf · ${name}`);
  await expect(failed).toContainText(why);
  await expect(failed.getByRole("button")).toHaveText(["Dismiss"]);
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Talent" })
    .click();
  await expect(failed).toContainText("Not added BOQ schedule.pdf");

  await failed.getByRole("button", { name: "Dismiss" }).click();
  await expect(line(page)).toHaveCount(0);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }).click();
  await expect(card(page).getByRole("heading")).toHaveText("Add the tender documents");
});

test.describe("on a phone, with no hover", () => {
  test.use({ viewport: { width: 380, height: 844 }, hasTouch: true, isMobile: true });

  test("the box is one button to choose the documents, with no drop or browse words", async ({
    page,
  }) => {
    await aBidOnHome(page);
    const zone = card(page).locator(".drop-zone");
    const choose = zone.getByRole("button", { name: "Choose the tender documents" });
    await expect(choose).toBeVisible();
    // The app's secondary button, at its 44px, in the middle of the box.
    expect((await choose.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const [button, box] = [(await choose.boundingBox())!, (await zone.boundingBox())!];
    expect(Math.abs(button.x + button.width / 2 - (box.x + box.width / 2))).toBeLessThan(1);
    // Read exactly: toContainText takes a non-breaking space for a space, and
    // these keep "Word (.docx)", "Excel (.xlsx)" and the size whole when the
    // line wraps. The touch line: the pointer's copy is hidden here.
    const types = zone.locator(".drop-zone__second.drop-zone__by-touch");
    await expect(types).toBeVisible();
    expect(await types.textContent()).toBe(
      "PDF, Word\u00a0(.docx) or Excel\u00a0(.xlsx), up to 50\u00a0MB each.",
    );
    await expect(zone.getByText("Drop the tender documents here")).toBeHidden();
    await expect(zone.getByRole("button", { name: "browse" })).toBeHidden();

    const chooser = page.waitForEvent("filechooser");
    await zone.getByRole("button", { name: "Choose the tender documents" }).tap();
    expect((await chooser).isMultiple()).toBe(true);
  });
});
