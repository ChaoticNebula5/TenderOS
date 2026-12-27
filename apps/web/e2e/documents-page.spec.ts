import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Locator, Page } from "@playwright/test";

import { apiGet, approve, panel, waitForReview } from "./support/bid.js";
import { widthFindings } from "./support/checks.js";
import { fileRow, fileRows, ours, sentByTheClient } from "./support/documents.js";
import { expect, test } from "./support/harnessTest.js";
import { BID_PATH } from "./support/madeUpBid.js";
import { DOCUMENTS_PAGES, showDocuments } from "./support/madeUpDocuments.js";
import { madeUpPdf, paperLine } from "./support/madeUpPdf.js";
import { addPerson, registerPerson } from "./support/people.js";
import { isLiveProviderRun } from "./support/runWait.js";

// The Documents page on a real bid, against the api on the stack: a person adds
// files, says what one is, ticks off what the tender asks for, replaces a file
// at the open sign-off, and finds the right files in the pack. The words of
// every other case are unit tests; how the page looks is harness.spec.ts's.
//
// The tender is made up in this file. Its marker lines are what the fake model
// lists as papers to send, so a live model would find other ones.

const WORKBOOK = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../data/synthetic/tender_a/pricing_schedule_1.xlsx",
);
const SECURITY = "Bid security declaration";
const FORM = "Signed tender form";
const BROCHURE = "Company brochure";

const TENDER = madeUpPdf("Depot_lighting_works.pdf", [
  ["Depot lighting works", "The bidder shall light the depot and keep it lit for two years."],
  ["Papers to send with the bid", paperLine("required", SECURITY)],
  ["More papers", paperLine("required", FORM), paperLine("optional", BROCHURE)],
]);
const TERMS = madeUpPdf("Special_terms.pdf", [["Special terms", "Work is done by night."]]);
const OURS = madeUpPdf("Security_signed.pdf", [["Our declaration, first version"]]);
const OURS_AGAIN = madeUpPdf("Security_signed_again.pdf", [["Our declaration, second version"]]);

// The reviews before the sign-off, each on its own page.
const REVIEWS = [
  ["requirement_review", "requirements", "Requirement review gate"],
  ["compliance_review", "compliance", "Compliance review gate"],
  ["resource_selection", "team", "Resource selection gate"],
  ["commercial_approval", "commercial", "Commercial approval gate"],
] as const;

type Entry = { path: string; sha256: string };

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const title = (page: Page) => page.getByRole("heading", { level: 1 });
const paper = (page: Page, name: string): Locator =>
  page
    .getByRole("region", { name: "What this tender asks you to send" })
    .getByRole("listitem")
    .filter({ hasText: name });
const which = (page: Page, name: string): Locator =>
  page.getByRole("group", { name: `${name} Which file is it?` });

test("a real bid's documents: added, named, ticked off, replaced at the sign-off, and the right ones in the pack", async ({
  page,
}) => {
  test.skip(isLiveProviderRun(process.env), "the papers come from the fake model's marker lines");
  test.setTimeout(25 * 60_000);
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto("/tenders/new");
  await page.getByLabel("Bid name").fill("Depot lighting");
  await page.getByRole("button", { name: "Create bid" }).click();
  await expect(page).toHaveURL(/\/tenders\/[0-9a-f-]{36}$/);
  const bid = new URL(page.url()).pathname;
  const tenderId = bid.split("/")[2];
  const documents = `${bid}/documents`;

  await test.step("a file goes to the list it was given to, and TenderOS reads it", async () => {
    await page.goto(documents);
    await expect(title(page)).toHaveText("Asha, this bid needs its documents.");
    const client = sentByTheClient(page).locator('input[type="file"]');
    await client.setInputFiles(TENDER);
    await expect(fileRow(page, TENDER.name)).toBeVisible();
    await client.setInputFiles(TERMS);
    await expect(fileRow(page, TERMS.name)).toBeVisible();
    const our = ours(page).locator('input[type="file"]');
    await our.setInputFiles(OURS);
    await our.setInputFiles(WORKBOOK);

    // Nothing is reloaded: the page finds out by itself that each is read.
    for (const name of [TENDER.name, TERMS.name, OURS.name, path.basename(WORKBOOK)]) {
      await expect(fileRow(page, name).getByText("Read", { exact: true })).toBeVisible({
        timeout: 120_000,
      });
    }
    await expect(title(page)).toHaveText("Asha, all four files are read.");
    await expect(fileRows(sentByTheClient(page))).toHaveCount(2);
    await expect(fileRows(ours(page))).toHaveCount(2);
    await expect(fileRow(page, OURS.name)).toContainText("Our own document · 1 page");
    await expect(fileRow(page, path.basename(WORKBOOK))).toContainText("Price workbook");
  });

  await test.step("a second file taken for the tender: a person says what it is", async () => {
    const row = fileRow(page, TERMS.name);
    await expect(row).toContainText("The tender · 1 page");
    await row.getByRole("button", { name: "Not the tender? Say what it is" }).click();
    const question = page.getByRole("group", { name: "What is this file?" });
    await expect(question).toContainText("TenderOS went by its name and took it for the tender.");
    await question.getByRole("radio", { name: "Annexure" }).check();
    await question.getByRole("button", { name: "Save" }).click();
    await expect(row).toContainText("Annexure · 1 page");
    await expect(row.getByRole("button", { name: `Change ${TERMS.name}` })).toBeFocused();
    await page.reload();
    await expect(row).toContainText("Annexure · 1 page");
  });

  await page.getByRole("link", { name: "Go to the bid and start" }).click();
  await page.getByRole("button", { name: "Start the run" }).click();
  await waitForReview(page, tenderId, "requirement_review");

  await test.step("the tender's own list, ticked off with a file and on paper", async () => {
    await page.goto(documents);
    await expect(fileRow(page, TENDER.name)).toContainText("In the bid");
    await expect(fileRow(page, path.basename(WORKBOOK))).toContainText("Goes in the pack");
    await expect(fileRow(page, OURS.name)).toContainText("Not in the pack yet");
    // Each paper where the tender asks for it.
    await expect(paper(page, SECURITY)).toContainText("Missing · asked for on p. 2");
    await expect(paper(page, FORM)).toContainText("Missing · asked for on p. 3");
    await expect(paper(page, BROCHURE)).toContainText("Optional, not in hand · asked for on p. 3");

    await expect(title(page)).toHaveText("Asha, two things are still missing.");
    await page.getByRole("button", { name: "Go through them" }).click();
    await which(page, SECURITY).getByRole("radio", { name: OURS.name }).check();
    await which(page, SECURITY).getByRole("button", { name: "It is in hand" }).click();
    // The next one opens by itself.
    await which(page, FORM)
      .getByRole("radio", { name: "No file here: it goes in on paper" })
      .check();
    await which(page, FORM).getByRole("button", { name: "It is in hand" }).click();
    await expect(title(page)).toHaveText(
      "Everything is read, Asha, and nothing required is missing.",
    );
    await expect(title(page)).toBeFocused();

    await page.reload();
    await expect(paper(page, SECURITY)).toContainText(`In hand · ${OURS.name}`);
    await expect(paper(page, FORM)).toContainText("In hand, goes in on paper");
    await expect(fileRow(page, OURS.name)).toContainText("Goes in the pack");
  });

  await test.step("the tender cannot be removed: the bid is built on it", async () => {
    await page.getByRole("button", { name: `Change ${TENDER.name}` }).click();
    await page.getByRole("button", { name: "Remove it" }).click();
    const question = page.getByRole("group", { name: `Remove ${TENDER.name}?` });
    await question.getByRole("button", { name: "Remove it" }).click();
    const stays = page.getByRole("group", { name: "This file has to stay." });
    await expect(stays).toContainText("The bid is built on it.");
    await expect(stays).toContainText("things on the list of what to send came from it");
    await stays.getByRole("button", { name: "Leave it" }).click();
    await expect(page.getByRole("button", { name: `Change ${TENDER.name}` })).toBeFocused();
    await expect(fileRow(page, TENDER.name)).toHaveCount(1);
  });

  for (const [type, at, heading] of REVIEWS) {
    await waitForReview(page, tenderId, type);
    await page.goto(`${bid}/${at}`);
    if (at === "requirements") await leaveOutWhatHasNoEvidence(page);
    const review = panel(page, heading);
    await approve(review).click();
    await expect(approve(review)).toBeHidden({ timeout: 30_000 });
  }
  await waitForReview(page, tenderId, "final_readiness");

  await test.step("our file replaced: its paper blocks the sign-off", async () => {
    await page.goto(documents);
    await page.getByRole("button", { name: `Change ${OURS.name}` }).click();
    const choosing = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Replace it" }).click();
    await (await choosing).setFiles(OURS_AGAIN);
    const question = page.getByRole("group", { name: `Put ${OURS_AGAIN.name} in its place?` });
    await expect(question).toContainText(
      `The old file is kept as version 1. ${SECURITY} was to be sent with it, and needs another look. Until then it blocks the sign-off.`,
    );
    await question.getByRole("button", { name: "Replace it" }).click();

    await expect(fileRow(page, OURS_AGAIN.name)).toContainText("version 2");
    await expect(fileRow(page, OURS.name)).toHaveCount(0);
    await expect(paper(page, SECURITY)).toContainText("Look at it again, its file was replaced");
    await expect(title(page)).toHaveText("Asha, one thing needs another look.");
    await newReport(page, bid);
    await expect(blockers(page)).toContainText("Required submission document needs another look");
  });

  await test.step("the new version chosen: nothing blocks the sign-off", async () => {
    await page.goto(documents);
    await page.getByRole("button", { name: "Choose its file", exact: true }).click();
    const question = which(page, SECURITY);
    // Chosen beforehand, and it says that it is new.
    await expect(question.getByRole("radio", { name: OURS_AGAIN.name })).toBeChecked();
    await expect(question).toContainText("The new version, added today");
    await question.getByRole("button", { name: "It is in hand" }).click();
    await expect(paper(page, SECURITY)).toContainText(`In hand · ${OURS_AGAIN.name}`);
    await expect(title(page)).toHaveText(
      "Everything is read, Asha, and nothing required is missing.",
    );

    // The bid has changed since its final check.
    await page.goto(`${bid}/redteam`);
    const run = page.getByRole("button", { name: "Run red team" });
    await run.click();
    await expect(page.getByRole("button", { name: "Running..." })).toBeVisible();
    await expect(run).toBeVisible({ timeout: 120_000 });
    await newReport(page, bid);
    await expect(blockers(page)).not.toContainText("needs another look");
    const signOff = panel(page, "Final readiness gate");
    // Offered only while something blocks it.
    await expect(signOff.getByLabel("Waive outstanding blockers")).toHaveCount(0);
    await approve(signOff).click();
    await expect(approve(signOff)).toBeHidden({ timeout: 30_000 });
  });

  await test.step("the pack has the new version and the price workbook, and not the old one", async () => {
    await page.goto(`${bid}/readiness`);
    await page.getByRole("button", { name: "Build the submission pack" }).click();
    await expect(page.getByRole("button", { name: "Download the submission pack" })).toBeEnabled({
      timeout: 120_000,
    });
    const { entries } = await apiGet<{ entries: Entry[] }>(page, `${bid}/submission-pack`);
    const under = (folder: string) =>
      entries.filter((one) => one.path.startsWith(`${folder}/`)).map((one) => one.sha256);
    expect(under("submission-documents")).toEqual([sha256(OURS_AGAIN.buffer)]);
    expect(under("pricing")).toEqual([sha256(await readFile(WORKBOOK))]);
    expect(entries.map((one) => one.sha256)).not.toContain(sha256(OURS.buffer));
  });
});

// Two real workbooks. They go in under names of their own, because a name with
// "annexure" in it is what the api alone would take for the client's.
const workbook = async (name: string, from: string) => ({
  name,
  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  buffer: await readFile(path.resolve(path.dirname(WORKBOOK), from)),
});

test("our prices stay closed: given to our list, and put in the place of a file everyone could open", async ({
  page,
  trap,
}) => {
  test.setTimeout(6 * 60_000);
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto("/tenders/new");
  await page.getByLabel("Bid name").fill("Depot lighting");
  await page.getByRole("button", { name: "Create bid" }).click();
  await expect(page).toHaveURL(/\/tenders\/[0-9a-f-]{36}$/);
  const bid = new URL(page.url()).pathname;
  await page.goto(`${bid}/documents`);

  const given = await workbook("Annexure_B_prices.xlsx", "pricing_schedule_1.xlsx");
  const chosen = await workbook("Annexure_B_rates.xlsx", "pricing_schedule_2.xlsx");
  const our = ours(page).locator('input[type="file"]');
  await our.setInputFiles(given);
  await expect(fileRow(page, given.name, ours(page))).toContainText("Price workbook");
  await our.setInputFiles(OURS);
  await expect(fileRow(page, OURS.name)).toContainText("Our own document");

  const neha = await addPerson(page, trap, { role: "proposal_writer", name: "Neha Joshi" });
  type Row = { id: string; filename: string; doc_type: string; is_current: boolean };
  const files = () => apiGet<Row[]>(page, `${bid}/documents?include_superseded=true`);
  const before = (await files()).find((one) => one.filename === OURS.name)!;
  expect(await fileAnswers(neha.page, before.id)).toBe(200);

  await page.getByRole("button", { name: `Change ${OURS.name}` }).click();
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Replace it" }).click();
  await (await choosing).setFiles(chosen);
  await page
    .getByRole("group", { name: `Does ${chosen.name} hold our prices?` })
    .getByRole("button", { name: "Yes. Only pricing roles can open it." })
    .click();
  const question = page.getByRole("group", { name: `Put ${chosen.name} in its place?` });
  await expect(question).toContainText("It closes too: only pricing roles can open it.");
  await question.getByRole("button", { name: "Replace it" }).click();
  await expect(fileRow(page, chosen.name)).toContainText("Price workbook");
  await expect(fileRow(page, chosen.name)).toContainText("version 2");

  // Both versions are closed to Neha, and open to Asha.
  const after = (await files()).filter((one) => one.filename !== given.name);
  expect(after.map((one) => [one.filename, one.doc_type, one.is_current]).sort()).toEqual([
    [chosen.name, "pricing_workbook", true],
    [OURS.name, "pricing_workbook", false],
  ]);
  for (const { id } of after) {
    expect(await fileAnswers(neha.page, id)).toBe(403);
    expect(await fileAnswers(page, id)).toBe(200);
  }
});

// What the api answers a person who asks for a file.
async function fileAnswers(page: Page, documentId: string): Promise<number> {
  const token = await page.evaluate(() => sessionStorage.getItem("tenderos_access_token"));
  const response = await page.request.get(`/api/documents/${documentId}/file`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return response.status();
}

// Made-up answers from here (support/madeUpDocuments.ts): only the layout is
// asked about. The harness has every state at two widths; these are the ones
// between, where a row changes its shape.
const WIDTHS = [320, 380, 480, 600, 700, 768, 900, 1024, 1100, 1280, 1440, 1920];

test("at every width a person's name and a time stay whole, and nothing scrolls sideways", async ({
  page,
}) => {
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto(`${BID_PATH}/documents`);

  await showDocuments(page, DOCUMENTS_PAGES.replaced);
  // "Rahul Sen," and "today at 10:40" are one piece each (Held.tsx).
  const pieces = page.locator("[data-file-row] .held-word");
  await expect(pieces).toHaveCount(14);
  const lines = (parts: Locator) =>
    parts.evaluateAll((all) =>
      all.map((one) => {
        const line = parseFloat(getComputedStyle(one).lineHeight);
        return { words: one.textContent, lines: Math.round(one.clientHeight / line) };
      }),
    );
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      (await lines(pieces)).filter((one) => one.lines !== 1),
      `broken inside at ${width}`,
    ).toEqual([]);
    expect(await widthFindings(page), `sideways at ${width}`).toEqual([]);
  }

  // On a wide screen the details run under the state, up to Change.
  await page.setViewportSize({ width: 1440, height: 900 });
  const details = await lines(page.locator("[data-file-row] .file-row__detail"));
  expect(details).toHaveLength(7);
  expect(details.map((one) => one.words)).toContain(
    "Our own document · 4 pages · version 2, Rahul Sen, today at 10:40",
  );
  expect(details.filter((one) => one.lines !== 1)).toEqual([]);

  // Sixty files, a name of 200 letters and a person's name wider than a phone.
  await showDocuments(page, DOCUMENTS_PAGES.many);
  await expect(fileRows(page)).toHaveCount(60);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    expect(await widthFindings(page), `sideways at ${width}`).toEqual([]);
    expect(await pastTheRow(page), `past its row at ${width}`).toEqual([]);
  }
});

// The rows whose words run past their right edge. On a wide screen such words run
// into the list beside the files and do not widen the page, so widthFindings
// sees nothing.
const pastTheRow = (page: Page) =>
  fileRows(page).evaluateAll((rows) =>
    rows.flatMap((row) => {
      const words = document.createRange();
      words.selectNodeContents(row);
      const right = Math.max(...[...words.getClientRects()].map((one) => one.right));
      return right > row.getBoundingClientRect().right + 0.5 ? [row.textContent.slice(0, 40)] : [];
    }),
  );

// The two mandatory requirements that nothing in this organisation's library
// answers. Left out, so that nothing but the papers can block the sign-off.
async function leaveOutWhatHasNoEvidence(page: Page): Promise<void> {
  for (const code of ["STAFF-001", "TECH-001"]) {
    const row = page.getByRole("row").filter({ hasText: code });
    await row.getByRole("button", { name: "Reject" }).click();
    await expect(row.getByRole("button", { name: "Reject" })).toHaveCount(0);
  }
}

const blockers = (page: Page) => page.getByRole("main");

// The sign-off page opens on the report that was stored last, so a new one is
// asked for: what stands in the way now.
async function newReport(page: Page, bid: string): Promise<void> {
  await page.goto(`${bid}/readiness`);
  await expect(approve(panel(page, "Final readiness gate"))).toBeVisible();
  const made = page.waitForResponse(
    (one) => one.request().method() === "POST" && one.url().endsWith("/readiness/generate"),
  );
  await page.getByRole("button", { name: "Generate readiness report" }).click();
  expect((await made).ok()).toBe(true);
  await expect(page.getByText(/^Report for state version \d+/)).toBeVisible();
}
