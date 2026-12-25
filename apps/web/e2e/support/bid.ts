import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import {
  isLiveProviderRun,
  newestRun,
  runSnapshot,
  runWaitLimits,
  waitForRunGate,
} from "./runWait.js";
import type { GateRow, RunRow, TaskRow } from "./runWait.js";

// One bid on the fake stack for the specs about a review's decision: made and
// started through the screens, waited on and read back through the API as
// whoever is signed in on the page.

const SYNTHETIC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../data/synthetic/tender_a",
);
const DOCUMENTS = [
  "rfp.pdf",
  "amendment_1.pdf",
  "technical_annexure.docx",
  "pricing_schedule_1.xlsx",
  "pricing_schedule_2.xlsx",
];
// The address a decision is sent to.
export const DECISION = /\/api\/gates\/[^/]+\/decision$/;

export type Gate = GateRow & {
  decided_by_name: string | null;
  decision_payload: { notes?: string | null } | null;
};

export async function apiGet<T>(page: Page, at: string): Promise<T> {
  const token = await page.evaluate(() => sessionStorage.getItem("tenderos_access_token"));
  const response = await page.request.get(`/api${at}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok(), `a read answered ${response.status()}`).toBe(true);
  return (await response.json()) as T;
}

export async function gatesOf(page: Page, tenderId: string): Promise<Gate[]> {
  const run = newestRun(await apiGet<RunRow[]>(page, `/tenders/${tenderId}/workflow-runs`))!;
  return apiGet<Gate[]>(page, `/workflow-runs/${run.id}/gates`);
}

export async function waitForReview(page: Page, tenderId: string, type: string): Promise<void> {
  const read = async () => {
    const run = newestRun(await apiGet<RunRow[]>(page, `/tenders/${tenderId}/workflow-runs`));
    if (run === null) return runSnapshot(null, [], [], type);
    const tasks = await apiGet<TaskRow[]>(page, `/workflow-runs/${run.id}/tasks`);
    return runSnapshot(run, tasks, await gatesOf(page, tenderId), type);
  };
  await waitForRunGate(read, type, runWaitLimits(isLiveProviderRun(process.env)), {
    now: () => Date.now(),
    sleep: (ms) => page.waitForTimeout(ms),
  });
}

export const panel = (page: Page, heading: string): Locator =>
  page.getByRole("heading", { name: heading }).locator("xpath=following-sibling::section[1]");
export const approve = (review: Locator) => review.getByRole("button", { name: "Approve" });

// A new bid with its five documents read, ready for its run. Ends on the
// documents page.
export async function readyBid(page: Page): Promise<{ name: string; tenderId: string }> {
  const name = `Kaveri Metro signalling ${Date.now()}`;
  await page.goto("/tenders/new");
  await page.getByLabel("Bid name").fill(name);
  await page.getByRole("button", { name: "Create bid" }).click();
  // New bid opens the bid's own page.
  await expect(page).toHaveURL(/\/tenders\/[0-9a-f-]{36}$/);
  // The id is read before the move below: after it the address has more
  // behind it.
  const tenderId = page.url().split("/tenders/")[1];
  await page.goto(`/tenders/${tenderId}/documents`);

  // New bid and the Bid page have file inputs of their own: wait for the
  // documents page before using its input.
  await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
  const rows = page.locator("table").first().locator("tbody tr");
  for (const [i, file] of DOCUMENTS.entries()) {
    await page.locator('input[type="file"]').first().setInputFiles(path.join(SYNTHETIC_DIR, file));
    await expect(rows).toHaveCount(i + 1, { timeout: 30_000 });
  }
  await expect
    .poll(
      async () => {
        await page.reload();
        await page.waitForLoadState("networkidle");
        return rows.locator("td:nth-child(3)").allTextContents();
      },
      { timeout: 300_000, intervals: [2_000], message: "every document parsed" },
    )
    .toEqual(DOCUMENTS.map(() => "parsed"));
  return { name, tenderId };
}

export async function startBid(page: Page): Promise<{ name: string; tenderId: string }> {
  const { name, tenderId } = await readyBid(page);
  const started = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/workflow-runs"),
  );
  // The run is started on the bid's own page.
  await page.goto(`/tenders/${tenderId}`);
  await page.getByRole("button", { name: "Start the run" }).click();
  expect((await started).ok()).toBe(true);
  return { name, tenderId };
}
