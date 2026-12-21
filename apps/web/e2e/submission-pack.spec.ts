import { expect, test } from "@playwright/test";
import type { Locator, Page, Response } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  isLiveProviderRun,
  newestRun,
  runSnapshot,
  runWaitLimits,
  waitForRunGate,
} from "./support/runWait.js";
import type { GateRow, RunRow, TaskRow } from "./support/runWait.js";

// PR 61 (item 66's B11): the bid's submission pack, built and downloaded from
// the Readiness screen on the fake stack. Two résumés are imported and
// verified, and the bid runs to its pending sign-off with each role's first
// candidate selected, through the Final check, approved as it stands. A pack
// built then says it is not signed off, in its download name and its about
// file, and holds the six generated files, a
// résumé per selected person and both pricing workbooks. The sign-off is
// approved (waiving with a reason if the bid is not ready), and a pack built
// after it says signed off and unchanged. Its entries are checked against the
// uploaded workbooks and against the manifest GET /submission-pack serves.
//
// golden-path.spec.ts, send-back.spec.ts, sign-off-send-back.spec.ts and
// session-cookie.spec.ts are unchanged. gatePanel, approveGate, apiGet and
// waitForGate are copies of sign-off-send-back.spec.ts's own (no spec exports
// them); the résumé import and the candidate selection follow golden-path's
// steps 0b and 7, shortened to two résumés.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SYNTHETIC_DIR = path.resolve(__dirname, "../../../data/synthetic/tender_a");
// Already an audited value in .secrets.baseline (golden-path.spec.ts's).
const TEST_USER_PHRASE = "correct horse battery staple 1";
const DISPLAY_NAME = "E2E Person";
const WAIVER = "Signed off for the E2E run with its known blockers.";
const RESUME_FILES = ["resume_dana_whitfield.docx", "resume_marcus_ilori.docx"];
const PRICING_FILES = ["pricing_schedule_1.xlsx", "pricing_schedule_2.xlsx"];
const TENDER_DOCS = ["rfp.pdf", "amendment_1.pdf", "technical_annexure.docx", ...PRICING_FILES];
// The pack's generated entries, in the zip's order (names.GENERATED).
const GENERATED = [
  "internal-about-this-pack.txt",
  "proposal.docx",
  "compliance-statement.xlsx",
  "team.xlsx",
  "evidence-index.xlsx",
  "submission-documents.xlsx",
];
const FIRST_LINE =
  "For your team. This file is not part of the submission: leave it out when you submit.";

const LIVE_PROVIDER = isLiveProviderRun(process.env);
const GATE_WAIT_LIMITS = runWaitLimits(LIVE_PROVIDER);

type PackEntry = { path: string; bytes: number; sha256: string };
type Pack = {
  built_at: string;
  file_size_bytes: number;
  sha256: string;
  state: string;
  changed_files: string[];
  up_to_date: boolean;
  entries: PackEntry[];
};
type Operation = { operation_id?: string; id?: string; status: string; error_code?: string | null };
type RoleRow = { id: string };
type MatchRow = { employee_knowledge_item_id: string; human_selected: boolean };
type BidItem = { outcome: { kind: string } | null };
type Built = { pack: Pack; filename: string; entries: Map<string, Buffer> };

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

// The day a pack was built, as its download name gives it (IST).
function istDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

// The pack's own entries are stored, not deflated (they are .docx, .xlsx,
// PDF and other files, already compressed), so each is read straight from
// the zip's central directory, with no inflater and no new dependency.
function readStoredZip(zip: Buffer): Map<string, Buffer> {
  const END = 0x06054b50;
  const CENTRAL = 0x02014b50;
  const LOCAL = 0x04034b50;
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === END) {
      end = i;
      break;
    }
  }
  expect(end, "the pack has a zip end record").toBeGreaterThanOrEqual(0);
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const entries = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    expect(zip.readUInt32LE(at), "a central directory entry").toBe(CENTRAL);
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    expect(method, `${name} is stored`).toBe(0);
    expect(zip.readUInt32LE(local), `${name}'s local header`).toBe(LOCAL);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    entries.set(name, zip.subarray(start, start + size));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

// Every gate screen renders <h2>{X} gate</h2> and then the panel's <section>.
function gatePanel(page: Page, headingText: string): Locator {
  return page
    .getByRole("heading", { name: headingText })
    .locator("xpath=following-sibling::section[1]");
}

// Clicks Approve until the button goes (a decided panel has none).
async function approveGate(gate: Locator): Promise<void> {
  const approveButton = gate.getByRole("button", { name: "Approve" });
  for (let attempt = 1; attempt <= 2; attempt++) {
    await approveButton.click();
    try {
      await expect(approveButton).toBeHidden({ timeout: 15_000 });
      return;
    } catch (err) {
      if (attempt === 2) throw err;
    }
  }
}

// A GET as this test's user, with the page's own access token.
async function apiGet<T>(page: Page, apiPath: string): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const token = await page.evaluate(() => sessionStorage.getItem("tenderos_access_token"));
    const resp = await page.request.get(`/api${apiPath}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (resp.status() === 401 && attempt === 1) {
      await page.reload();
      await page.waitForLoadState("networkidle");
      continue;
    }
    expect(resp.ok(), `GET /api${apiPath} answered ${resp.status()}`).toBe(true);
    return (await resp.json()) as T;
  }
}

// Waits on the run's state through the API until the gate is open (failing
// at once on an ended run or a run waiting at another gate), then expects
// its screen to show the panel's Approve.
async function waitForGate(
  page: Page,
  tenderId: string,
  gateType: string,
  screenPath: string,
  headingText: string,
): Promise<void> {
  await page.goto(`/tenders/${tenderId}/${screenPath}`);
  const read = async () => {
    const runs = await apiGet<RunRow[]>(page, `/tenders/${tenderId}/workflow-runs`);
    const run = newestRun(runs);
    if (run === null) return runSnapshot(null, [], [], gateType);
    const gates = await apiGet<GateRow[]>(page, `/workflow-runs/${run.id}/gates`);
    const tasks = await apiGet<TaskRow[]>(page, `/workflow-runs/${run.id}/tasks`);
    return runSnapshot(run, tasks, gates, gateType);
  };
  await waitForRunGate(read, headingText, GATE_WAIT_LIMITS, {
    now: () => Date.now(),
    sleep: (ms) => page.waitForTimeout(ms),
  });
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(
    gatePanel(page, headingText).getByRole("button", { name: "Approve" }),
    `the API shows the ${headingText} open, so its screen must show the panel's Approve`,
  ).toBeVisible({ timeout: 30_000 });
}

// Golden-path's step 0b, for two résumés: import, approve any item left for
// review, then make each employee eligible and verified.
async function importAndVerifyResumes(page: Page): Promise<void> {
  await page.goto("/talent/import");
  const resumesInput = page.getByLabel("Resumes (multiple files):");
  // One 401 is allowed, as apiGet allows one: the client answers it by
  // refreshing the session and sending the upload again, and that second
  // upload must be ok. Any other failure, or a second 401, fails. Every
  // matching answer is recorded from before the upload, so a resend that
  // lands at once is not missed.
  const answers: number[] = [];
  const recordAnswer = (resp: Response) => {
    if (
      resp.request().method() === "POST" &&
      new URL(resp.url()).pathname.endsWith("/knowledge/import-batches/resumes")
    ) {
      answers.push(resp.status());
    }
  };
  const finalAnswer = () => (answers[0] === 401 ? answers[1] : answers[0]);
  page.on("response", recordAnswer);
  try {
    await resumesInput.setInputFiles(RESUME_FILES.map((f) => path.resolve(SYNTHETIC_DIR, f)));
    await expect
      .poll(finalAnswer, { timeout: 30_000, message: "the résumé batch answers" })
      .toBeDefined();
  } finally {
    page.off("response", recordAnswer);
  }
  const final = finalAnswer() as number;
  const answered = `the résumé batch answered ${answers.join(", then ")}`;
  expect(final >= 200 && final < 300, answered).toBe(true);
  // The input is disabled while its upload is in flight.
  await expect(resumesInput).toBeEnabled({ timeout: 30_000 });

  const batchRow = page.locator("table").first().locator("tbody tr").first();
  await expect
    .poll(
      async () => {
        await page.reload();
        await page.waitForLoadState("networkidle");
        const cells = await batchRow.locator("td").allTextContents();
        const [total, completed, failed] = [cells[2], cells[3], cells[4]].map(Number);
        return total === RESUME_FILES.length && completed + failed >= total ? failed : null;
      },
      { timeout: 300_000, intervals: [2_000], message: "the résumé batch finished" },
    )
    .toBe(0);

  await page.getByRole("button", { name: "Review items" }).click();
  const itemRows = page
    .locator("section", { has: page.getByRole("heading", { name: "Items" }) })
    .locator("tbody tr");
  await expect(itemRows).toHaveCount(RESUME_FILES.length, { timeout: 30_000 });
  for (let i = 0; i < RESUME_FILES.length; i++) {
    const approveButton = itemRows.nth(i).getByRole("button", { name: "Approve" });
    if ((await approveButton.count()) > 0) {
      await approveButton.click();
      await expect(approveButton).toBeHidden({ timeout: 15_000 });
    }
  }

  await page.goto("/talent");
  const employeeLinks = page.locator('a[href^="/talent/employees/"]');
  await expect
    .poll(
      async () => {
        await page.reload();
        await page.waitForLoadState("networkidle");
        return employeeLinks.count();
      },
      { timeout: 300_000, intervals: [2_000], message: "both employees in the library" },
    )
    .toBe(RESUME_FILES.length);
  const hrefs = await employeeLinks.evaluateAll((links) =>
    links.map((l) => (l as HTMLAnchorElement).getAttribute("href")),
  );
  for (const href of hrefs) {
    if (!href) continue;
    await page.goto(href);
    await page.getByRole("checkbox", { name: "Eligible for bid" }).check();
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page.locator("dl").getByText("yes", { exact: true })).toBeVisible();
  }
}

// Golden-path's step 7: each role's first candidate selected, waiting on the
// role's own matches response (the list does not clear between roles).
async function selectFirstCandidates(page: Page): Promise<void> {
  const roleRows = page.locator("table").first().locator("tbody tr");
  await expect.poll(() => roleRows.count(), { timeout: 30_000 }).toBeGreaterThan(0);
  const roleCount = await roleRows.count();
  const candidates = page.locator("section", {
    has: page.getByRole("heading", { name: "Candidates" }),
  });
  let selected = 0;
  for (let i = 0; i < roleCount; i++) {
    const [matchesResponse] = await Promise.all([
      page.waitForResponse(
        (resp) => resp.request().method() === "GET" && /\/roles\/[^/]+\/matches$/.test(resp.url()),
      ),
      roleRows.nth(i).getByRole("button", { name: "View candidates" }).click(),
    ]);
    expect(matchesResponse.status(), "GET /roles/{id}/matches").toBe(200);
    const matches = (await matchesResponse.json()) as MatchRow[];
    if (matches.length === 0) continue;
    await expect(candidates.locator("tbody tr")).toHaveCount(matches.length, { timeout: 15_000 });
    await expect(candidates.locator("tbody tr").first().locator("td").first()).toHaveText(
      matches[0].employee_knowledge_item_id,
      { timeout: 15_000 },
    );
    // exact: "Deselect" contains "Select".
    const select = candidates
      .locator("tbody tr")
      .first()
      .getByRole("button", { name: "Select", exact: true });
    await select.click();
    await expect(select).toBeHidden({ timeout: 15_000 });
    selected++;
  }
  expect(selected, "at least one role got a candidate").toBeGreaterThan(0);
}

// The people selected for the bid's roles, each counted once.
async function selectedPeople(page: Page, tenderId: string): Promise<Set<string>> {
  const people = new Set<string>();
  for (const role of await apiGet<RoleRow[]>(page, `/tenders/${tenderId}/roles`)) {
    for (const match of await apiGet<MatchRow[]>(page, `/roles/${role.id}/matches`)) {
      if (match.human_selected) people.add(match.employee_knowledge_item_id);
    }
  }
  return people;
}

// Build the pack from the Readiness screen's panel, wait for its operation,
// then download it with the panel's button.
async function buildAndDownload(page: Page, tenderId: string): Promise<Built> {
  await page.goto(`/tenders/${tenderId}/readiness`);
  const panel = page.locator("section", {
    has: page.getByRole("heading", { name: "Submission pack" }),
  });
  const requested = page.waitForResponse(
    (resp) =>
      resp.request().method() === "POST" &&
      new URL(resp.url()).pathname.endsWith(`/tenders/${tenderId}/submission-pack`),
    { timeout: 30_000 },
  );
  await panel.getByRole("button", { name: "Build the submission pack" }).click();
  const answer = await requested;
  expect(answer.status(), `POST submission-pack answered ${answer.status()}`).toBe(202);
  const operationId = ((await answer.json()) as Operation).operation_id as string;
  await expect
    .poll(async () => (await apiGet<Operation>(page, `/operations/${operationId}`)).status, {
      timeout: 120_000,
      intervals: [1_000],
      message: "the pack's build ended",
    })
    .toMatch(/^(succeeded|failed)$/);
  const ended = await apiGet<Operation>(page, `/operations/${operationId}`);
  expect([ended.status, ended.error_code ?? null], "the build succeeded").toEqual([
    "succeeded",
    null,
  ]);

  const download = panel.getByRole("button", { name: "Download the submission pack" });
  await expect(download).toBeEnabled({ timeout: 30_000 });
  const downloading = page.waitForEvent("download");
  await download.click();
  const saved = await downloading;
  const zip = await readFile(await saved.path());
  const pack = await apiGet<Pack>(page, `/tenders/${tenderId}/submission-pack`);
  // The file downloaded is the pack GET describes.
  expect([zip.length, sha256(zip)], "the download is the pack GET describes").toEqual([
    pack.file_size_bytes,
    pack.sha256,
  ]);
  return { pack, filename: saved.suggestedFilename(), entries: readStoredZip(zip) };
}

function aboutText(built: Built): string {
  const about = built.entries.get("internal-about-this-pack.txt");
  expect(about, "the pack has its about file").toBeDefined();
  return (about as Buffer).toString("utf8");
}

test("submission pack (PR 61): built before and after the sign-off, and downloaded", async ({
  page,
}) => {
  test.setTimeout((LIVE_PROVIDER ? 150 : 60) * 60_000);

  // Register: a fresh organization, its admin signed in.
  await page.goto("/login");
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.getByLabel("Email").fill(`e2e-pack-${uniqueSuffix()}@example.com`);
  await page.getByLabel("Password").fill(TEST_USER_PHRASE);
  await page.getByLabel("Organization name").fill(`E2E Pack Org ${uniqueSuffix()}`);
  await page.getByLabel("Your display name").fill(DISPLAY_NAME);
  await page.locator("form").getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveURL("/");

  await importAndVerifyResumes(page);

  // A bid with tender A's documents, as the golden path uploads them.
  const tenderName = `E2E Submission Pack ${uniqueSuffix()}`;
  await page.goto("/tenders/new");
  await page.getByLabel("Name", { exact: true }).fill(tenderName);
  await page.getByRole("button", { name: "Create bid" }).click();
  await expect(page).toHaveURL("/");
  await page.getByRole("link", { name: tenderName }).click();
  await expect(page).toHaveURL(/\/tenders\/[0-9a-f-]{36}$/);
  const tenderId = page.url().split("/tenders/")[1];

  // Home has a file input of its own now, and the URL changes before
  // Home leaves the page: wait for the bid page before taking its input.
  await expect(page.getByRole("heading", { name: "Upload and processing status" })).toBeVisible();
  const fileInput = page.locator('input[type="file"]').first();
  for (const [i, filename] of TENDER_DOCS.entries()) {
    await fileInput.setInputFiles(path.resolve(SYNTHETIC_DIR, filename));
    await expect(page.locator("table").first().locator("tbody tr")).toHaveCount(i + 1, {
      timeout: 30_000,
    });
  }
  await expect
    .poll(
      async () => {
        await page.reload();
        await page.waitForLoadState("networkidle");
        const statuses = await page
          .locator("table")
          .first()
          .locator("tbody tr td:nth-child(3)")
          .allTextContents();
        return { count: statuses.length, allParsed: statuses.every((s) => s === "parsed") };
      },
      { timeout: 300_000, intervals: [2_000], message: "every document parsed" },
    )
    .toEqual({ count: TENDER_DOCS.length, allParsed: true });

  const runCreated = page.waitForResponse(
    (resp) =>
      resp.request().method() === "POST" &&
      new URL(resp.url()).pathname.endsWith(`/tenders/${tenderId}/workflow-runs`),
    { timeout: 30_000 },
  );
  await page.getByRole("button", { name: "Start processing" }).click();
  const runResponse = await runCreated;
  expect(runResponse.ok(), `POST workflow-runs answered ${runResponse.status()}`).toBe(true);

  // 1. The bid reaches its pending sign-off, each role's first candidate
  // selected on the way.
  await waitForGate(
    page,
    tenderId,
    "requirement_review",
    "requirements",
    "Requirement review gate",
  );
  await approveGate(gatePanel(page, "Requirement review gate"));
  await waitForGate(page, tenderId, "compliance_review", "compliance", "Compliance review gate");
  await approveGate(gatePanel(page, "Compliance review gate"));
  await waitForGate(page, tenderId, "resource_selection", "team", "Resource selection gate");
  await selectFirstCandidates(page);
  await approveGate(gatePanel(page, "Resource selection gate"));
  await waitForGate(
    page,
    tenderId,
    "commercial_approval",
    "commercial",
    "Commercial approval gate",
  );
  await approveGate(gatePanel(page, "Commercial approval gate"));
  // On the fake provider, once a candidate is selected, Proposed Team is
  // drafted, and the fake drafter's own uncited sentence there ("We have
  // delivered comparable engagements.") is a critical unsupported claim; the
  // red team also leaves a major qualification gap open on tender A. So the
  // Final check opens before the sign-off (waitForGate fails at once on a
  // run waiting at another review). It is approved as it stands; the
  // sign-off below then waives the blockers left.
  await waitForGate(page, tenderId, "finding_resolution", "redteam", "Finding resolution gate");
  await approveGate(gatePanel(page, "Finding resolution gate"));
  await waitForGate(page, tenderId, "final_readiness", "readiness", "Final readiness gate");
  const people = await selectedPeople(page, tenderId);
  expect(people.size, "someone is selected, so the pack has a résumé").toBeGreaterThan(0);

  // 2 and 3. Built before the sign-off: the name says so, and so does the
  // about file; the entries are the six generated files, a résumé per
  // selected person and both pricing workbooks.
  const before = await buildAndDownload(page, tenderId);
  expect(before.pack.state).toBe("not_signed_off");
  expect(before.filename, "the download's name says not signed off").toMatch(
    new RegExp(`-submission-pack-not-signed-off-${istDate(before.pack.built_at)}\\.zip$`),
  );
  const names = [...before.entries.keys()];
  expect(names.slice(0, GENERATED.length), "the six generated files, first").toEqual(GENERATED);
  const resumes = names.filter((n) => n.startsWith("resumes/"));
  expect(resumes.length, "a résumé for each selected person").toBe(people.size);
  for (const name of resumes) expect(name).toMatch(/^resumes\/\d{2}-[a-z0-9-]+\.docx$/);
  const pricing = names.filter((n) => n.startsWith("pricing/"));
  expect(
    pricing.map((n) => n.slice(0, "pricing/01-".length)),
    "both pricing workbooks",
  ).toEqual(["pricing/01-", "pricing/02-"]);
  const aboutBefore = aboutText(before);
  expect(aboutBefore.split("\n")[0]).toBe(FIRST_LINE);
  expect(aboutBefore).toContain("NOT SIGNED OFF");

  // 4. The sign-off approved, waiving with a reason if the bid is not ready
  // (the waive box shows only then).
  await waitForGate(page, tenderId, "final_readiness", "readiness", "Final readiness gate");
  const signOff = gatePanel(page, "Final readiness gate");
  const waiveBox = signOff.getByLabel("Waive outstanding blockers");
  if (await waiveBox.isVisible()) {
    await waiveBox.check();
    await signOff.getByLabel("Reason for the waiver (required to approve)").fill(WAIVER);
  }
  await approveGate(signOff);
  await expect
    .poll(async () => (await apiGet<BidItem>(page, `/tenders/${tenderId}`)).outcome?.kind ?? null, {
      timeout: 120_000,
      intervals: [2_000],
      message: "the bid reads signed off",
    })
    .toBe("signed_off");

  // 5. Built again: signed off, unchanged since, and no state in the name.
  const after = await buildAndDownload(page, tenderId);
  expect([after.pack.state, after.pack.changed_files, after.pack.up_to_date]).toEqual([
    "signed_off",
    [],
    true,
  ]);
  expect(after.filename, "a signed-off pack's name has no state").toMatch(
    new RegExp(`-submission-pack-${istDate(after.pack.built_at)}\\.zip$`),
  );
  expect(after.filename).not.toContain("signed-off");
  const aboutAfter = aboutText(after);
  expect(aboutAfter).toMatch(/Signed off on .+\. Nothing in this pack has changed since\./);
  expect(aboutAfter).not.toContain(WAIVER);

  // 6. The zip itself: each generated document is a zip of its own, each
  // pricing entry is its uploaded workbook byte for byte, and every entry is
  // the manifest GET serves.
  for (const [name, data] of after.entries) {
    if (name.endsWith(".docx") || name.endsWith(".xlsx")) {
      expect(data.subarray(0, 2).toString("latin1"), `${name} starts PK`).toBe("PK");
    }
  }
  const uploaded = await Promise.all(
    PRICING_FILES.map(async (f) => sha256(await readFile(path.resolve(SYNTHETIC_DIR, f)))),
  );
  const packed = [...after.entries]
    .filter(([name]) => name.startsWith("pricing/"))
    .map(([, data]) => sha256(data));
  expect(packed.sort(), "each pricing entry is its uploaded workbook").toEqual(uploaded.sort());
  expect(
    [...after.entries].map(([name, data]) => ({
      path: name,
      bytes: data.length,
      sha256: sha256(data),
    })),
    "the zip's entries are the manifest GET serves",
  ).toEqual(after.pack.entries);
});
