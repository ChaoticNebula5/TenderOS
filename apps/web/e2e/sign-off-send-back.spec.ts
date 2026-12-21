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

// PR 60 (B10's rest): the sign-off sent back to a step, through the product's
// own screens on the fake stack. The sign-off asks for changes at
// Requirements with a note: extraction runs again with it, the Requirements
// review reopens and says who sent the sign-off back and why, then
// Compliance and Team run again and reopen. Pricing reads no requirements,
// so it does not run again and its first approval stands. Drafting, the red
// team and readiness run, the sign-off reopens as send-back 1, and its
// approval (waiving with a reason if the bid is not ready) signs the bid off.
//
// golden-path.spec.ts and send-back.spec.ts are unchanged. The helpers below
// are copies of send-back.spec.ts's own (gatePanel, approveGate, apiGet,
// runState, waitForGate): neither file exports them.
//
// No résumés are imported, as in send-back.spec.ts: with an empty talent
// pool, talent analysis scores nothing and completes, so Team still opens.
// On the fake provider the red team leaves no critical finding on tender A,
// so the Final check does not open on either pass.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SYNTHETIC_DIR = path.resolve(__dirname, "../../../data/synthetic/tender_a");
// Already an audited value in .secrets.baseline (golden-path.spec.ts's).
const TEST_USER_PHRASE = "correct horse battery staple 1";
const DISPLAY_NAME = "E2E Person";
const NOTE = "Read the amendment's new insurance requirement as mandatory.";
const WAIVER = "Signed off for the E2E run with its known blockers.";
const SENT_BACK_BY = `The sign-off was sent back to Requirements by ${DISPLAY_NAME} with this note:`;

const LIVE_PROVIDER = isLiveProviderRun(process.env);
const GATE_WAIT_LIMITS = runWaitLimits(LIVE_PROVIDER);

type WorkflowRunRow = RunRow & { send_back_count?: number };
type GateDetail = GateRow & {
  gate_id: string;
  decision_payload: {
    decision?: string;
    notes?: string | null;
    send_back_to?: string;
    send_back_number?: number;
  } | null;
  send_back_number?: number | null;
  reopened_from_gate_id?: string | null;
};
type BidItem = {
  phase: { number: number };
  outcome: { kind: string } | null;
  run: { send_back_count: number } | null;
};
type HistoryPage = { entries: { counts: Record<string, number> }[] };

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

// The run's gates of one type, and the pending one, which must be the
// redo's reopening of it: send-back 1, from the sign-off sent back.
function reopenedOf(gates: GateDetail[], gateType: string, signOffId: string): GateDetail {
  const ofType = gates.filter((g) => g.gate_type === gateType);
  expect(
    ofType.map((g) => g.status).sort(),
    `${gateType}: the first approval and the reopened review`,
  ).toEqual(["approved", "pending"]);
  const reopened = ofType.find((g) => g.status === "pending") as GateDetail;
  expect(reopened.send_back_number, `${gateType} reopens as send-back 1`).toBe(1);
  expect(reopened.reopened_from_gate_id, `${gateType} names the sign-off`).toBe(signOffId);
  return reopened;
}

// The task keys of one type, each as [is the redo's own, status].
function tasksOf(tasks: TaskRow[], taskType: string): [boolean, string][] {
  return tasks
    .filter((t) => t.task_key.startsWith(`${taskType}:`))
    .map((t): [boolean, string] => [t.task_key.endsWith(":send-back-1"), t.status])
    .sort();
}

// A reopened review's panel says the sign-off was sent back, by whom, and
// the note, read from the sign-off itself.
async function expectSentBackNote(panel: Locator): Promise<void> {
  await expect(panel.getByText(SENT_BACK_BY)).toBeVisible({ timeout: 15_000 });
  await expect(panel.getByText(NOTE, { exact: false })).toBeVisible();
}

test("sign-off send-back (PR 60): sent back to Requirements, the cascade reopens and signs off", async ({
  page,
}) => {
  test.setTimeout((LIVE_PROVIDER ? 150 : 60) * 60_000);

  // Register: a fresh organization, its admin signed in.
  await page.goto("/login");
  await page.getByRole("button", { name: "Create organization" }).click();
  await page.getByLabel("Email").fill(`e2e-sosb-${uniqueSuffix()}@example.com`);
  await page.getByLabel("Password").fill(TEST_USER_PHRASE);
  await page.getByLabel("Organization name").fill(`E2E Sign-off Org ${uniqueSuffix()}`);
  await page.getByLabel("Your display name").fill(DISPLAY_NAME);
  await page.locator("form").getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveURL("/");

  // A bid with tender A's documents, as the golden path uploads them.
  const tenderName = `E2E Sign-off Send-back ${uniqueSuffix()}`;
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

  // 1. The first pass: every review approved as it stands, to sign-off.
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
  await approveGate(gatePanel(page, "Resource selection gate"));
  await waitForGate(
    page,
    tenderId,
    "commercial_approval",
    "commercial",
    "Commercial approval gate",
  );
  await approveGate(gatePanel(page, "Commercial approval gate"));
  await waitForGate(page, tenderId, "final_readiness", "readiness", "Final readiness gate");

  const atSignOff = await runState(page, tenderId);
  const [firstPricing] = atSignOff.gates.filter((g) => g.gate_type === "commercial_approval");
  expect(firstPricing.status, "Pricing was approved on the first pass").toBe("approved");

  // 2. Request changes on the sign-off, picking Requirements, with a note.
  const signOffPanel = gatePanel(page, "Final readiness gate");
  const steps = signOffPanel.getByRole("group", { name: "Send the bid back to" });
  await expect(steps).toBeVisible();
  await steps.getByRole("radio", { name: "Requirements" }).check();
  await expect(signOffPanel.getByText(/Request changes needs a step and a note\./)).toBeVisible();
  await signOffPanel.getByLabel("Notes (optional)").fill(NOTE);
  const decided = page.waitForResponse(
    (resp) =>
      resp.request().method() === "POST" &&
      /\/gates\/[0-9a-f-]{36}\/decision$/.test(new URL(resp.url()).pathname),
    { timeout: 30_000 },
  );
  await signOffPanel.getByRole("button", { name: "Request changes" }).click();
  const decision = await decided;
  expect(decision.ok(), `the sign-off's send-back answered ${decision.status()}`).toBe(true);
  const sentBack = (await decision.json()) as GateDetail;
  expect(sentBack.status, "the sign-off sent back reads changes requested").toBe(
    "changes_requested",
  );
  expect(sentBack.decision_payload?.notes, "the send-back keeps the note").toBe(NOTE);
  expect(sentBack.decision_payload?.send_back_to, "it names the step picked").toBe("requirements");
  expect(sentBack.decision_payload?.send_back_number, "it is send-back 1").toBe(1);

  // 3 and 4. Extraction runs again; the Requirements review reopens, says
  // who sent the sign-off back and why, and is approved.
  await waitForGate(
    page,
    tenderId,
    "requirement_review",
    "requirements",
    "Requirement review gate",
  );
  const afterExtraction = await runState(page, tenderId);
  reopenedOf(afterExtraction.gates, "requirement_review", sentBack.gate_id);
  expect(
    tasksOf(afterExtraction.tasks, "requirement_extraction"),
    "extraction ran again as the redo's own task",
  ).toEqual([
    [false, "completed"],
    [true, "completed"],
  ]);
  const requirementPanel = gatePanel(page, "Requirement review gate");
  await expectSentBackNote(requirementPanel);
  await approveGate(requirementPanel);

  // 5. Compliance and Team run again and reopen; each is approved.
  await waitForGate(page, tenderId, "compliance_review", "compliance", "Compliance review gate");
  reopenedOf((await runState(page, tenderId)).gates, "compliance_review", sentBack.gate_id);
  const compliancePanel = gatePanel(page, "Compliance review gate");
  await expectSentBackNote(compliancePanel);
  await approveGate(compliancePanel);

  await waitForGate(page, tenderId, "resource_selection", "team", "Resource selection gate");
  reopenedOf((await runState(page, tenderId)).gates, "resource_selection", sentBack.gate_id);
  const teamPanel = gatePanel(page, "Resource selection gate");
  await expectSentBackNote(teamPanel);
  await approveGate(teamPanel);

  // 6 and 7. Pricing does not reopen (waitForGate fails at once on a run
  // waiting at another review); drafting, the red team and readiness run,
  // and the sign-off reopens as send-back 1.
  await waitForGate(page, tenderId, "final_readiness", "readiness", "Final readiness gate");
  const atReopenedSignOff = await runState(page, tenderId);
  const pricing = atReopenedSignOff.gates.filter((g) => g.gate_type === "commercial_approval");
  expect(
    pricing.map((g) => [g.gate_id, g.status]),
    "Pricing's first approval stands, and it was not reopened",
  ).toEqual([[firstPricing.gate_id, "approved"]]);
  expect(
    tasksOf(atReopenedSignOff.tasks, "compliance_analysis"),
    "compliance ran again as the redo's own task",
  ).toEqual([
    [false, "completed"],
    [true, "completed"],
  ]);
  expect(
    tasksOf(atReopenedSignOff.tasks, "talent_analysis"),
    "talent ran again as the redo's own task",
  ).toEqual([
    [false, "completed"],
    [true, "completed"],
  ]);
  expect(
    tasksOf(atReopenedSignOff.tasks, "commercial_validation").filter(([redo]) => redo),
    "commercial validation did not run again",
  ).toEqual([]);
  const signOffs = atReopenedSignOff.gates.filter((g) => g.gate_type === "final_readiness");
  expect(
    signOffs.map((g) => g.status).sort(),
    "the run holds the sign-off sent back and the reopened one",
  ).toEqual(["changes_requested", "pending"]);
  const reopenedSignOff = signOffs.find((g) => g.status === "pending") as GateDetail;
  expect(reopenedSignOff.send_back_number, "the reopened sign-off is send-back 1").toBe(1);
  expect(reopenedSignOff.reopened_from_gate_id, "it names the sign-off sent back").toBe(
    sentBack.gate_id,
  );
  expect(atReopenedSignOff.run.send_back_count, "the run counts one send-back").toBe(1);

  // The reopened sign-off is approved, waiving with a reason if the bid is
  // not ready (the waive box shows only then).
  const reopenedPanel = gatePanel(page, "Final readiness gate");
  const waiveBox = reopenedPanel.getByLabel("Waive outstanding blockers");
  if (await waiveBox.isVisible()) {
    await waiveBox.check();
    await reopenedPanel.getByLabel("Reason for the waiver (required to approve)").fill(WAIVER);
  }
  await approveGate(reopenedPanel);

  // 8. The bid reads signed off, and its history shows the send-back.
  await expect
    .poll(async () => (await apiGet<BidItem>(page, `/tenders/${tenderId}`)).outcome?.kind ?? null, {
      timeout: 120_000,
      intervals: [2_000],
      message: "the bid reads signed off",
    })
    .toBe("signed_off");
  const bid = await apiGet<BidItem>(page, `/tenders/${tenderId}`);
  expect(bid.phase.number, "a signed-off bid is in phase 3").toBe(3);
  expect(bid.run?.send_back_count, "one send-back on the run").toBe(1);
  const history = await apiGet<HistoryPage>(page, `/tenders/${tenderId}/history`);
  const sentBackCount = history.entries.reduce(
    (sum, entry) => sum + (entry.counts["review_sent_back"] ?? 0),
    0,
  );
  expect(sentBackCount, "the history shows the sign-off sent back once").toBe(1);
});
