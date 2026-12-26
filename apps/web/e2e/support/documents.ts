import path from "node:path";

import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

// A bid's documents page (routes/Documents.tsx), as the specs that need a bid
// with files use it: the two lists, a file's row by its name, and adding files.

export const sentByTheClient = (page: Page): Locator =>
  page.getByRole("region", { name: "What the client sent" });
export const ours = (page: Page): Locator => page.getByRole("region", { name: "What is ours" });

// The rows of the files that are on the bid. One on its way has a line, and no
// row, so it never passes for one that has arrived.
export const fileRows = (within: Page | Locator): Locator => within.locator('li[data-file-row=""]');
export function fileRow(page: Page, name: string, within: Page | Locator = page): Locator {
  const button = (word: string) =>
    page.getByRole("button", { name: `${word} ${name}`, exact: true });
  // "Close" while something of the row is open.
  return fileRows(within).filter({ has: button("Change").or(button("Close")) });
}

async function reloaded(page: Page): Promise<void> {
  await page.reload();
  await page.waitForLoadState("networkidle");
}

// Adds files on a bid's documents page, one at a time, and waits until each has
// a row of its own in the right list and, after a reload, is read. Before the
// bid's first run a file that is read says "Read". The page must have no files
// before.
export async function addDocuments(
  page: Page,
  paths: readonly string[],
  reload: () => Promise<void> = () => reloaded(page),
): Promise<void> {
  const names = paths.map((one) => path.basename(one));
  // New bid and the Bid page have file inputs of their own: wait for this page.
  const client = sentByTheClient(page);
  await expect(client).toBeVisible();
  for (const [i, one] of paths.entries()) {
    await client.locator('input[type="file"]').setInputFiles(one);
    // A workbook given to the client's place lands under "What is ours".
    const list = /\.xlsx$/i.test(one) ? ours(page) : client;
    await expect(fileRow(page, names[i], list)).toHaveCount(1, { timeout: 30_000 });
    await expect(fileRows(page)).toHaveCount(i + 1);
  }
  await expect
    .poll(
      async () => {
        await reload();
        await expect(client).toBeVisible();
        const read = await Promise.all(
          names.map((name) => fileRow(page, name).getByText("Read", { exact: true }).count()),
        );
        // The title counts for itself: "TenderOS is reading two files" until none
        // is left, then "all five files are read."
        const title = await page.getByRole("heading", { level: 1 }).innerText();
        return { rows: await fileRows(page).count(), read, all: /\b(is|are) read\.$/.test(title) };
      },
      { timeout: 300_000, intervals: [2_000], message: "every document read" },
    )
    .toEqual({ rows: names.length, read: names.map(() => 1), all: true });
}
