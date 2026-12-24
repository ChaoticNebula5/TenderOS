import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Page } from "@playwright/test";

import { apiGet } from "./support/bid.js";
import { isLiveProviderRun } from "./support/runWait.js";
import { expect, test } from "./support/harnessTest.js";
import { addPerson, registerPerson } from "./support/people.js";

// Home, First time and Bids against the running stack, with no made-up
// answers: a new organisation set up and its first bid taken from no files to
// its first review, then closed. How each state looks and its Tab path are in
// harness.spec.ts (support/madeUpBids.ts), and what the page decides for each
// bid in src/home/*.test.ts.

const HERE = "Konark Infra Systems";
const SYNTHETIC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../data/synthetic/tender_a",
);
const DOCUMENTS = ["rfp.pdf", "amendment_1.pdf", "technical_annexure.docx"];

const h1 = (page: Page) => page.getByRole("heading", { level: 1 });
const needsYou = (page: Page) => page.getByRole("region", { name: "Needs you" });
const yourBids = (page: Page) => page.getByRole("region", { name: "Your bids" });
const spoken = (page: Page) => page.locator(".visually-hidden[role=status]");
const steps = (page: Page) => page.locator(".first-time__steps > li");

async function patchBid(page: Page, tenderId: string, data: object): Promise<void> {
  const token = await page.evaluate(() => sessionStorage.getItem("tenderos_access_token"));
  const response = await page.request.patch(`/api/tenders/${tenderId}`, {
    headers: { Authorization: `Bearer ${token}` },
    data,
  });
  expect(response.ok(), `closing the bid answered ${response.status()}`).toBe(true);
}

test("a new organisation is set up from First time, and its first bid comes to Home", async ({
  page,
  trap,
}) => {
  test.setTimeout((isLiveProviderRun(process.env) ? 60 : 20) * 60_000);
  await registerPerson(page.context(), { name: "Asha Rao", organization: HERE });

  await test.step("First time, for its only admin", async () => {
    await page.goto("/");
    await expect(h1(page)).toHaveText("Welcome, Asha.");
    await expect(page.getByText(`Here is how to set up ${HERE}.`, { exact: false })).toBeVisible();
    await expect(page).toHaveTitle("Home, TenderOS");
    await expect(steps(page).getByRole("heading")).toHaveText([
      "Add your company's record",
      "Add your people",
      "Start your first bid",
    ]);
    await expect(steps(page).locator(".first-time__number")).toHaveText(["1", "2", "3"]);
    await expect(page.getByRole("heading", { name: "Bring your team in" })).toBeVisible();
    await expect(page.getByText("No bids yet")).toBeVisible();
    await page.getByRole("link", { name: "Add people" }).click();
    await expect(page).toHaveURL("/talent/import");
  });

  // A proposal writer, who can add documents and nothing else of First time.
  const neha = await addPerson(page, trap, { role: "proposal_writer", name: "Neha Joshi" });

  await test.step("First time, for a member with no step to take", async () => {
    await expect(h1(neha.page)).toHaveText("Welcome, Neha.");
    await expect(
      neha.page.getByText(
        new RegExp(`^${HERE} has no bids yet\\. .* can start a bid\\. Bids show here`),
      ),
    ).toBeVisible();
    await expect(steps(neha.page)).toHaveCount(0);
    await expect(neha.page.getByRole("link", { name: "New bid" })).toHaveCount(0);

    // The admin is no longer alone, so the team part has gone.
    await page.goto("/");
    await expect(h1(page)).toHaveText("Welcome, Asha.");
    await expect(page.getByRole("heading", { name: "Bring your team in" })).toHaveCount(0);
  });

  const name = `Kaveri Metro signalling ${Date.now()}`;
  let tenderId = "";

  await test.step("the first bid: a card to add its documents, and a row not started", async () => {
    await page.getByRole("link", { name: "New bid" }).click();
    await page.getByLabel("Bid name").fill(name);
    await page.getByRole("button", { name: "Create bid" }).click();
    // New bid opens the bid's own page: back to Home.
    await expect(page).toHaveURL(/\/tenders\/[0-9a-f-]{36}$/);
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Home" })
      .click();
    await expect(page).toHaveURL("/");
    // The browser's own clock here, so any time of day.
    await expect(h1(page)).toHaveText(
      /^Good (morning|afternoon|evening), Asha\. One thing needs you today\.$/,
    );
    await expect(h1(page).locator("mark")).toHaveText("One thing needs you");
    await expect(
      needsYou(page).getByRole("heading", { name: "Add the tender documents" }),
    ).toBeVisible();
    const row = yourBids(page).getByRole("link", { name });
    await expect(row).toContainText("Not started");
    await expect(row).toContainText("Add the tender documents");

    // Neha can add them too, from the card.
    await neha.page.reload();
    await expect(needsYou(neha.page).getByRole("button", { name: "browse" })).toBeVisible();

    tenderId = (await row.getAttribute("href"))!.split("/tenders/")[1];
    expect(tenderId).toMatch(/^[0-9a-f-]{36}$/);
  });

  await test.step("every file added from Home's card: a card to start the run, only for whoever can", async () => {
    const card = needsYou(page).getByRole("listitem");
    const chooser = page.waitForEvent("filechooser");
    await card.getByRole("button", { name: "browse" }).click();
    await (await chooser).setFiles(DOCUMENTS.map((file) => path.join(SYNTHETIC_DIR, file)));
    // One at a time, in the order given, so the last one in means all three.
    await expect
      .poll(async () => (await apiGet<unknown[]>(page, `/tenders/${tenderId}/documents`)).length, {
        timeout: 60_000,
      })
      .toBe(DOCUMENTS.length);
    // The card says they are in until a read finds them prepared; that can
    // come first on a quick stack.
    await expect(
      card
        .getByRole("heading", { name: "3 documents added" })
        .or(needsYou(page).getByRole("heading", { name: "Start the run" })),
    ).toBeVisible();
    // Home follows the files being prepared without a reload.
    await expect(needsYou(page).getByRole("heading", { name: "Start the run" })).toBeVisible({
      timeout: 300_000,
    });
    // Nothing is on its way, and nothing failed: the line under the header has gone.
    await expect(page.getByRole("region", { name: "Files you are adding" })).toHaveCount(0);
    await neha.page.reload();
    await expect(yourBids(neha.page).getByRole("link", { name })).toContainText("Every file is in");
    await expect(needsYou(neha.page)).toHaveCount(0);
  });

  await test.step("the run: TenderOS reading, then the review comes to Home on its own", async () => {
    await needsYou(page).getByRole("link", { name: "Open the bid" }).click();
    const started = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/workflow-runs"),
    );
    await page.getByRole("button", { name: "Start processing" }).click();
    expect((await started).ok()).toBe(true);

    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Home" })
      .click();
    const row = yourBids(page).getByRole("link", { name });
    await expect(row).toContainText("TenderOS");
    await expect(row).toContainText(/Starting the run|Planning the work|Reading the tender/);

    const card = needsYou(page).getByRole("heading", { name: "Confirm the requirements" });
    await expect(card).toBeVisible({ timeout: 600_000 });
    await expect(spoken(page)).toContainText(
      `Confirm the requirements is waiting for you on ${name}.`,
    );
    await expect(row).toContainText("Needs you");

    await needsYou(page).getByRole("link", { name: "Open the review" }).click();
    await expect(page).toHaveURL(`/tenders/${tenderId}/requirements`);
  });

  await test.step("closed: off Home, and on Bids under Closed", async () => {
    await patchBid(page, tenderId, { status: "submitted" });
    await page.goto("/");
    await expect(page.getByText("No open bids")).toBeVisible();
    await page.getByRole("link", { name: "See every bid" }).click();
    await expect(page).toHaveURL("/bids?state=all");
    await expect(page.getByRole("link", { name })).toContainText("Submitted");

    await page.getByRole("button", { name: "Open", exact: true }).click();
    await expect(page).toHaveURL("/bids");
    await expect(page.getByText("No open bids")).toBeVisible();
    await page.getByRole("button", { name: "Closed" }).click();
    await expect(page).toHaveURL("/bids?state=closed");
    await page.reload();
    await expect(page.getByRole("button", { name: "Closed" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByRole("link", { name })).toContainText("Submitted");
  });
});
