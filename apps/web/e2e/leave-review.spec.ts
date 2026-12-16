import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page, Route } from "@playwright/test";

import { expect, test } from "./support/harnessTest.js";
import { addPerson, registerPerson } from "./support/people.js";
import {
  isLiveProviderRun,
  newestRun,
  runSnapshot,
  runWaitLimits,
  waitForRunGate,
} from "./support/runWait.js";
import type { GateRow, RunRow, TaskRow } from "./support/runWait.js";

// How a review's decision ends for the person who made it, whatever happened
// on the way (src/gates/): they left the page, somebody else was first, their
// role may not decide, or no answer came back. One bid on the fake stack,
// through its first three reviews, with three people.

const SYNTHETIC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../data/synthetic/tender_a",
);
const DOCUMENTS = [
  "rfp.pdf",
  "amendment_1.pdf",
  "technical_annexure.docx",
  "pricing_schedule_1.xlsx",
  "pricing_schedule_2.xlsx",
];
const DECISION = /\/api\/gates\/[^/]+\/decision$/;
const STREAM = /\/events\/stream/;

type Gate = GateRow & {
  decided_by_name: string | null;
  decision_payload: { notes?: string | null } | null;
};

async function apiGet<T>(page: Page, at: string): Promise<T> {
  const token = await page.evaluate(() => sessionStorage.getItem("tenderos_access_token"));
  const response = await page.request.get(`/api${at}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok(), `a read answered ${response.status()}`).toBe(true);
  return (await response.json()) as T;
}

async function gatesOf(page: Page, tenderId: string): Promise<Gate[]> {
  const run = newestRun(await apiGet<RunRow[]>(page, `/tenders/${tenderId}/workflow-runs`))!;
  return apiGet<Gate[]>(page, `/workflow-runs/${run.id}/gates`);
}

async function waitForReview(page: Page, tenderId: string, type: string): Promise<void> {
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

const panel = (page: Page, heading: string): Locator =>
  page.getByRole("heading", { name: heading }).locator("xpath=following-sibling::section[1]");
const approve = (review: Locator) => review.getByRole("button", { name: "Approve" });
const line = (page: Page) => page.getByRole("region", { name: "How your decision ended" });
const goHome = async (page: Page) => {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL("/");
};

// Holds every decision this page sends until the test lets it go.
async function holdDecisions(page: Page) {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => (letGo = resolve));
  let sent = 0;
  await page.route(DECISION, async (route) => {
    sent += 1;
    await held;
    await route.continue();
  });
  return { letGo, sent: () => sent };
}

async function startBid(page: Page): Promise<{ name: string; tenderId: string }> {
  const name = `Kaveri Metro signalling ${Date.now()}`;
  await page.goto("/tenders/new");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Create bid" }).click();
  await page.getByRole("link", { name }).click();
  await expect(page).toHaveURL(/\/tenders\/[0-9a-f-]{36}$/);
  const tenderId = page.url().split("/tenders/")[1];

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

  const started = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/workflow-runs"),
  );
  await page.getByRole("button", { name: "Start processing" }).click();
  expect((await started).ok()).toBe(true);
  return { name, tenderId };
}

test("a person always learns how their decision on a review ended", async ({ page, trap }) => {
  test.setTimeout((isLiveProviderRun(process.env) ? 120 : 45) * 60_000);
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto("/");
  await page.getByRole("button", { name: "account: Asha Rao" }).waitFor();
  const meera = await addPerson(page, trap, { role: "bid_manager", name: "Meera Iyer" });
  const karan = await addPerson(page, trap, { role: "talent_reviewer", name: "Karan Bhatia" });
  const { name, tenderId } = await startBid(page);
  const bid = `/tenders/${tenderId}`;

  await waitForReview(page, tenderId, "requirement_review");

  await test.step("refused, after they left: the line says who can, and the note is kept", async () => {
    const theirs = panel(karan.page, "Requirement review gate");
    await karan.page.goto(`${bid}/requirements`);
    await theirs.getByLabel("Notes (optional)").fill("Page 4 reads well.");
    const decisions = await holdDecisions(karan.page);
    await approve(theirs).click();
    await goHome(karan.page);
    await expect(line(karan.page)).toHaveCount(0);

    decisions.letGo();
    const refusal = "Your role cannot decide this review. Asha Rao or Meera Iyer can.";
    const words = `Requirement review on ${name}: ${refusal}`;
    await expect(line(karan.page)).toContainText(words);
    await expect(karan.page.getByRole("status").filter({ hasText: words })).toHaveCount(1);

    await line(karan.page).getByRole("link", { name: "Open the review" }).click();
    await expect(theirs.getByRole("alert")).toHaveText(refusal);
    await expect(theirs.getByLabel("Notes (optional)")).toHaveValue("Page 4 reads well.");
    await expect(line(karan.page)).toHaveCount(0);
  });

  await test.step("no answer came back: it is shown as saved, and it is, once", async () => {
    // Without the stream, which would show the decision on its own.
    await page.route(STREAM, (route) => route.abort());
    await page.goto(`${bid}/requirements`);
    const review = panel(page, "Requirement review gate");
    await review.getByLabel("Notes (optional)").fill("As discussed.");
    const keys: string[] = [];
    const loseAnswer = async (route: Route) => {
      keys.push(route.request().headers()["idempotency-key"]);
      await route.fetch();
      await route.abort("connectionreset");
    };
    await page.route(DECISION, loseAnswer);
    await approve(review).click();
    // The page reads its reviews on its own too, and may show this one decided
    // before the last attempt. What the panel says counts after that.
    await expect.poll(() => keys.length, { timeout: 30_000 }).toBe(3);
    expect(new Set(keys).size).toBe(1);
    await expect(approve(review)).toBeHidden();
    await expect(review).toContainText("As discussed.");
    await expect(review.getByRole("alert")).toHaveCount(0);

    const decided = (await gatesOf(page, tenderId)).filter(
      (gate) => gate.gate_type === "requirement_review",
    );
    expect(decided.map((gate) => [gate.status, gate.decided_by_name])).toEqual([
      ["approved", "Asha Rao"],
    ]);
    await page.unroute(DECISION, loseAnswer);
    await page.unroute(STREAM);
  });

  await waitForReview(page, tenderId, "compliance_review");

  await test.step("left, came back, left again: one decision, and the line when it is saved", async () => {
    await page.goto(`${bid}/compliance`);
    const review = panel(page, "Compliance review gate");
    await approve(review).waitFor();
    const decisions = await holdDecisions(page);
    await approve(review).click();
    await goHome(page);

    await page.getByRole("link", { name }).click();
    await page
      .getByRole("navigation", { name: "Tender workflow" })
      .getByRole("link", { name: "Compliance" })
      .click();
    await expect(approve(review)).toHaveAttribute("aria-busy", "true");
    await expect(review.getByRole("button", { name: "Reject" })).toBeDisabled();
    await approve(review).click({ force: true });
    await goHome(page);

    decisions.letGo();
    await expect(line(page)).toContainText(`Compliance review approved on ${name}.`);
    expect(decisions.sent()).toBe(1);

    await line(page).getByRole("link", { name: "Open the review" }).click();
    await expect(page).toHaveURL(`${bid}/compliance`);
    await expect(review).toContainText("Approved");
    await expect(approve(review)).toHaveCount(0);
    await expect(line(page)).toHaveCount(0);
    await page.unroute(DECISION);
  });

  await waitForReview(page, tenderId, "resource_selection");

  await test.step("two people at once: the second reads who was first, and goes on reading it", async () => {
    // Meera's page has not heard that the review is decided.
    await meera.page.route(STREAM, (route) => route.abort());
    await meera.page.goto(`${bid}/team`);
    const theirs = panel(meera.page, "Resource selection gate");
    await theirs.getByLabel("Notes (optional)").fill("The signalling lead is booked.");
    await page.goto(`${bid}/team`);
    const review = panel(page, "Resource selection gate");
    await approve(review).click();
    await expect(approve(review)).toBeHidden();

    await approve(theirs).click();
    const message = theirs.getByRole("alert");
    const words = /^Asha Rao had already approved this review, .+\. Your decision was not saved\.$/;
    await expect(message).toHaveText(words);
    await expect(theirs).toContainText("Your note was not sent: The signalling lead is booked.");
    await meera.page.waitForTimeout(10_000);
    await expect(message).toHaveText(words);
  });
});
