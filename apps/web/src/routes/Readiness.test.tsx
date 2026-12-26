import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import type {
  FinalReadinessGateResponse,
  ReadinessReportResponse,
  WorkflowRunResponse,
} from "../api/client";
import { ApiError } from "../api/client";
import { StandInAuthProvider } from "../auth/StandInAuthProvider";
import { TenderLayout } from "../shell/TenderLayout";
import { Readiness } from "./Readiness";

// Restyle batch 5. Pins the readiness contract: a stored report (GET on
// mount) never shows a <strong> or the word "Ready"; only a report
// generated in this visit shows the verdict <strong>, text exactly
// "Ready"/"Not ready" (full-flow.spec.ts:1451-1452); the "Blockers" <h2>'s
// following-sibling <ul> holds each message (:1454-1456, :1479). Fake data.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    getReadiness: vi.fn(),
    generateReadiness: vi.fn(),
    listWorkflowRuns: vi.fn(),
    listGates: vi.fn(),
    decideGate: vi.fn(),
  };
});

const getReadiness = vi.mocked(apiClient.getReadiness);
const generateReadiness = vi.mocked(apiClient.generateReadiness);
const listWorkflowRuns = vi.mocked(apiClient.listWorkflowRuns);
const listGates = vi.mocked(apiClient.listGates);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// PR 55: the server's sentence and title for the D6 finding, as the routes
// send them (domain/readiness_wording.py). The page shows both as they are.
const D6 =
  "Open problem: a deselected knowledge item that is still used. Resolve it on the Final check page.";
const D6_TITLE = "Critical problem open in the proposal";

function report(overrides: Partial<ReadinessReportResponse> = {}): ReadinessReportResponse {
  return {
    id: "rep-1",
    tender_id: "t1",
    tender_state_version: 8,
    counts: {
      requirements_total: 2,
      critical_major_redteam_findings: 0,
      some_new_count: 4,
    } as unknown as ReadinessReportResponse["counts"],
    blockers: [],
    ready: true,
    generated_at: "2026-10-11T16:29:26Z",
    final_check_current: true,
    ...overrides,
  };
}

function run(status: string): WorkflowRunResponse {
  return {
    id: "run-1",
    tender_id: "t1",
    langgraph_thread_id: "th",
    status,
    plan_version: 1,
    prompt_bundle_version: "v1",
    started_at: null,
    completed_at: null,
    created_at: "2026-01-01T00:00:00Z",
  };
}

function gate(): FinalReadinessGateResponse {
  return {
    gate_id: "g1",
    workflow_run_id: "run-1",
    gate_type: "final_readiness",
    status: "pending",
    allowed_decisions: ["approve", "reject", "request_changes"],
    targets: [],
    decision_payload: null,
    decided_by: null,
    requested_at: "2026-01-01T00:00:00Z",
    decided_at: null,
    summary: { ready: true, blockers: [], counts: null, degraded_stages: [] },
  };
}

function renderScreen() {
  return render(
    <MemoryRouter initialEntries={["/tenders/t1/readiness"]}>
      <StandInAuthProvider>
        <Routes>
          <Route path="/tenders/:tenderId" element={<TenderLayout />}>
            <Route path="readiness" element={<Readiness />} />
          </Route>
        </Routes>
      </StandInAuthProvider>
    </MemoryRouter>,
  );
}

describe("Readiness (restyle batch 5)", () => {
  it("shows a stored 'Ready' report with no <strong> and never the word 'Ready'", async () => {
    getReadiness.mockResolvedValue(report({ ready: true }));
    listWorkflowRuns.mockResolvedValue([]);
    const { container } = renderScreen();

    expect(await screen.findByText(/Last stored report: state version 8/)).toBeInTheDocument();
    expect(
      screen.getByText(
        /no blockers at that version\. Generate a report to check the current state\./,
      ),
    ).toBeInTheDocument();
    expect(container.querySelectorAll("strong")).toHaveLength(0);
    expect(container.querySelector("main")!.textContent).not.toMatch(/\bReady\b/);
  });

  it("shows exactly one <strong> verdict only after Generate, with the exact text (full-flow.spec.ts:1451-1452)", async () => {
    const user = userEvent.setup();
    getReadiness.mockResolvedValue(report({ ready: true }));
    generateReadiness.mockResolvedValue(
      report({
        ready: false,
        tender_state_version: 13,
        blockers: [
          {
            category: "critical_redteam_finding",
            target_type: "redteam_finding",
            target_id: "f1",
            message: D6,
          },
        ],
      }),
    );
    listWorkflowRuns.mockResolvedValue([]);
    const { container } = renderScreen();

    await screen.findByText(/Last stored report/);
    await user.click(screen.getByRole("button", { name: "Generate readiness report" }));
    await waitFor(() => expect(container.querySelectorAll("strong")).toHaveLength(1));
    expect(container.querySelector("strong")!.textContent).toBe("Not ready");
    expect(container.querySelector("strong")!.parentElement).toHaveClass(
      "readiness__verdict-line--failed",
    );
    expect(screen.getByText(/Report for state version 13, generated/)).toBeInTheDocument();
    expect(screen.queryByText(/Last stored report/)).toBeNull();
  });

  it("a generated ready report reads exactly 'Ready'", async () => {
    const user = userEvent.setup();
    getReadiness.mockRejectedValue(new ApiError(404, "none"));
    generateReadiness.mockResolvedValue(report({ ready: true, tender_state_version: 13 }));
    listWorkflowRuns.mockResolvedValue([]);
    const { container } = renderScreen();

    expect(await screen.findByText("No readiness report yet")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Generate readiness report" }));
    await waitFor(() => expect(container.querySelector("strong")?.textContent).toBe("Ready"));
  });

  it("keeps the blockers <ul> the 'Blockers' <h2>'s following sibling, each li holding the message (full-flow.spec.ts:1454-1456, :1479)", async () => {
    getReadiness.mockResolvedValue(
      report({
        ready: false,
        blockers: [
          {
            category: "critical_redteam_finding",
            target_type: "redteam_finding",
            target_id: "f1",
            message: D6,
          },
        ],
      }),
    );
    listWorkflowRuns.mockResolvedValue([]);
    const { container } = renderScreen();

    const h2 = await screen.findByRole("heading", { name: "Blockers" });
    let sibling = h2.nextElementSibling;
    while (sibling && sibling.tagName !== "UL") sibling = sibling.nextElementSibling;
    expect(sibling).not.toBeNull();
    expect(sibling!.parentElement).toBe(h2.parentElement);
    const items = Array.from(sibling!.querySelectorAll(":scope > li")).map(
      (li) => li.textContent ?? "",
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toContain(D6);
    expect(container.querySelectorAll("table")).toHaveLength(0);
  });

  // Polish pass (P7): identical blockers become one <li> with a count, the
  // sentence verbatim (:1464 looks for it inside an <li>; :1459 needs at
  // least one). PR 55: the title is the response's, shown as it is; the page
  // has no label of its own, so a blocker sent without a title shows none.
  it("groups identical blockers into one li with a count, each under the response's title", async () => {
    const d6 = (id: string) => ({
      category: "critical_redteam_finding",
      target_type: "redteam_finding",
      target_id: id,
      title: D6_TITLE,
      message: D6,
    });
    getReadiness.mockResolvedValue(
      report({
        ready: false,
        blockers: [
          d6("f1"),
          d6("f2"),
          d6("f3"),
          {
            category: "role_with_no_selected_candidate",
            target_type: "role_requirement",
            target_id: "r1",
            title: "A title only the response knows",
            message: "Nobody is selected for 'Quality Lead'.",
          },
          {
            category: "some_new_category",
            target_type: "x",
            target_id: "x1",
            message: "Something new.",
          },
        ],
      }),
    );
    listWorkflowRuns.mockResolvedValue([]);
    const { container } = renderScreen();

    const h2 = await screen.findByRole("heading", { name: "Blockers" });
    let ul = h2.nextElementSibling;
    while (ul && ul.tagName !== "UL") ul = ul.nextElementSibling;
    const items = Array.from(ul!.querySelectorAll(":scope > li")).map((li) => li.textContent ?? "");
    expect(items).toEqual([
      `${D6_TITLE} ${D6} (3 blockers)`,
      "A title only the response knows Nobody is selected for 'Quality Lead'.",
      // No title sent: the sentence alone, and no word made from the category.
      "Something new.",
    ]);
    expect(items.filter((t) => t.includes(D6))).toHaveLength(1);
    expect(container.textContent).not.toMatch(/some new category/i);
    // The count never splits across lines; the space before it is outside it.
    const count = ul!.querySelector(".readiness__blocker-count")!;
    expect(count.textContent).toBe("(3 blockers)");
    // The stored line still counts every blocker, not every line.
    expect(container.textContent).toMatch(/5 blockers at that version/);
  });

  // PR 55: who decided and who added the file, as the response's own lines.
  it("shows the response's who-and-when lines under the sentence, and does not group across them", async () => {
    const notMet = (id: string, code: string, decidedLine: string) => ({
      category: "mandatory_requirement_not_met",
      target_type: "requirement",
      target_id: id,
      title: "Mandatory requirement marked Not met",
      message: `${code} is mandatory and marked Not met.`,
      decided_line: decidedLine,
    });
    const unread = (id: string, addedLine: string) => ({
      category: "document_not_parsed",
      target_type: "document",
      target_id: id,
      title: "Document not read",
      message: "'rates.xlsx' could not be read.",
      added_line: addedLine,
    });
    getReadiness.mockResolvedValue(
      report({
        ready: false,
        blockers: [
          notMet("r1", "ELIG-001", "Decided by Asha Rao on 3 Dec 2026, 14:05 IST."),
          // The same sentence twice, added by two people: two lines, so
          // neither person's line is hidden behind the other's.
          unread("d1", "Added by Asha Rao on 2 Dec 2026, 09:10 IST."),
          unread("d2", "Added by Ravi Menon on 2 Dec 2026, 09:40 IST."),
        ],
      }),
    );
    listWorkflowRuns.mockResolvedValue([]);
    const { container } = renderScreen();

    const h2 = await screen.findByRole("heading", { name: "Blockers" });
    let ul = h2.nextElementSibling;
    while (ul && ul.tagName !== "UL") ul = ul.nextElementSibling;
    const items = Array.from(ul!.querySelectorAll(":scope > li"));
    expect(items).toHaveLength(3);
    expect(
      Array.from(container.querySelectorAll(".blocker-text__line")).map((el) => el.textContent),
    ).toEqual([
      "Decided by Asha Rao on 3 Dec 2026, 14:05 IST.",
      "Added by Asha Rao on 2 Dec 2026, 09:10 IST.",
      "Added by Ravi Menon on 2 Dec 2026, 09:40 IST.",
    ]);
    expect(items[0].textContent).toContain("ELIG-001 is mandatory and marked Not met.");
    expect(container.querySelector(".readiness__blocker-count")).toBeNull();
  });

  it("labels the counts by hand, falls back to humanize, and renders them as a <dl>", async () => {
    getReadiness.mockResolvedValue(report());
    listWorkflowRuns.mockResolvedValue([]);
    const { container } = renderScreen();

    await screen.findByText("Requirements");
    expect(screen.getByText("Open critical or major red-team findings")).toBeInTheDocument();
    expect(screen.getByText("Some new count")).toBeInTheDocument();
    expect(container.querySelectorAll(".readiness__counts dt")).toHaveLength(3);
  });

  it("labels PR 55's count of requirements with no compliance answer", async () => {
    getReadiness.mockResolvedValue(
      report({
        counts: {
          requirements_total: 2,
          requirements_not_checked: 1,
        } as unknown as ReadinessReportResponse["counts"],
      }),
    );
    listWorkflowRuns.mockResolvedValue([]);
    renderScreen();

    const term = await screen.findByText("Requirements not checked for compliance yet");
    expect(term.nextElementSibling).toHaveTextContent("1");
  });

  it("labels the count of required submission items that need another look", async () => {
    getReadiness.mockResolvedValue(
      report({
        counts: {
          missing_submission_artefacts: 1,
          submission_items_need_review: 2,
        } as unknown as ReadinessReportResponse["counts"],
      }),
    );
    listWorkflowRuns.mockResolvedValue([]);
    renderScreen();

    const term = await screen.findByText("Mandatory submission items needing another look");
    expect(term.nextElementSibling).toHaveTextContent("2");
  });

  it("labels item 86's blocker and count, and shows no row for a count the stored report never had", async () => {
    getReadiness.mockResolvedValue(
      report({
        ready: false,
        counts: {
          requirements_total: 2,
          selected_employees_removed: 1,
        } as unknown as ReadinessReportResponse["counts"],
        blockers: [
          {
            category: "selected_employee_removed",
            target_type: "role_match",
            target_id: "m1",
            title: "Selected person left the roster",
            message: "Role 'Site Lead' is filled by an employee removed from the roster.",
          },
        ],
      }),
    );
    listWorkflowRuns.mockResolvedValue([]);
    const { unmount } = renderScreen();

    expect(await screen.findByText("Selected person left the roster")).toBeInTheDocument();
    expect(screen.getByText("Selected employees removed from roster")).toBeInTheDocument();
    unmount();

    getReadiness.mockResolvedValue(
      report({
        counts: {
          requirements_total: 2,
          selected_employees_removed: null,
        } as unknown as ReadinessReportResponse["counts"],
      }),
    );
    const { container } = renderScreen();
    await screen.findByText("Requirements");
    expect(screen.queryByText("Selected employees removed from roster")).toBeNull();
    expect(container.querySelectorAll(".readiness__counts dt")).toHaveLength(1);
  });

  it("labels item 99's blocker and count", async () => {
    getReadiness.mockResolvedValue(
      report({
        ready: false,
        counts: {
          requirements_total: 2,
          documents_not_parsed: 1,
        } as unknown as ReadinessReportResponse["counts"],
        blockers: [
          {
            category: "document_not_parsed",
            target_type: "document",
            target_id: "d1",
            title: "Document not read",
            message: "Document 'pricing.xlsx' failed to parse. Retry it on the Upload page.",
          },
        ],
      }),
    );
    listWorkflowRuns.mockResolvedValue([]);
    renderScreen();

    expect(await screen.findByText("Document not read")).toBeInTheDocument();
    expect(screen.getByText("Documents not parsed")).toBeInTheDocument();
    expect(
      screen.getByText("Document 'pricing.xlsx' failed to parse. Retry it on the Upload page.", {
        exact: false,
      }),
    ).toBeInTheDocument();
  });

  it("labels item 104's blocker and count", async () => {
    const message =
      "Document 'amendment_2.docx' has not been read by requirement extraction. Start a new " +
      "run on the Upload page to extract its requirements. If a run is still open, first " +
      "cancel it there or request changes at its gate. Then review the requirements it changes.";
    getReadiness.mockResolvedValue(
      report({
        ready: false,
        counts: {
          requirements_total: 2,
          documents_not_extracted: 1,
        } as unknown as ReadinessReportResponse["counts"],
        blockers: [
          {
            category: "document_not_extracted",
            target_type: "document",
            target_id: "d2",
            title: "Requirements not taken from a document",
            message,
          },
        ],
      }),
    );
    listWorkflowRuns.mockResolvedValue([]);
    renderScreen();

    expect(await screen.findByText("Requirements not taken from a document")).toBeInTheDocument();
    expect(screen.getByText("Documents not read by extraction")).toBeInTheDocument();
    expect(screen.getByText(message, { exact: false })).toBeInTheDocument();
  });

  it("reports the run status, keeps the gate below the report, heading and panel adjacent (full-flow.spec.ts:56)", async () => {
    getReadiness.mockResolvedValue(report());
    listWorkflowRuns.mockResolvedValue([run("waiting_for_human")]);
    listGates.mockResolvedValue([gate()]);
    const { container } = renderScreen();

    await screen.findByText("Awaiting decision");
    await waitFor(() =>
      expect(container.querySelector(".tender-bar .status-badge")).toHaveTextContent(
        "Waiting for review",
      ),
    );
    const gateHeading = screen.getByRole("heading", { name: "Final readiness gate" });
    expect(gateHeading.nextElementSibling?.tagName).toBe("SECTION");
    const blockers = screen.getByRole("heading", { name: "Blockers" });
    expect(
      blockers.compareDocumentPosition(gateHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The gate panel's own snapshot badge is a <span>; still no <strong>.
    expect(container.querySelectorAll("strong")).toHaveLength(0);
  });

  // Batch 5 fix 1: a GET that answers after Generate must not overwrite the
  // generated report with the stored one.
  it("keeps the generated verdict when the mount GET answers after Generate", async () => {
    const user = userEvent.setup();
    let resolveGet!: (r: ReadinessReportResponse) => void;
    getReadiness.mockReturnValue(new Promise((r) => (resolveGet = r)));
    generateReadiness.mockResolvedValue(report({ ready: false, tender_state_version: 13 }));
    listWorkflowRuns.mockResolvedValue([]);
    const { container } = renderScreen();

    await user.click(screen.getByRole("button", { name: "Generate readiness report" }));
    await waitFor(() => expect(container.querySelector("strong")?.textContent).toBe("Not ready"));
    resolveGet(report({ ready: true, tender_state_version: 8 }));
    // Let the late GET's continuation run.
    await new Promise((r) => setTimeout(r, 0));
    expect(container.querySelectorAll("strong")).toHaveLength(1);
    expect(container.querySelector("strong")!.textContent).toBe("Not ready");
    expect(screen.queryByText(/Last stored report/)).toBeNull();
    expect(screen.getByText(/Report for state version 13/)).toBeInTheDocument();
  });
});
