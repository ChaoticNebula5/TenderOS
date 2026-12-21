import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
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

// PR 59 (B10): a review sent back for changes, through the product's own
// screens on the fake stack. One Compliance send-back with a note: the
// compliance step runs again as its own task, the reopened Compliance review
// says it was sent back and shows who sent it and the note, it is approved,
// and the run goes on through Team and Pricing to sign-off.
//
// golden-path.spec.ts is unchanged (decision 0141). The few helpers below
// are copies of its own (gatePanel, approveGate, apiGet, waitForGate), kept
// short: that file's helpers are not exported, and changing it to export
// them would be a change to the golden path.
//
// No résumés are imported: with an empty talent pool, talent analysis scores
// nothing and completes (orchestration/nodes/talent.py, "0 roles or 0
// candidates is a legitimate empty case"), so the Team review still opens.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SYNTHETIC_DIR = path.resolve(__dirname, "../../../data/synthetic/tender_a");
// Already an audited value in .secrets.baseline (golden-path.spec.ts's).
const TEST_USER_PHRASE = "correct horse battery staple 1";
const DISPLAY_NAME = "E2E Person";
const NOTE = "Check the insurance and certification evidence again.";

const LIVE_PROVIDER = isLiveProviderRun(process.env);
const GATE_WAIT_LIMITS = runWaitLimits(LIVE_PROVIDER);

type WorkflowRunRow = RunRow & { send_back_count?: number };
type GateDetail = GateRow & {
  gate_id: string;
  decision_payload: { decision?: string; notes?: string | null } | null;
  send_back_number?: number | null;
  reopened_from_gate_id?: string | null;
};

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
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

async function runState(page: Page, tenderId: string) {
  const run = newestRun(await apiGet<WorkflowRunRow[]>(page, `/tenders/${tenderId}/workflow-runs`));
  expect(run, "the bid has a run").not.toBeNull();
  const runId = (run as WorkflowRunRow).id;
  const gates = await apiGet<GateDetail[]>(page, `/workflow-runs/${runId}/gates`);
  const tasks = await apiGet<TaskRow[]>(page, `/workflow-runs/${runId}/tasks`);
  return { run: run as WorkflowRunRow, gates, tasks };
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

test("send-back (PR 59): a Compliance review sent back with a note runs again and reopens", async ({
  page,
}) => {
  test.setTimeout((LIVE_PROVIDER ? 120 : 45) * 60_000);

  // Register: a fresh organization, its admin signed in.
  await page.goto("/login");
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.getByLabel("Email").fill(`e2e-sb-${uniqueSuffix()}@example.com`);
  await page.getByLabel("Password").fill(TEST_USER_PHRASE);
  await page.getByLabel("Organization name").fill(`E2E Send-back Org ${uniqueSuffix()}`);
  await page.getByLabel("Your display name").fill(DISPLAY_NAME);
  await page.locator("form").getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveURL("/");

  // A bid with tender A's documents, as the golden path uploads them.
  const tenderName = `E2E Send-back ${uniqueSuffix()}`;
  await page.goto("/tenders/new");
  await page.getByLabel("Name", { exact: true }).fill(tenderName);
  await page.getByRole("button", { name: "Create bid" }).click();
  await expect(page).toHaveURL("/");
  await page.getByRole("link", { name: tenderName }).click();
  await expect(page).toHaveURL(/\/tenders\/[0-9a-f-]{36}$/);
  const tenderId = page.url().split("/tenders/")[1];

  const tenderDocs = [
    "rfp.pdf",
    "amendment_1.pdf",
    "technical_annexure.docx",
    "pricing_schedule_1.xlsx",
    "pricing_schedule_2.xlsx",
  ];
  // Home has a file input of its own now, and the URL changes before
  // Home leaves the page: wait for the bid page before taking its input.
  await expect(page.getByRole("heading", { name: "Upload and processing status" })).toBeVisible();
  const fileInput = page.locator('input[type="file"]').first();
  for (const [i, filename] of tenderDocs.entries()) {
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
    .toEqual({ count: tenderDocs.length, allParsed: true });

  // Start the run; wait for the server's answer before navigating away.
  const runCreated = page.waitForResponse(
    (resp) =>
      resp.request().method() === "POST" &&
      new URL(resp.url()).pathname.endsWith(`/tenders/${tenderId}/workflow-runs`),
    { timeout: 30_000 },
  );
  await page.getByRole("button", { name: "Start processing" }).click();
  const runResponse = await runCreated;
  expect(runResponse.ok(), `POST workflow-runs answered ${runResponse.status()}`).toBe(true);

  // The requirement review, approved as it stands.
  await waitForGate(
    page,
    tenderId,
    "requirement_review",
    "requirements",
    "Requirement review gate",
  );
  await approveGate(gatePanel(page, "Requirement review gate"));

  // The Compliance review: sent back with a note.
  await waitForGate(page, tenderId, "compliance_review", "compliance", "Compliance review gate");
  const firstCompliance = gatePanel(page, "Compliance review gate");
  await expect(
    firstCompliance.getByText(/Request changes sends this review back to be done again/),
  ).toBeVisible();
  await firstCompliance.getByLabel("Notes (optional)").fill(NOTE);
  const decided = page.waitForResponse(
    (resp) =>
      resp.request().method() === "POST" &&
      /\/gates\/[0-9a-f-]{36}\/decision$/.test(new URL(resp.url()).pathname),
    { timeout: 30_000 },
  );
  await firstCompliance.getByRole("button", { name: "Request changes" }).click();
  const decision = await decided;
  expect(decision.ok(), `the send-back answered ${decision.status()}`).toBe(true);
  const sentBack = (await decision.json()) as GateDetail;
  expect(sentBack.status, "the review sent back reads changes requested").toBe("changes_requested");
  expect(sentBack.decision_payload?.notes, "the send-back keeps the note").toBe(NOTE);

  // The compliance step runs again, and the review opens again.
  await waitForGate(page, tenderId, "compliance_review", "compliance", "Compliance review gate");
  const afterRerun = await runState(page, tenderId);
  const complianceGates = afterRerun.gates.filter((g) => g.gate_type === "compliance_review");
  expect(
    complianceGates.map((g) => g.status).sort(),
    "the run holds the review sent back and the reopened one",
  ).toEqual(["changes_requested", "pending"]);
  const reopened = complianceGates.find((g) => g.status === "pending") as GateDetail;
  expect(reopened.send_back_number, "the reopened review is send-back 1").toBe(1);
  expect(reopened.reopened_from_gate_id, "it names the review sent back").toBe(sentBack.gate_id);
  const complianceTasks = afterRerun.tasks.filter((t) =>
    t.task_key.startsWith("compliance_analysis:"),
  );
  expect(
    complianceTasks.map((t) => [t.task_key.endsWith(":send-back-1"), t.status]).sort(),
    "the first pass and the send-back are two tasks, both completed",
  ).toEqual([
    [false, "completed"],
    [true, "completed"],
  ]);
  expect(afterRerun.run.send_back_count, "the run counts one send-back").toBe(1);

  const reopenedPanel = gatePanel(page, "Compliance review gate");
  await expect(
    reopenedPanel.getByText("Sent back for changes and opened again (send-back 1)."),
  ).toBeVisible();
  const sentBackBy = reopenedPanel.getByText(`Sent back by ${DISPLAY_NAME} with this note:`);
  await expect(sentBackBy).toBeVisible({ timeout: 15_000 });
  await expect(reopenedPanel.getByText(NOTE, { exact: false })).toBeVisible();

  // Approved; Team and Pricing follow as on a run with no send-back.
  await approveGate(reopenedPanel);
  await waitForGate(page, tenderId, "resource_selection", "team", "Resource selection gate");
  await approveGate(gatePanel(page, "Resource selection gate"));
  await waitForGate(
    page,
    tenderId,
    "commercial_approval",
    "commercial",
    "Commercial approval gate",
  );
  await approveGate(gatePanel(page, "Commercial approval gate"));

  // The run goes on to sign-off. The fake red team leaves no critical
  // finding open on this bid, so the Final check does not open
  // (route_after_red_team goes straight to readiness), as on a run with no
  // send-back.
  await waitForGate(page, tenderId, "final_readiness", "readiness", "Final readiness gate");
  const atSignOff = await runState(page, tenderId);
  expect(
    atSignOff.gates.filter((g) => g.status === "pending").map((g) => g.gate_type),
    "the only open review is sign-off",
  ).toEqual(["final_readiness"]);
  expect(atSignOff.run.send_back_count, "still one send-back").toBe(1);
});
