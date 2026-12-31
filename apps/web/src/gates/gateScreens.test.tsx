import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import type {
  BidListItemResponse,
  GateResponse,
  GateType,
  RunStep,
  WorkflowRunResponse,
} from "../api/client";
import { AppRoutes } from "../App";
import { AuthContext } from "../auth/authContextValue";
import { accessTokenOf, membership, person } from "../auth/testPeople";
import { bid, run } from "../home/testBids";
import { GATE_SCREENS, gateScreenPath } from "./gateScreens";
import type { GateScreen } from "./gateScreens";

// Plan item 73: no gate can pause a run without a screen. For every entry
// in the registry, the REAL route table (AppRoutes) is rendered at the
// entry's path with the tender's latest run waiting at a pending gate of
// that type. An old screen must show the entry's heading followed by the
// gate panel's <section> with its Approve button: the shape the end-to-end
// run's gatePanel() finds. A rebuilt one must end in the review's bar, and
// finishing it there must send the decision. The spend cap is decided on the
// Bid page, which must then offer "Approve and carry on". A registry entry
// pointing at a screen that asks for no decision on its gate type fails here;
// a gate type with no entry fails tsc (the registry is a Record over the
// union); and a gate type the backend opens with no entry fails
// tests/unit/test_every_gate_has_a_screen.py.
//
// The tender bar over an old screen (plan item 74) is checked on the way: it
// names the gate the run waits at and links to the same screen.
vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    getTender: vi.fn(),
    listWorkflowRuns: vi.fn(),
    listGates: vi.fn(),
    decideGate: vi.fn(),
    listActiveOperations: vi.fn().mockResolvedValue([]),
    getWorkflowRun: vi.fn(),
    listWorkflowTasks: vi.fn(),
    mintWorkflowEventsTicket: vi.fn(),
    listDocuments: vi.fn(),
    listRequirements: vi.fn(),
    listCompliance: vi.fn(),
    listRoles: vi.fn(),
    listPricingDocuments: vi.fn(),
    listPricingFindings: vi.fn(),
    listRedteamFindings: vi.fn(),
    getReadiness: vi.fn(),
    getActiveOperation: vi.fn(),
    listRolePermissions: vi.fn().mockResolvedValue([]),
    listReanalysisClaims: vi.fn().mockResolvedValue({ claims: [], next_cursor: null }),
  };
});

const mocked = vi.mocked(apiClient);

// jsdom has no EventSource; the Documents page opens two through
// useEventStream. This stand-in only has to exist and stay quiet.
class QuietEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = QuietEventSource.OPEN;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  addEventListener() {}
  removeEventListener() {}
  close() {
    this.readyState = QuietEventSource.CLOSED;
  }
}

const MEMBER = person({}, [membership({ role: "admin" })]);

const WAITING_RUN: WorkflowRunResponse = {
  id: "run-1",
  tender_id: "t1",
  langgraph_thread_id: "thread-1",
  status: "waiting_for_human",
  plan_version: 1,
  prompt_bundle_version: "v1",
  started_at: "2026-01-01T00:00:00Z",
  completed_at: null,
  created_at: "2026-01-01T00:00:00Z",
};

// A pending gate of each type, with a summary of the right shape (fake
// values).
type SummaryOf<T extends GateType> = Extract<GateResponse, { gate_type: T }>["summary"];

const SUMMARIES: { [T in GateType]: SummaryOf<T> } = {
  requirement_review: {
    requirement_count: 2,
    mandatory_count: 1,
    unverified_mandatory_count: 1,
    submission_item_count: 0,
    clarification_count: 0,
  },
  cost_budget: { accumulated_cost_usd: 0, budget_usd: 0, overage_usd: 0 },
  compliance_review: { compliance_entry_count: 1, pending_count: 1, high_risk_count: 0 },
  resource_selection: {
    role_count: 1,
    candidate_count: 2,
    unselected_count: 2,
    unselected_role_count: 1,
  },
  commercial_approval: { finding_count: 1, pending_count: 1, critical_count: 0 },
  finding_resolution: { open_finding_count: 1, critical_count: 1 },
  final_readiness: { ready: false, blockers: [], counts: null, degraded_stages: [] },
};

function pendingGate(gateType: GateType): GateResponse {
  return {
    gate_id: `gate-${gateType}`,
    gate_type: gateType,
    workflow_run_id: "run-1",
    status: "pending",
    targets: [],
    summary: SUMMARIES[gateType],
    live_summary: gateType === "final_readiness" ? undefined : SUMMARIES[gateType],
    allowed_decisions: ["approve", "reject", "request_changes"],
    decision_payload: null,
    decided_by: null,
    requested_at: "2026-01-01T00:00:00Z",
    decided_at: null,
  } as GateResponse;
}

beforeEach(() => {
  vi.stubGlobal("EventSource", QuietEventSource);
  // jsdom has none, and no layout to observe (the review's bar).
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  mocked.getTender.mockResolvedValue({ id: "t1", name: "Registry test bid" } as never);
  mocked.listWorkflowRuns.mockResolvedValue([WAITING_RUN]);
  mocked.getWorkflowRun.mockResolvedValue(WAITING_RUN);
  mocked.listWorkflowTasks.mockResolvedValue([]);
  mocked.mintWorkflowEventsTicket.mockResolvedValue({ ticket: "t", expires_in_seconds: 30 });
  mocked.listDocuments.mockResolvedValue([]);
  mocked.listRequirements.mockResolvedValue([]);
  mocked.listCompliance.mockResolvedValue([]);
  mocked.listRoles.mockResolvedValue([]);
  mocked.listPricingDocuments.mockResolvedValue([]);
  mocked.listPricingFindings.mockResolvedValue([]);
  mocked.listRedteamFindings.mockResolvedValue([]);
  mocked.getReadiness.mockRejectedValue(new ApiError(404, { detail: "No readiness report" }));
  mocked.getActiveOperation.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function renderAt(path: string) {
  return render(
    <AuthContext.Provider
      value={{
        meResponse: MEMBER,
        organizationId: "org-1",
        selectOrganization: () => {},
        refresh: async () => {},
        logout: async () => {},
        loggedOut: false,
      }}
    >
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

// The reviews by what their screen shows: a panel on an old one, the review's
// bar on a rebuilt one. The spend cap has neither: it is decided on the Bid
// page, and has its own case below.
const SCREENS = Object.entries(GATE_SCREENS) as [GateType, GateScreen][];
const PANEL_SCREENS = SCREENS.flatMap(([type, entry]) =>
  entry.shows === "panel" ? [[type, entry.heading, entry.label] as const] : [],
);
const BAR_SCREENS = SCREENS.flatMap(([type, { shows }]) => (shows === "bar" ? [type] : []));

// The step at which the run waits for each.
const STEP_OF: Partial<Record<GateType, RunStep>> = {
  requirement_review: "awaiting_requirement_review",
  compliance_review: "awaiting_compliance_review",
};

describe("every gate type has a screen that shows its panel or its bar", () => {
  it("leaves only the spend cap to the Bid page", () => {
    const own = [...PANEL_SCREENS.map(([type]) => type), ...BAR_SCREENS] as string[];
    expect(BAR_SCREENS).toEqual(["requirement_review", "compliance_review"]);
    const onTheBidPage = Object.keys(GATE_SCREENS).filter((type) => !own.includes(type));
    expect(onTheBidPage).toEqual(["cost_budget"]);
    expect(GATE_SCREENS.cost_budget.path).toBe("");
    expect(gateScreenPath("t1", "cost_budget")).toBe("/tenders/t1");
  });

  it("cost_budget: the Bid page is its screen, and offers the decision", async () => {
    const gate = pendingGate("cost_budget");
    mocked.listGates.mockResolvedValue([gate]);
    mocked.getTender.mockResolvedValue(
      bid({
        id: "t1",
        name: "Registry test bid",
        documents: { total: 1, parsed: 1, failed: 0 },
        run: run({ status: "waiting_for_human", step: "awaiting_cost_budget_review" }),
        open_gate: {
          gate_id: gate.gate_id,
          gate_type: "cost_budget",
          requested_at: gate.requested_at,
          deciders: [],
          can_decide: true,
          summary: SUMMARIES.cost_budget,
        },
      }),
    );
    renderAt(gateScreenPath("t1", "cost_budget"));

    // The decision needs the review itself, so the buttons come with the
    // reviews read. Without them a spend cap could pause a run for good.
    expect(await screen.findByRole("button", { name: "Approve and carry on" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop the bid" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Registry test bid" }),
    ).toBeInTheDocument();
    // The old page's heading and strip are not here.
    expect(screen.queryByRole("heading", { name: "Cost budget gate" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Tender workflow" })).toBeNull();
  });

  // A rebuilt screen: one title, no strip, and the review's bar, whose three
  // questions can each be opened. "Finish review" is pressed to its end, so a
  // bar that is drawn and joined to nothing fails here.
  it.each(BAR_SCREENS)("%s: its page ends in the review's bar, which decides it", async (type) => {
    const user = userEvent.setup();
    const gate = { ...pendingGate(type), can_decide: true } as GateResponse;
    // A decision goes out only as the person on the screen.
    apiClient.startSession(accessTokenOf(MEMBER.user.id));
    mocked.listGates.mockResolvedValue([gate]);
    mocked.decideGate.mockResolvedValue({ ...gate, status: "approved" } as GateResponse);
    mocked.getTender.mockResolvedValue(
      bid({
        id: "t1",
        name: "Registry test bid",
        documents: { total: 1, parsed: 1, failed: 0 },
        run: run({ status: "waiting_for_human", step: STEP_OF[type] }),
        open_gate: {
          gate_id: gate.gate_id,
          gate_type: type,
          requested_at: gate.requested_at,
          deciders: [],
          can_decide: true,
          summary: SUMMARIES[type],
        } as BidListItemResponse["open_gate"],
      }),
    );
    renderAt(gateScreenPath("t1", type));

    const bar = await screen.findByRole("region", { name: "Finish the review" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.queryByRole("navigation", { name: "Tender workflow" })).toBeNull();
    const button = (name: string) => within(bar).getByRole("button", { name });
    expect(button("Send back")).toBeInTheDocument();
    expect(button("Stop the bid")).toBeInTheDocument();

    await user.click(button("Finish review"));
    expect(mocked.decideGate).not.toHaveBeenCalled();
    // For half a second a question that has just opened takes no press.
    await waitFor(async () => {
      await user.click(button("Finish and move on"));
      expect(mocked.decideGate).toHaveBeenCalled();
    });
    expect(mocked.decideGate).toHaveBeenCalledExactlyOnceWith(
      gate.gate_id,
      expect.objectContaining({ decision: "approve" }),
      expect.any(String),
    );
  });

  it.each(PANEL_SCREENS)("%s", async (gateType, title, label) => {
    mocked.listGates.mockResolvedValue([pendingGate(gateType)]);
    const path = gateScreenPath("t1", gateType);
    const { container } = renderAt(path);

    // Some screens render the heading with a "No open ... gate yet" line
    // until the gate has loaded, so wait for the panel itself.
    await waitFor(() => {
      const heading = screen.getByRole("heading", { name: title });
      expect(heading.nextElementSibling?.tagName).toBe("SECTION");
    });
    const heading = screen.getByRole("heading", { name: title });
    const panel = heading.nextElementSibling as HTMLElement;
    expect(within(panel).getByRole("button", { name: "Approve" })).toBeInTheDocument();

    // Plan item 74: the tender bar names this gate and links to its screen.
    await waitFor(() =>
      expect(container.querySelector(".tender-bar__run-at a")).toHaveAttribute("href", path),
    );
    expect(container.querySelector(".tender-bar__run-at")).toHaveTextContent(`at ${label}`);
    expect(container.querySelector(".tender-bar__name")).toHaveTextContent("Registry test bid");
  });
});
