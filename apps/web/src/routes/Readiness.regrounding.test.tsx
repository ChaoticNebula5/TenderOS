import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import type {
  FinalReadinessGateResponse,
  OperationKind,
  OperationResponse,
  ReadinessReportResponse,
  WorkflowRunResponse,
} from "../api/client";
import { ApiError } from "../api/client";
import { StandInAuthProvider } from "../auth/StandInAuthProvider";
import { TenderLayout } from "../shell/TenderLayout";
import { Readiness } from "./Readiness";

// PR 63: the Readiness page and the bid's claim_regrounding operation. The
// claims_not_regrounded blocker carries Check again; an operation queued or
// running (found on load, or started by the click) holds the sign-off's
// Approve back until it ends. Its own file because the page's other tests
// mock no operation routes. The operation is followed over SSE (jsdom has no
// EventSource; a minimal fake records the streams). Every value is fake.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    getReadiness: vi.fn(),
    generateReadiness: vi.fn(),
    listWorkflowRuns: vi.fn(),
    listGates: vi.fn(),
    decideGate: vi.fn(),
    getSubmissionPack: vi.fn(),
    getActiveOperation: vi.fn(),
    getOperation: vi.fn(),
    mintOperationEventsTicket: vi.fn(),
    requestClaimRegrounding: vi.fn(),
  };
});

const getReadiness = vi.mocked(apiClient.getReadiness);
const listWorkflowRuns = vi.mocked(apiClient.listWorkflowRuns);
const listGates = vi.mocked(apiClient.listGates);
const getSubmissionPack = vi.mocked(apiClient.getSubmissionPack);
const getActiveOperation = vi.mocked(apiClient.getActiveOperation);
const getOperation = vi.mocked(apiClient.getOperation);
const mintOperationEventsTicket = vi.mocked(apiClient.mintOperationEventsTicket);
const requestClaimRegrounding = vi.mocked(apiClient.requestClaimRegrounding);

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readyState = FakeEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  close(): void {
    this.readyState = FakeEventSource.CLOSED;
  }
}

const WAITS =
  "Claims are being checked again after a compliance change. Approve when the check has finished.";

function operation(status: OperationResponse["status"]): OperationResponse {
  return {
    operation_id: "op-reground",
    tender_id: "t1",
    kind: "claim_regrounding",
    status,
    error_code: null,
    error_message: status === "failed" ? "The claims could not be checked again." : null,
    created_at: "2026-01-01T00:00:00Z",
    started_at: null,
    finished_at: null,
  };
}

function report(): ReadinessReportResponse {
  return {
    id: "rep-1",
    tender_id: "t1",
    tender_state_version: 8,
    counts: { requirements_total: 2 } as unknown as ReadinessReportResponse["counts"],
    blockers: [
      {
        category: "claims_not_regrounded",
        reason: "failed",
        target_type: "tender",
        target_id: "t1",
        title: "Claims not checked again",
        message: "A compliance answer changed, and the proposal's claims could not be checked.",
        waivable: false,
      },
      {
        category: "unresolved_mandatory_requirement",
        target_type: "requirement",
        target_id: "r1",
        message: "REQ-001 has no resolved compliance decision.",
      },
    ],
    ready: false,
    generated_at: "2026-10-11T16:29:26Z",
    final_check_current: true,
  };
}

function run(): WorkflowRunResponse {
  return {
    id: "run-1",
    tender_id: "t1",
    langgraph_thread_id: "th",
    status: "waiting_for_human",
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

// The active operation of each kind on load: only claim_regrounding varies.
function activeOnLoad(regrounding: OperationResponse | null) {
  getActiveOperation.mockImplementation(async (_tenderId: string, kind: OperationKind) =>
    kind === "claim_regrounding" ? regrounding : null,
  );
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

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  getReadiness.mockResolvedValue(report());
  listWorkflowRuns.mockResolvedValue([run()]);
  listGates.mockResolvedValue([gate()]);
  // The pack's block is hidden (a 403), as for a role that may not see it.
  getSubmissionPack.mockRejectedValue(new ApiError(403, { error: {} }));
  mintOperationEventsTicket.mockResolvedValue({ ticket: "fake-ticket", expires_in_seconds: 30 });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Readiness: claims checked again (PR 63)", () => {
  it("offers Check again on the claims_not_regrounded blocker only", async () => {
    activeOnLoad(null);
    renderScreen();

    const button = await screen.findByRole("button", { name: "Check again" });
    expect(screen.getAllByRole("button", { name: "Check again" })).toHaveLength(1);
    expect(button.closest("li")).toHaveTextContent("Claims not checked again");
    expect(await screen.findByRole("button", { name: "Approve" })).toBeEnabled();
    expect(screen.queryByText(WAITS)).not.toBeInTheDocument();
  });

  it("holds Approve back while an operation found on load runs, then lets it go", async () => {
    activeOnLoad(operation("running"));
    getOperation
      .mockResolvedValueOnce(operation("running"))
      .mockResolvedValue(operation("succeeded"));
    renderScreen();

    expect(await screen.findByText(WAITS)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    await waitFor(() => expect(getOperation).toHaveBeenCalledTimes(1));
    act(() => FakeEventSource.instances.at(-1)!.onmessage?.(new MessageEvent("message")));

    expect(
      await screen.findByText("Claims checked again. Generate a report to see the current state."),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled());
    expect(screen.queryByText(WAITS)).not.toBeInTheDocument();
  });

  it("Check again requests the operation, follows it, and says when it failed", async () => {
    const user = userEvent.setup();
    activeOnLoad(null);
    requestClaimRegrounding.mockResolvedValue(operation("queued"));
    getOperation.mockResolvedValueOnce(operation("running")).mockResolvedValue(operation("failed"));
    renderScreen();

    await user.click(await screen.findByRole("button", { name: "Check again" }));
    expect(requestClaimRegrounding).toHaveBeenCalledWith("t1");
    expect(await screen.findByText(WAITS)).toBeInTheDocument();

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    await waitFor(() => expect(getOperation).toHaveBeenCalledTimes(1));
    act(() => FakeEventSource.instances.at(-1)!.onmessage?.(new MessageEvent("message")));

    expect(await screen.findByText("The claims could not be checked again.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled());
  });

  it("says who may check again when the role may not (403)", async () => {
    const user = userEvent.setup();
    activeOnLoad(null);
    requestClaimRegrounding.mockRejectedValue(new ApiError(403, { error: {} }));
    renderScreen();

    await user.click(await screen.findByRole("button", { name: "Check again" }));

    expect(
      await screen.findByText("Only a bid manager or an admin can check the claims again."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  });
});
