import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import type {
  BidListItemResponse,
  BidOpenGate,
  DocumentResponse,
  GateResponse,
  GateType,
  MeResponse,
  OperationResponse,
  PermissionAction,
  RolePermissionsResponse,
  TenderStatus,
} from "../api/client";
import { AuthContext } from "../auth/authContextValue";
import { membership, person } from "../auth/testPeople";
import { arriving } from "../bid/arrival";
import { ROUND_GAP_MS } from "../bid/bidReader";
import { ASHA, MEERA, TENDEROS, entry, label } from "../bid/testHistory";
import { SIGNED_AT, approvedSignOff, pack } from "../bid/testPack";
import { report } from "../bid/testSignOff";
import { DECIDER, bid, complianceGate, outcome, requirementGate, run } from "../home/testBids";
import { POLL_FIRST_DELAY_MS } from "../hooks/useBoundedPoll";
import { forgetRoleTable } from "../organisation/roleTableOnce";
import { AnnounceContext } from "../shell/announce";
import { UploadsContext } from "../uploads/uploadsContext";
import type { Uploads } from "../uploads/uploadsContext";
import type { Batch, FileStep, UploadFile } from "../uploads/uploadStore";
import { Bid } from "./Bid";

// The Bid page as a person meets it: which headings, whose move, which
// buttons for which role, what a press does, what is said aloud, and what the
// page shows when a read fails. The words of each case are bidWords.test.ts's
// and the steps' are trail.test.ts's; the reads' timing is bidReader.test.ts's
// and useBidReads.test.ts's. Here they are together, on the real page.
//
// The clock is faked: the page's reads are at least 5 seconds apart, so a
// test moves time itself and never waits for it. Every bid, person and file
// is made up.

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  close(): void {
    this.readyState = 2;
  }
}

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    getTender: vi.fn(),
    listDocuments: vi.fn(),
    listGates: vi.fn(),
    listWorkflowTasks: vi.fn(),
    mintWorkflowEventsTicket: vi.fn(),
    createWorkflowRun: vi.fn(),
    cancelWorkflowRun: vi.fn(),
    removeDocument: vi.fn(),
    listRolePermissions: vi.fn(),
    listReanalysisClaims: vi.fn(),
    listRequirements: vi.fn(),
    listCompliance: vi.fn(),
    getRequirement: vi.fn(),
    listPricingFindings: vi.fn(),
    listRedteamFindings: vi.fn(),
    decideGate: vi.fn(),
    getGate: vi.fn(),
    getBidHistory: vi.fn(),
    getReadiness: vi.fn(),
    getSubmissionPack: vi.fn(),
    requestSubmissionPack: vi.fn(),
    fetchSubmissionPackFile: vi.fn(),
    presentDocumentFile: vi.fn(),
    getActiveOperation: vi.fn(),
    getOperation: vi.fn(),
    mintOperationEventsTicket: vi.fn(),
    updateTender: vi.fn(),
  };
});

const api = vi.mocked(apiClient);

// The api's role table, as far as this page reads it.
const MANAGER: PermissionAction[] = [
  "create_bid",
  "upload_client_docs",
  "cancel_workflow_run",
  "review_requirements",
  "view_pricing",
  "build_submission_pack",
  "view_submission_pack",
];
const WRITER: PermissionAction[] = ["upload_client_docs"];
const APPROVER: PermissionAction[] = [
  "cancel_workflow_run",
  "view_pricing",
  "final_readiness_approval",
];
const TALENT: PermissionAction[] = [];

const ROLES: RolePermissionsResponse[] = [
  { role: "bid_manager", actions: MANAGER },
  { role: "commercial_reviewer", actions: ["upload_client_docs", "view_pricing"] },
  { role: "proposal_writer", actions: WRITER },
  { role: "talent_reviewer", actions: TALENT },
  { role: "approver", actions: APPROVER },
  { role: "admin", actions: [...MANAGER, "final_readiness_approval", "view_personal_details"] },
];

const asha = (role: string, actions: PermissionAction[]): MeResponse =>
  person({ display_name: "Asha Rao" }, [membership({ role, actions })]);

// 12:00 IST on a Friday.
const NOW = "2026-12-18T06:30:00Z";
const THREE_READ = { total: 3, parsed: 3, failed: 0 };

let served: BidListItemResponse;
let documents: DocumentResponse[];
let gates: GateResponse[];

const doc = (name: string, overrides: Partial<DocumentResponse> = {}) =>
  ({
    id: `doc-${name}`,
    filename: name,
    doc_type: "rfp",
    parse_status: "parsed",
    page_count: 12,
    ...overrides,
  }) as DocumentResponse;

const open = (gate_type: GateType, summary: object, overrides: object = {}) =>
  ({
    gate_id: "gate-1",
    gate_type,
    requested_at: "2026-12-18T04:42:00Z",
    deciders: [DECIDER],
    can_decide: false,
    summary,
    ...overrides,
  }) as BidOpenGate;

function gate(gate_type: GateType, status: string, extra: object = {}): GateResponse {
  return {
    gate_id: `gate-${gate_type}`,
    gate_type,
    workflow_run_id: "run-1",
    status,
    targets: [],
    summary: {},
    allowed_decisions: ["approve", "reject", "request_changes"],
    decision_payload: null,
    decided_by: null,
    requested_at: "2026-12-17T04:30:00Z",
    decided_at: status === "pending" ? null : "2026-12-17T06:30:00Z",
    ...extra,
  } as unknown as GateResponse;
}

const ready = () => bid({ id: "b1", name: "Port operations platform", documents: THREE_READ });

const working = (done = 12) =>
  bid({
    id: "b1",
    name: "Port operations platform",
    documents: THREE_READ,
    run: run({ started_at: "2026-12-18T04:30:00Z", extraction: { done, total: 30 } }),
  });

const cancelled = () =>
  bid({
    id: "b1",
    name: "Port operations platform",
    documents: THREE_READ,
    run: run({ status: "cancelled", completed_at: "2026-12-18T06:20:00Z" }),
    outcome: outcome("cancelled"),
  });

// A compliance review that is somebody else's.
const atTheirReview = () =>
  bid({
    id: "b1",
    name: "Port operations platform",
    documents: THREE_READ,
    phase: { number: 2, label: "Our response" },
    run: run({ status: "waiting_for_human", step: "awaiting_compliance_review" }),
    open_gate: complianceGate(undefined, { can_decide: false }),
  });

const signedOff = (overrides: Partial<BidListItemResponse> = {}) =>
  bid({
    id: "b1",
    name: "Port operations platform",
    documents: THREE_READ,
    phase: { number: 3, label: "Submission" },
    run: run({ status: "completed", step: null, completed_at: "2026-12-16T10:50:00Z" }),
    outcome: outcome("signed_off", { decided_by_name: "Meera Iyer", decided_at: SIGNED_AT }),
    ...overrides,
  });

const COST = { accumulated_cost_usd: 25.62, budget_usd: 25, overage_usd: 0.62 };
const atTheSpendCap = (can_decide: boolean) =>
  bid({
    id: "b1",
    name: "Port operations platform",
    documents: THREE_READ,
    run: run({ status: "waiting_for_human", step: "awaiting_cost_budget_review" }),
    open_gate: open("cost_budget", COST, { can_decide, deciders: can_decide ? [DECIDER] : [] }),
  });

const upload = (name: string, at: FileStep): UploadFile => ({
  id: `upload-${name}`,
  name,
  size: 1200,
  refusedHere: false,
  at,
  run: 1,
});

const batchOf = (files: UploadFile[]): Batch => ({
  tenderId: "b1",
  bidName: "Port operations platform",
  organizationId: "org-1",
  run: 1,
  files,
});

const announce = vi.fn();
const selectOrganization = vi.fn();
const unshow = vi.fn();

function uploadsWith(batches: Batch[]): Uploads {
  return {
    batches,
    onCard: new Set(),
    add: vi.fn(),
    replace: vi.fn(),
    retry: vi.fn(),
    dismiss: vi.fn(),
    show: vi.fn(() => unshow),
    drag: null,
  };
}

interface Shown {
  me?: MeResponse;
  uploads?: Uploads | null;
  // The organisation the shell has selected.
  selected?: string;
  // What another page put in the address's state as it opened this one.
  given?: unknown;
}

// What the address's state is now.
function StateNow() {
  return <p data-testid="state">{JSON.stringify(useLocation().state)}</p>;
}

function tree({
  me = asha("bid_manager", MANAGER),
  uploads = null,
  selected = "org-1",
  given = null,
}: Shown) {
  return (
    <AuthContext.Provider
      value={{
        meResponse: me,
        organizationId: selected,
        selectOrganization,
        refresh: async () => {},
        logout: async () => {},
        loggedOut: false,
      }}
    >
      <AnnounceContext.Provider value={announce}>
        <UploadsContext.Provider value={uploads}>
          <MemoryRouter initialEntries={[{ pathname: "/tenders/b1", state: given }]}>
            <StateNow />
            <Routes>
              <Route path="/tenders/:tenderId" element={<Bid />} />
              <Route path="*" element={<main>another page</main>} />
            </Routes>
          </MemoryRouter>
        </UploadsContext.Provider>
      </AnnounceContext.Provider>
    </AuthContext.Provider>
  );
}

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
// Lets the reads in hand answer, and what they start, without moving time.
async function settle() {
  for (let turn = 0; turn < 4; turn += 1) await wait(0);
}

// The page, opened and read.
async function show(shown: Shown = {}) {
  const view = render(tree(shown));
  await settle();
  return view;
}

async function press(element: HTMLElement) {
  await act(async () => void fireEvent.click(element));
  await settle();
}

const stream = () => FakeEventSource.instances.at(-1)!;
// The page's own two file inputs: the chooser takes many, the replacer one.
const ownInputs = () => [
  ...document.querySelectorAll<HTMLInputElement>('main > input[type="file"]'),
];
const largeLine = () => document.querySelector(".bid-now__line") as HTMLElement;
const now = () => document.querySelector(".bid-now") as HTMLElement;
const button = (name: string) => screen.getByRole("button", { name });
const noButton = (name: string) => expect(screen.queryByRole("button", { name })).toBeNull();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  served = ready();
  documents = [doc("rfp.pdf"), doc("scope.docx"), doc("annexure.pdf")];
  gates = [];
  api.getTender.mockImplementation(async () => served);
  api.listDocuments.mockImplementation(async () => documents);
  api.listGates.mockImplementation(async () => gates);
  api.listWorkflowTasks.mockResolvedValue([]);
  api.mintWorkflowEventsTicket.mockResolvedValue({ ticket: "t", expires_in_seconds: 30 });
  api.listRolePermissions.mockResolvedValue(ROLES);
  api.listReanalysisClaims.mockResolvedValue({ claims: [], next_cursor: null });
  api.listRequirements.mockResolvedValue([]);
  api.listCompliance.mockResolvedValue([]);
  api.listPricingFindings.mockResolvedValue([]);
  api.listRedteamFindings.mockResolvedValue([]);
  api.getBidHistory.mockResolvedValue({ entries: [], next_cursor: null });
  api.getReadiness.mockRejectedValue(new ApiError(404, {}));
  api.getSubmissionPack.mockResolvedValue(null);
  api.getActiveOperation.mockResolvedValue(null);
  // No stream for a build: it is followed by asking every three seconds.
  api.mintOperationEventsTicket.mockRejectedValue(new ApiError(503, {}));
});

afterEach(() => {
  // The setup file unmounts nothing by itself, and a page left mounted would
  // still hear the window's focus in the next test.
  cleanup();
  forgetRoleTable();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("the Bid page's headings", () => {
  it("names the bid in the h1 and says whose move it is in the h2 under it", async () => {
    await show();
    const headings = screen.getAllByRole("heading");
    expect(headings[0].tagName).toBe("H1");
    expect(headings[0]).toHaveTextContent("Port operations platform");
    expect(headings[1].tagName).toBe("H2");
    expect(headings[1]).toBe(largeLine());
    expect(largeLine()).toHaveTextContent("Ready when you are, Asha.");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(document.title).toBe("Port operations platform, TenderOS");
  });

  it.each<[string, () => BidListItemResponse, PermissionAction[], string | null]>([
    ["no documents, mine to add", () => bid({ id: "b1" }), MANAGER, "needs its documents"],
    ["no documents, not mine", () => bid({ id: "b1" }), TALENT, null],
    ["ready, mine to start", ready, MANAGER, "Ready when you are"],
    ["ready, not mine", ready, WRITER, null],
    [
      "a review I can decide",
      () => bid({ ...atTheirReview(), open_gate: complianceGate(null) }),
      MANAGER,
      "compliance needs you",
    ],
    ["a review that is theirs", atTheirReview, MANAGER, null],
    ["TenderOS working", working, MANAGER, null],
    ["signed off, mine to send in", signedOff, MANAGER, "Now send it in"],
    ["signed off, not mine", signedOff, WRITER, null],
  ])("%s: one mark at most, and only on my move", async (_what, of, actions, marked) => {
    served = of();
    await show({ me: asha("some_role", actions) });
    const marks = [...document.querySelectorAll("mark")];
    expect(marks.map((mark) => mark.textContent)).toEqual(marked === null ? [] : [marked]);
    // The first name is in the large line only with the mark.
    if (marked === null) expect(largeLine()).not.toHaveTextContent("Asha");
    else expect(largeLine()).toHaveTextContent("Asha");
  });
});

describe("the Bid page's buttons, by role", () => {
  it("offers the start and the adding to a bid manager", async () => {
    await show();
    expect(button("Start the run")).toBeEnabled();
    expect(button("Add another document")).toBeEnabled();
  });

  it("offers only the adding to a role that may add and not start, and says who starts", async () => {
    await show({ me: asha("proposal_writer", WRITER) });
    noButton("Start the run");
    expect(button("Add another document")).toBeEnabled();
    expect(largeLine()).toHaveTextContent("This bid is ready to start.");
    expect(now()).toHaveTextContent(
      "Nothing for you to do now, Asha. A bid manager or an admin starts the run.",
    );
  });

  it("offers nothing to a role that may do neither", async () => {
    await show({ me: asha("talent_reviewer", TALENT) });
    expect(within(now()).queryAllByRole("button")).toEqual([]);
  });

  it("offers Cancel this run only with the action, and says when the run started", async () => {
    served = working();
    const first = await show();
    expect(button("Cancel this run")).toBeEnabled();
    expect(now().textContent).toMatch(/Started at 10:00( IST)? today\./);
    first.unmount();

    await show({ me: asha("proposal_writer", WRITER) });
    noButton("Cancel this run");
    expect(now()).not.toHaveTextContent("Started at");
  });

  it("does not offer the spend cap's decision to a person who cannot decide it", async () => {
    served = atTheSpendCap(false);
    gates = [gate("cost_budget", "pending", { gate_id: "gate-1", summary: COST })];
    await show();
    expect(largeLine()).toHaveTextContent("The spend cap is waiting for a decision.");
    noButton("Approve and carry on");
    noButton("Stop the bid");
  });

  it("reads the person's actions from the bid's own organisation, from the first paint", async () => {
    // The shell has org-1 selected, where this person may do nothing. The
    // bid is in org-2, where they are a bid manager.
    served = bid({ ...ready(), organization_id: "org-2" });
    const me = person({ display_name: "Asha Rao" }, [
      membership({ organization_id: "org-1", role: "talent_reviewer", actions: TALENT }),
      membership({ organization_id: "org-2", role: "bid_manager", actions: MANAGER }),
    ]);
    const first = await show({ me, selected: "org-1" });
    expect(button("Start the run")).toBeEnabled();
    expect(selectOrganization).toHaveBeenCalledWith("org-2");
    first.unmount();

    // And the other way round: what the selected organisation allows is not
    // offered on a bid of an organisation that does not.
    served = bid({ ...ready(), organization_id: "org-1" });
    await show({ me, selected: "org-2" });
    noButton("Start the run");
  });
});

describe("pricing's counts on the Bid page", () => {
  const PRICING = { finding_count: 7, pending_count: 7, critical_count: 3 };
  const people = [
    DECIDER,
    { user_id: "u3", display_name: "Dev Kapoor", role: "admin" },
    { user_id: "u4", display_name: "Vikram Menon", role: "commercial_reviewer" },
  ];

  beforeEach(() => {
    served = bid({
      id: "b1",
      documents: THREE_READ,
      phase: { number: 2, label: "Our response" },
      run: run({ status: "waiting_for_human", step: "awaiting_commercial_approval" }),
      // The api sends the counts to every member; the page draws them only
      // for a role that may see pricing.
      open_gate: open("commercial_approval", PRICING, { deciders: people }),
    });
    gates = [
      gate("commercial_approval", "pending", {
        gate_id: "gate-1",
        summary: PRICING,
        live_summary: PRICING,
        requested_at: "2026-12-18T04:42:00Z",
      }),
    ];
  });

  it("draws no pricing number and no pricing link for a role without view_pricing", async () => {
    await show({ me: asha("proposal_writer", WRITER) });
    expect(largeLine()).toHaveTextContent("Pricing is waiting for a decision.");
    const page = document.querySelector("main")!;
    expect(page).toHaveTextContent("Private to the people who decide it");
    expect(page.textContent).not.toMatch(/7 findings|3 critical|\b7\b/);
    expect(screen.queryByRole("link", { name: "See pricing" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Pricing" })).toBeNull();
    expect(screen.getByRole("link", { name: "See the answers" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See the team" })).toBeInTheDocument();
  });

  it("draws them for a role with it", async () => {
    await show({ me: asha("approver", APPROVER) });
    const page = document.querySelector("main")!;
    expect(page).toHaveTextContent("7 findings, 3 critical");
    expect(page).not.toHaveTextContent("Private to the people who decide it");
    expect(screen.getByRole("link", { name: "See pricing" })).toHaveAttribute(
      "href",
      "/tenders/b1/commercial",
    );
  });
});

describe("Start the run", () => {
  it("starts the run, shows it, and moves focus to the large line when the button leaves", async () => {
    await show();
    api.createWorkflowRun.mockImplementation(async () => {
      served = working();
      return {} as never;
    });
    const start = button("Start the run");
    start.focus();
    await press(start);

    expect(api.createWorkflowRun).toHaveBeenCalledTimes(1);
    expect(api.createWorkflowRun.mock.calls[0][0]).toBe("b1");
    expect(largeLine()).toHaveTextContent(
      "TenderOS is reading the tender. Nothing for you to do now.",
    );
    noButton("Start the run");
    expect(document.activeElement).toBe(largeLine());
    expect(announce).toHaveBeenCalledExactlyOnceWith(
      "TenderOS is reading the tender. Nothing for you to do now.",
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("follows the run when the api says one is already going, and shows no error", async () => {
    await show();
    api.createWorkflowRun.mockImplementation(async () => {
      served = working();
      throw new ApiError(409, { error: { code: "WORKFLOW_RUN_ACTIVE" } });
    });
    await press(button("Start the run"));

    expect(largeLine()).toHaveTextContent("TenderOS is reading the tender.");
    expect(screen.queryByRole("alert")).toBeNull();
    // The run it follows: one stream, for that run.
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(stream().url).toContain("/workflow-runs/run-1/events/stream");
  });

  it("shows no error for a run already going while the page has not read that run yet", async () => {
    await show();
    // The bid's read still shows no run, so the large line stays as it was:
    // an error recorded for this answer would show under it.
    api.createWorkflowRun.mockRejectedValue(
      new ApiError(409, { error: { code: "WORKFLOW_RUN_ACTIVE" } }),
    );
    const before = largeLine().textContent;
    await press(button("Start the run"));

    expect(api.createWorkflowRun).toHaveBeenCalledTimes(1);
    expect(largeLine()).toHaveTextContent(before ?? "");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.queryByText("Every document has to be read before the run can start."),
    ).toBeNull();
  });

  it.each<[string, unknown, string]>([
    [
      "any other 409",
      new ApiError(409, { error: { code: "DOCUMENTS_NOT_READY" } }),
      "Every document has to be read before the run can start.",
    ],
    [
      // Closed by a colleague since the page last read the bid.
      "a 409 for a closed bid",
      new ApiError(409, { error: { code: "BID_CLOSED", details: { status: "lost" } } }),
      "This bid is closed, so a run cannot start.",
    ],
    ["a 403", new ApiError(403, {}), "Your role cannot start a run."],
    ["a 500", new ApiError(500, {}), "TenderOS could not start the run just now. Try again."],
    [
      "no answer",
      new TypeError("Failed to fetch"),
      "TenderOS could not start the run just now. Try again.",
    ],
  ])("says why after %s, and keeps the button", async (_what, error, words) => {
    await show();
    api.createWorkflowRun.mockRejectedValue(error);
    await press(button("Start the run"));
    expect(screen.getByRole("alert")).toHaveTextContent(words);
    expect(button("Start the run")).toBeEnabled();
    expect(announce).not.toHaveBeenCalled();
  });

  it("sends a press again as the same start when no answer came, and as a new one after an answer", async () => {
    await show();
    api.createWorkflowRun.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    api.createWorkflowRun.mockRejectedValueOnce(new ApiError(500, {}));
    api.createWorkflowRun.mockRejectedValueOnce(new ApiError(500, {}));
    await press(button("Start the run"));
    await press(button("Start the run"));
    await press(button("Start the run"));
    const keys = api.createWorkflowRun.mock.calls.map((call) => call[1]);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it("is held while files are being read: it stays enabled, says why, and a press says it", async () => {
    served = bid({ id: "b1", documents: { total: 3, parsed: 2, failed: 0 } });
    await show();
    const reason = "You can start the run once all three are read.";
    expect(button("Start the run")).toBeEnabled();
    expect(button("Start the run")).not.toHaveAttribute("aria-disabled");
    expect(button("Start the run")).toHaveAccessibleDescription(reason);
    expect(now()).toHaveTextContent("Two of three read so far.");

    await press(button("Start the run"));
    expect(api.createWorkflowRun).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it("is not held by a file of this tab's that was not added, and says so with the button", async () => {
    api.createWorkflowRun.mockImplementation(async () => {
      served = working();
      return {} as never;
    });
    const uploads = uploadsWith([
      batchOf([
        upload("rfp.pdf", { step: "added" }),
        upload("scope.docx", { step: "failed", reason: "The connection dropped.", again: true }),
      ]),
    ]);
    await show({ uploads });
    const notAdded = "scope.docx was not added to this bid. A run started now will not read it.";
    expect(now()).toHaveTextContent(notAdded);
    // Not held, so the description is this and nothing else.
    expect(button("Start the run")).toHaveAccessibleDescription(notAdded);
    await press(button("Start the run"));
    expect(api.createWorkflowRun).toHaveBeenCalledTimes(1);
  });
});

describe("the Bid page while this tab's files are on their way", () => {
  const going = () =>
    batchOf([
      upload("rfp.pdf", { step: "added" }),
      upload("scope.docx", { step: "sending", sent: 64, total: 100 }),
      upload("annexure.pdf", { step: "waiting" }),
    ]);
  const allIn = () =>
    batchOf([
      upload("rfp.pdf", { step: "added" }),
      upload("scope.docx", { step: "added" }),
      upload("annexure.pdf", { step: "added" }),
    ]);

  beforeEach(() => {
    served = bid({ id: "b1", documents: { total: 1, parsed: 0, failed: 0 } });
    documents = [doc("rfp.pdf", { parse_status: "uploaded" })];
  });

  it("says they are going in, with no mark, and holds the start", async () => {
    const uploads = uploadsWith([going()]);
    await show({ uploads });
    expect(largeLine()).toHaveTextContent("Your bid is open, Asha. Its documents are going in.");
    expect(document.querySelectorAll("mark")).toHaveLength(0);
    expect(now()).toHaveTextContent("Just keep this tab open until all three are in.");
    const reason = "You can start once all three have been read.";
    expect(button("Start the run")).toHaveAccessibleDescription(reason);

    await press(button("Start the run"));
    expect(api.createWorkflowRun).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it("shows the files in its own panel, and tells the shell's line to leave the bid out", async () => {
    const uploads = uploadsWith([going()]);
    const view = await show({ uploads });
    expect(uploads.show).toHaveBeenCalledExactlyOnceWith("b1");
    expect(unshow).not.toHaveBeenCalled();
    expect(within(now()).getByText("scope.docx")).toBeInTheDocument();

    // The last file is in, and the bid has been read with all three on it.
    served = bid({ id: "b1", documents: { total: 3, parsed: 1, failed: 0 } });
    view.rerender(tree({ uploads: { ...uploads, batches: [allIn()] } }));
    await settle();
    expect(largeLine()).toHaveTextContent("TenderOS is reading the documents.");
    expect(unshow).toHaveBeenCalledTimes(1);
  });

  it("still counts as sending until the read after the last file has answered", async () => {
    const uploads = uploadsWith([going()]);
    const view = await show({ uploads });
    const before = api.getTender.mock.calls.length;

    let answer: (bid: BidListItemResponse) => void = () => {};
    api.getTender.mockImplementationOnce(
      () =>
        new Promise<BidListItemResponse>((resolve) => {
          answer = resolve;
        }),
    );
    view.rerender(tree({ uploads: { ...uploads, batches: [allIn()] } }));
    await settle();
    // Read at once, not at the next round.
    expect(api.getTender).toHaveBeenCalledTimes(before + 1);
    // The bid as it was before the files is never shown as the news.
    expect(largeLine()).toHaveTextContent("Its documents are going in.");

    await act(async () => answer(bid({ id: "b1", documents: { total: 3, parsed: 3, failed: 0 } })));
    await settle();
    expect(largeLine()).toHaveTextContent("Ready when you are, Asha.");
  });

  it("reads at the next round, not at once, when a file arrives while others still go", async () => {
    const uploads = uploadsWith([going()]);
    const view = await show({ uploads });
    const before = api.getTender.mock.calls.length;
    const twoIn = batchOf([
      upload("rfp.pdf", { step: "added" }),
      upload("scope.docx", { step: "added" }),
      upload("annexure.pdf", { step: "sending", sent: 10, total: 100 }),
    ]);
    view.rerender(tree({ uploads: { ...uploads, batches: [twoIn] } }));
    await settle();
    expect(api.getTender).toHaveBeenCalledTimes(before);
    await wait(ROUND_GAP_MS);
    expect(api.getTender).toHaveBeenCalledTimes(before + 1);
  });
});

describe("the record of a bid stopped at the pricing review", () => {
  it.each([
    ["quotes the note", "The margin is too thin.", null, "\u201cThe margin is too thin.\u201d"],
    [
      "says the reason is private, and quotes nothing, when the api left the note out",
      null,
      "pricing",
      "The reason is private to the people who decide pricing.",
    ],
  ] as const)("%s", async (_what, notes, note_restricted_to, words) => {
    served = bid({
      id: "b1",
      documents: THREE_READ,
      run: run({ status: "completed", completed_at: "2026-12-17T20:44:00Z" }),
      outcome: outcome("stopped", {
        gate_type: "commercial_approval",
        decided_by_name: "Vikram Menon",
        decided_at: "2026-12-17T20:44:00Z",
      }),
    });
    gates = [
      {
        gate_id: "gate-1",
        gate_type: "commercial_approval",
        workflow_run_id: "run-1",
        status: "rejected",
        requested_at: "2026-12-17T20:00:00Z",
        decided_at: "2026-12-17T20:44:00Z",
        decided_by: "u4",
        decided_by_name: "Vikram Menon",
        decided_by_role: "commercial_reviewer",
        decision_payload: { decision: "reject", notes },
        note_restricted_to,
      } as unknown as GateResponse,
    ];
    await show({ me: asha("some_role", WRITER) });
    const record = document.querySelector(".bid-record") as HTMLElement;
    expect([...record.querySelectorAll("p")].map((line) => line.textContent)).toEqual([
      "Stopped at the pricing review",
      words,
      expect.stringMatching(/^Vikram MenonCommercial reviewer/),
    ]);
  });
});

describe("Start a new run, after a run that ended", () => {
  const ended = (
    kind: "failed" | "cancelled" | "stopped" | "changes_requested",
    files: BidListItemResponse["documents"],
  ) =>
    bid({
      id: "b1",
      documents: files,
      run: run({
        status: kind === "failed" ? "failed" : kind === "cancelled" ? "cancelled" : "completed",
        completed_at: "2026-12-17T20:44:00Z",
      }),
      outcome: outcome(kind, {
        gate_type: kind === "stopped" || kind === "changes_requested" ? "compliance_review" : null,
        decided_by_name: "Vikram Menon",
        decided_at: "2026-12-17T20:44:00Z",
        reason: kind === "failed" ? { code: "TIMED_OUT", message: "timed out" } : null,
      }),
    });

  it.each(["failed", "cancelled", "stopped", "changes_requested"] as const)(
    "is held after a %s run while a file is still being read",
    async (kind) => {
      served = ended(kind, { total: 5, parsed: 3, failed: 0 });
      await show();
      const reason = "Two of five files are still being read. A run can start once they are read.";
      expect(button("Start a new run")).toBeEnabled();
      expect(button("Start a new run")).toHaveAccessibleDescription(`${reason} See the documents`);
      expect(within(now()).getByRole("link", { name: "See the documents" })).toHaveAttribute(
        "href",
        "/tenders/b1/documents",
      );

      await press(button("Start a new run"));
      expect(api.createWorkflowRun).not.toHaveBeenCalled();
      expect(announce).toHaveBeenCalledExactlyOnceWith(reason);
    },
  );

  it("is held while a file could not be read, and says so", async () => {
    served = ended("failed", { total: 3, parsed: 2, failed: 1 });
    await show();
    await press(button("Start a new run"));
    expect(api.createWorkflowRun).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledExactlyOnceWith(
      "One file could not be read. A run can start once every file is read.",
    );
    expect(within(now()).getByRole("link", { name: "See the documents" })).toHaveAttribute(
      "href",
      "/tenders/b1/documents",
    );
  });

  it("stops being held by itself when the last file has been read after a cancelled run", async () => {
    served = ended("cancelled", { total: 3, parsed: 2, failed: 0 });
    await show();
    expect(now()).toHaveTextContent("One of three files is still being read.");

    // No stream, no press, no focus.
    served = ended("cancelled", THREE_READ);
    await wait(POLL_FIRST_DELAY_MS + ROUND_GAP_MS);
    expect(now()).not.toHaveTextContent("still being read");
    expect(button("Start a new run")).not.toHaveAccessibleDescription();
  });

  it("starts when every file is read", async () => {
    served = ended("failed", THREE_READ);
    await show();
    api.createWorkflowRun.mockResolvedValue({} as never);
    expect(button("Start a new run")).not.toHaveAccessibleDescription();
    await press(button("Start a new run"));
    expect(api.createWorkflowRun).toHaveBeenCalledTimes(1);
  });

  it("says the documents are safe only when every one is read", async () => {
    served = ended("failed", THREE_READ);
    const first = await show();
    expect(now()).toHaveTextContent(
      "All three documents are safe, so there is nothing to upload again.",
    );
    first.unmount();

    served = ended("failed", { total: 3, parsed: 2, failed: 1 });
    await show();
    expect(now()).not.toHaveTextContent("safe");
    expect(now()).toHaveTextContent("A new run starts from the beginning.");
  });
});

describe("the files beside a run that takes the requirements", () => {
  const panel = () => document.querySelector(".bid-panel") as HTMLElement;
  const files = (being_read: boolean) => [
    doc("rfp.pdf", { being_read, extraction_state: "not_read" }),
    doc("scope.docx", { being_read, extraction_state: "not_read" }),
  ];
  const message = async () => {
    await act(async () => stream().onmessage?.(new MessageEvent("message")));
    await wait(ROUND_GAP_MS);
  };

  it("follow it: read before the list is frozen, being read, and waiting to try again", async () => {
    served = working();
    documents = files(false);
    await show();
    await act(async () => stream().onopen?.());
    await settle();
    expect(panel()).toHaveTextContent("What is on the bid");
    expect(panel()).toHaveTextContent("Read, 12 pages");
    expect(panel()).not.toHaveTextContent("Not in this run");

    // The run has its list. The bid's own answer is the same as before.
    documents = files(true);
    await message();
    expect(panel()).toHaveTextContent("What it is reading");
    expect(panel()).toHaveTextContent("Being read now");

    // The provider did not answer: the api counts a running task's files
    // only, so no file is being read while the task waits.
    documents = files(false);
    api.listWorkflowTasks.mockResolvedValue([
      { id: "t1", retrying: true, waiting_on_provider: true, retry_due_at: "2026-12-18T06:33:00Z" },
    ] as never);
    await message();
    expect(largeLine()).toHaveTextContent("TenderOS is waiting on the AI provider.");
    expect(panel()).toHaveTextContent("What is on the bid");
    expect(panel()).toHaveTextContent("Read, 12 pages");
    expect(panel()).not.toHaveTextContent("Not in this run");
  });
});

describe("Cancel this run", () => {
  it("asks first, cancels, and then shows the run as cancelled", async () => {
    served = working();
    await show();
    api.cancelWorkflowRun.mockImplementation(async () => {
      served = cancelled();
      return {} as never;
    });
    await press(button("Cancel this run"));
    expect(api.cancelWorkflowRun).not.toHaveBeenCalled();
    const question = screen.getByRole("group", { name: "Cancel this run?" });

    await press(within(question).getByRole("button", { name: "Cancel the run" }));
    expect(api.cancelWorkflowRun).toHaveBeenCalledExactlyOnceWith("run-1");
    expect(largeLine()).toHaveTextContent("This run was cancelled.");
    noButton("Cancel this run");
    expect(announce).toHaveBeenCalledExactlyOnceWith("This run was cancelled.");
  });
});

describe("what the Bid page says aloud", () => {
  it("says the large line once when it changes, and nothing for a round that changes nothing", async () => {
    served = atTheirReview();
    await show();
    expect(largeLine()).toHaveTextContent("Meera Iyer has the next move.");
    // The stream opens: a second read, of the same bid.
    await act(async () => stream().onopen?.());
    await settle();
    expect(api.getTender).toHaveBeenCalledTimes(2);
    expect(announce).not.toHaveBeenCalled();

    // The review is decided, and the next step has not begun.
    served = bid({ ...atTheirReview(), open_gate: null });
    await act(async () => stream().onmessage?.(new MessageEvent("message")));
    await wait(ROUND_GAP_MS);
    const moving = "TenderOS is moving on to the next step. Nothing for you to do now.";
    expect(largeLine()).toHaveTextContent(moving);
    expect(announce).toHaveBeenCalledExactlyOnceWith(moving);

    await act(async () => stream().onmessage?.(new MessageEvent("message")));
    await wait(ROUND_GAP_MS);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it("says nothing for a count that moves", async () => {
    served = working(12);
    await show();
    expect(now()).toHaveTextContent("12 of 30 parts read for requirements");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "12");

    // No message: progress writes none. The page's own poll brings it.
    served = working(13);
    await wait(POLL_FIRST_DELAY_MS + ROUND_GAP_MS);
    expect(now()).toHaveTextContent("13 of 30 parts read for requirements");
    expect(announce).not.toHaveBeenCalled();
  });
});

describe("a file that could not be read", () => {
  const BAD = doc("Annexure_B.pdf", {
    id: "doc-bad",
    parse_status: "failed",
    failure_code: "FILE_PROTECTED",
    failure_message: "The file is password-protected. Upload a copy without a password.",
    page_count: null,
  });

  beforeEach(() => {
    served = bid({ id: "b1", name: "Port bid", documents: { total: 2, parsed: 1, failed: 1 } });
    documents = [doc("rfp.pdf"), BAD];
  });

  it("names it, with Replace and Remove, for a person who may put it right", async () => {
    await show();
    expect(largeLine()).toHaveTextContent("Asha, one file could not be read.");
    expect(now()).toHaveTextContent(
      "Annexure_B.pdf is protected with a password. Replace it with a copy that opens without one, or remove it. The other one is ready.",
    );
    expect(button("Replace the file")).toBeEnabled();
    expect(button("Remove it")).toBeEnabled();
    // The failed file is first in the panel.
    const names = [...document.querySelectorAll(".bid-panel__file-name")].map((n) => n.textContent);
    expect(names).toEqual(["Annexure_B.pdf", "rfp.pdf"]);
  });

  it("removes it only after asking, then shows the bid without it", async () => {
    await show();
    api.removeDocument.mockImplementation(async () => {
      served = bid({ id: "b1", name: "Port bid", documents: { total: 1, parsed: 1, failed: 0 } });
      documents = [doc("rfp.pdf")];
    });
    await press(button("Remove it"));
    expect(api.removeDocument).not.toHaveBeenCalled();
    const question = screen.getByRole("group", { name: "Remove Annexure_B.pdf?" });
    expect(question).toHaveAccessibleDescription("It leaves this bid. You can add it again later.");

    await press(within(question).getByRole("button", { name: "Remove the file" }));
    expect(api.removeDocument).toHaveBeenCalledExactlyOnceWith("doc-bad");
    expect(largeLine()).toHaveTextContent("Ready when you are, Asha.");
    expect(screen.queryByRole("group", { name: "Remove Annexure_B.pdf?" })).toBeNull();
    // The button the person pressed has left: focus is on the large line.
    expect(document.activeElement).toBe(largeLine());
  });

  it("keeps the file when the person says so", async () => {
    await show();
    await press(button("Remove it"));
    await press(button("Keep it"));
    expect(api.removeDocument).not.toHaveBeenCalled();
    expect(screen.queryByRole("group")).toBeNull();
    expect(button("Remove it")).toBeEnabled();
  });

  it.each<[string, unknown, string]>([
    [
      "DOCUMENT_IN_USE",
      new ApiError(409, { error: { code: "DOCUMENT_IN_USE" } }),
      "Part of the bid rests on this file, so it cannot be removed. Replace it instead.",
    ],
    [
      "DOCUMENT_RESTRICTED",
      new ApiError(403, { error: { code: "DOCUMENT_RESTRICTED" } }),
      "Your role cannot remove this file.",
    ],
    ["a 404", new ApiError(404, {}), "This file is no longer on the bid."],
    ["a 500", new ApiError(500, {}), "TenderOS could not remove the file (500)."],
    [
      "no answer",
      new TypeError("Failed to fetch"),
      "TenderOS could not be reached, so the file was not removed.",
    ],
  ])("says why the api refused to remove it: %s", async (_what, error, words) => {
    await show();
    api.removeDocument.mockRejectedValue(error);
    await press(button("Remove it"));
    await press(button("Remove the file"));
    const question = screen.getByRole("group", { name: "Remove Annexure_B.pdf?" });
    expect(within(question).getByRole("alert")).toHaveTextContent(words);
    expect(largeLine()).toHaveTextContent("one file could not be read");
  });

  it("sends a replacement through the shell's uploads, as a file is sent", async () => {
    const uploads = uploadsWith([]);
    await show({ uploads });
    const replacer = ownInputs().find((input) => !input.multiple)!;
    const clicked = vi.spyOn(replacer, "click").mockImplementation(() => {});
    await press(button("Replace the file"));
    expect(clicked).toHaveBeenCalledTimes(1);

    const file = new File(["x"], "Annexure_B_open.pdf");
    await act(async () => void fireEvent.change(replacer, { target: { files: [file] } }));
    expect(uploads.replace).toHaveBeenCalledExactlyOnceWith(
      { tenderId: "b1", bidName: "Port bid", organizationId: "org-1" },
      { id: "doc-bad", filename: "Annexure_B.pdf" },
      file,
    );
    expect(uploads.add).not.toHaveBeenCalled();
  });

  it("offers no Replace and no Remove for a kind the role is refused, and says who can", async () => {
    documents = [doc("rfp.pdf"), { ...BAD, filename: "Rates.xlsx", doc_type: "pricing_workbook" }];
    await show({ me: asha("proposal_writer", WRITER) });
    noButton("Replace the file");
    noButton("Remove it");
    expect(largeLine()).toHaveTextContent("One file could not be read.");
    expect(document.querySelectorAll("mark")).toHaveLength(0);
    expect(now()).toHaveTextContent(
      "Rates.xlsx is protected with a password. A bid manager, a commercial reviewer or an admin can replace or remove it.",
    );
    expect(within(now()).getByRole("link", { name: "See the documents" })).toHaveAttribute(
      "href",
      "/tenders/b1/documents",
    );
  });

  it("offers neither to a person who may not add files", async () => {
    await show({ me: asha("talent_reviewer", TALENT) });
    noButton("Replace the file");
    noButton("Remove it");
    expect(now()).toHaveTextContent("Nothing for you to do now, Asha.");
  });
});

describe("a bid with no documents", () => {
  it("adds the chosen files through the shell's uploads", async () => {
    served = bid({ id: "b1", name: "Port bid" });
    documents = [];
    const uploads = uploadsWith([]);
    await show({ uploads });
    expect(largeLine()).toHaveTextContent("Asha, this bid needs its documents.");
    expect(now()).toHaveTextContent("Or drop them here");

    const chooser = ownInputs().find((input) => input.multiple)!;
    const clicked = vi.spyOn(chooser, "click").mockImplementation(() => {});
    await press(button("Choose the documents"));
    expect(clicked).toHaveBeenCalledTimes(1);

    const files = [new File(["x"], "rfp.pdf"), new File(["y"], "scope.docx")];
    await act(async () => void fireEvent.change(chooser, { target: { files } }));
    expect(uploads.add).toHaveBeenCalledExactlyOnceWith(
      { tenderId: "b1", bidName: "Port bid", organizationId: "org-1" },
      files,
    );
  });
});

describe("the Bid page before it has a bid to show", () => {
  it("shows a busy page with no heading while the first read is out", async () => {
    api.getTender.mockReturnValue(new Promise(() => {}));
    await show();
    expect(document.querySelector("main")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryAllByRole("heading")).toEqual([]);
  });

  it("says the bid could not be opened when the first read fails, and Check again reads", async () => {
    api.getTender.mockRejectedValueOnce(new ApiError(500, {}));
    await show();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "This bid could not be opened",
    );
    expect(screen.getByText("TenderOS could not be reached just now.")).toBeInTheDocument();

    await press(button("Check again"));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Port operations platform");
  });

  it.each<[string, ApiError]>([
    ["a bid that is not there (404)", new ApiError(404, { detail: "Not found" })],
    [
      "a bid in an organisation the person is not in (403 ORG_ACCESS_DENIED)",
      new ApiError(403, { error: { code: "ORG_ACCESS_DENIED" } }),
    ],
  ])("says the bid is not here for %s", async (_what, error) => {
    api.getTender.mockRejectedValue(error);
    await show();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("This bid is not here");
    expect(
      screen.getByText(
        "It may have been removed, or it belongs to an organisation you are not in.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See your bids" })).toHaveAttribute("href", "/bids");
    // Not a failed read: nothing to try again.
    expect(screen.queryByText("This bid could not be opened")).toBeNull();
    noButton("Check again");
    // And nothing else is asked for.
    expect(api.listDocuments).not.toHaveBeenCalled();
  });

  it("treats any other 403, a role's among them, as a read that failed", async () => {
    api.getTender.mockRejectedValue(new ApiError(403, { error: { code: "ROLE_NOT_PERMITTED" } }));
    await show();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "This bid could not be opened",
    );
  });
});

describe("the Bid page when a read fails after it has shown", () => {
  const STALE = "This page may be out of date. TenderOS could not be reached just now.";

  it("keeps what it shows, says it may be out of date, and Check again clears it", async () => {
    served = atTheirReview();
    await show();
    api.getTender.mockRejectedValueOnce(new ApiError(500, {}));
    await act(async () => stream().onopen?.());
    await settle();
    expect(screen.getByText(STALE)).toBeInTheDocument();
    expect(largeLine()).toHaveTextContent("Meera Iyer has the next move.");

    const notice = document.querySelector(".bid-notice") as HTMLElement;
    await press(within(notice).getByRole("button", { name: "Check again" }));
    expect(screen.queryByText(STALE)).toBeNull();
  });

  // A press whose button then goes: focus is on the large line, not lost to
  // the top of the page.
  async function pressOnKeyboard(within_: string) {
    const again = within(document.querySelector(within_) as HTMLElement).getByRole("button", {
      name: "Check again",
    });
    again.focus();
    expect(again).toHaveFocus();
    await press(again);
    expect(again).not.toBeInTheDocument();
  }

  it("moves focus to the large line when Check again goes with the notice", async () => {
    served = atTheirReview();
    await show();
    api.getTender.mockRejectedValueOnce(new ApiError(500, {}));
    await act(async () => stream().onopen?.());
    await settle();
    await pressOnKeyboard(".bid-notice");
    expect(largeLine()).toHaveFocus();
  });

  it("moves focus to the large line when Check again goes with the notice that it stopped", async () => {
    served = working();
    await show();
    // 15 minutes with no change.
    for (let minute = 0; minute < 16; minute += 1) await wait(60_000);
    expect(document.querySelector(".bid-notice")).toHaveTextContent("stopped");
    await pressOnKeyboard(".bid-notice");
    expect(largeLine()).toHaveFocus();
  });

  it("moves focus to the large line when Check again goes from under the steps", async () => {
    served = atTheirReview();
    api.listGates.mockRejectedValueOnce(new ApiError(500, {}));
    await show();
    await pressOnKeyboard(".bid-trail");
    expect(largeLine()).toHaveFocus();
  });

  // This panel reads for itself, so it redraws while the page does not.
  it("moves focus to the large line when Check again goes from Start with this one", async () => {
    served = { ...atTheirReview(), open_gate: complianceGate() };
    gates = [gate("compliance_review", "pending", { summary: complianceGate().summary })];
    api.listCompliance.mockRejectedValueOnce(new ApiError(500, {}));
    await show();
    let answer = () => {};
    api.listCompliance.mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve([]))),
    );
    // At once, while it reads, and still when it has answered.
    await pressOnKeyboard(".bid-panel");
    expect(largeLine()).toHaveFocus();
    await act(async () => answer());
    await settle();
    expect(document.querySelector(".bid-panel")).not.toHaveTextContent("could not be read");
    expect(largeLine()).toHaveFocus();
  });

  it("keeps the word sign-off whole in the large line, and its text as it was", async () => {
    served = bid({
      id: "b1",
      documents: THREE_READ,
      phase: { number: 3, label: "Submission" },
      run: run({ status: "waiting_for_human", step: "awaiting_final_approval" }),
      open_gate: open(
        "final_readiness",
        { ready: false, blocker_count: 2, counts: null },
        { can_decide: true },
      ),
    });
    await show({ me: asha("approver", APPROVER) });
    expect(largeLine().textContent).toBe("Asha, the sign-off needs you.");
    expect(largeLine().querySelector("mark .bid-now__whole")).toHaveTextContent(/^sign-off$/);
  });

  it("leaves focus where the person has moved it", async () => {
    served = atTheirReview();
    api.listGates.mockRejectedValueOnce(new ApiError(500, {}));
    await show();
    const steps = document.querySelector(".bid-trail") as HTMLElement;
    const again = within(steps).getByRole("button", { name: "Check again" });
    again.focus();
    const documentsStep = within(steps).getByRole("link", { name: "Documents" });
    documentsStep.focus();
    await press(again);
    expect(again).not.toBeInTheDocument();
    expect(documentsStep).toHaveFocus();
  });

  it("shows no notice while the stream is down and the reads still answer", async () => {
    served = working();
    await show();
    await act(async () => stream().onopen?.());
    await settle();
    await act(async () => stream().onerror?.());
    await wait(POLL_FIRST_DELAY_MS + ROUND_GAP_MS);
    expect(screen.queryByText(STALE)).toBeNull();
    expect(screen.queryByText(/Live updates/)).toBeNull();
  });

  it("shows the bid when its documents could not be read, and says so in their panel", async () => {
    api.listDocuments.mockRejectedValue(new ApiError(500, {}));
    await show();
    expect(largeLine()).toHaveTextContent("Ready when you are, Asha.");
    const panel = document.querySelector(".bid-panel") as HTMLElement;
    expect(panel).toHaveTextContent("This could not be read just now.");

    api.listDocuments.mockImplementation(async () => documents);
    await press(within(panel).getByRole("button", { name: "Check again" }));
    expect(document.querySelector(".bid-panel")).toHaveTextContent("rfp.pdf");
  });

  it("shows the bid when its reviews could not be read, and says so under the steps", async () => {
    served = atTheirReview();
    api.listGates.mockRejectedValue(new ApiError(500, {}));
    await show();
    expect(largeLine()).toHaveTextContent("Meera Iyer has the next move.");
    const steps = document.querySelector(".bid-trail") as HTMLElement;
    expect(steps).toHaveTextContent("The reviews could not be read just now.");
    expect(document.querySelector(".bid-panel")).toHaveTextContent(
      "This could not be read just now.",
    );
    // The steps the bid alone can tell are still there.
    expect(within(steps).getAllByRole("listitem")).toHaveLength(8);
  });

  it("offers the spend cap's decision only once the review itself is read", async () => {
    served = atTheSpendCap(true);
    api.listGates.mockRejectedValueOnce(new ApiError(500, {}));
    await show();
    expect(largeLine()).toHaveTextContent("Asha, this run has reached its spend cap.");
    noButton("Approve and carry on");
    expect(now()).toHaveTextContent("This could not be read just now.");

    gates = [gate("cost_budget", "pending", { gate_id: "gate-1", summary: COST })];
    const again = within(document.querySelector(".bid-now__say") as HTMLElement).getByRole(
      "button",
      { name: "Check again" },
    );
    await press(again);
    expect(button("Approve and carry on")).toBeEnabled();
    expect(button("Stop the bid")).toBeEnabled();
  });
});

describe("the start-to-finish line on the page", () => {
  it("has eight steps, each with its hidden word, and marks the one that is now", async () => {
    served = atTheirReview();
    gates = [
      gate("requirement_review", "approved", {
        summary: requirementGate().summary,
        decided_by_name: "Asha Rao",
      }),
      gate("compliance_review", "pending", {
        gate_id: "gate-1",
        summary: complianceGate().summary,
        requested_at: "2026-12-18T04:42:00Z",
      }),
    ];
    await show();
    const steps = within(document.querySelector(".bid-trail") as HTMLElement).getAllByRole(
      "listitem",
    );
    expect(steps).toHaveLength(8);
    const said = steps.map((step) => step.querySelector(".visually-hidden")?.textContent);
    expect(said).toEqual([
      "Done: ",
      "Done: ",
      "Now: ",
      "Later: ",
      "Later: ",
      "Later: ",
      "Later: ",
      "Later: ",
    ]);
    const current = steps.filter((step) => step.getAttribute("aria-current") === "step");
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent("Compliance");
  });
});

describe("opened by another page", () => {
  it("puts focus on the large line and says the one thing it was given, once", async () => {
    await show({ given: arriving("Saved.") });
    expect(largeLine()).toHaveFocus();
    expect(announce.mock.calls).toEqual([["Saved."]]);
    // Taken: a reload is an ordinary visit.
    expect(screen.getByTestId("state")).toHaveTextContent("null");
    await wait(60_000);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it("says the large line when it was given nothing to say", async () => {
    await show({ given: arriving(null) });
    expect(largeLine()).toHaveFocus();
    expect(announce.mock.calls).toEqual([["Ready when you are, Asha."]]);
  });

  it("does neither on a plain visit, or for a state that is not its own", async () => {
    await show({ given: { from: "/bids" } });
    expect(document.body).toHaveFocus();
    expect(announce).not.toHaveBeenCalled();
    expect(screen.getByTestId("state")).toHaveTextContent("/bids");
  });
});

// Its words are bidWords.test.ts's, and what counts as known signOffNow's. Here:
// every place on the page says the same, and says it from the newest report.
describe("an open sign-off", () => {
  const CHANGED = /The bid has changed since TenderOS last worked out what blocks the sign-off\./;
  const NOTICE = "Saved. The final check has to run again before the sign-off.";
  // The review itself said that nothing blocked it, when it opened.
  const atTheSignOff = (state_version = 1, overrides: object = {}) =>
    bid({
      id: "b1",
      name: "Port operations platform",
      state_version,
      documents: THREE_READ,
      phase: { number: 3, label: "Submission" },
      run: run({ status: "waiting_for_human", step: "awaiting_final_approval" }),
      open_gate: open(
        "final_readiness",
        { ready: true, blocker_count: 0, counts: null },
        { can_decide: true, ...overrides },
      ),
    });
  const about = (tender_state_version: number, blocked = 0) =>
    report(blocked, { tender_state_version });
  const me = asha("approver", APPROVER);
  const panel = () => document.querySelector(".bid-panel") as HTMLElement;
  const step = () => document.querySelector('.bid-trail [aria-current="step"]') as HTMLElement;

  beforeEach(() => {
    served = atTheSignOff();
    gates = [
      gate("final_readiness", "pending", {
        gate_id: "gate-1",
        summary: { ready: true, blockers: [], counts: null, degraded_stages: [] },
      }),
    ];
    api.getReadiness.mockResolvedValue(about(1));
  });

  it("says what blocks it from the report, in every place at once", async () => {
    api.getReadiness.mockResolvedValue(about(1, 2));
    await show({ me });
    expect(largeLine()).toHaveTextContent("Asha, the sign-off needs you.");
    expect(now()).toHaveTextContent("Two things block the sign-off.");
    expect(panel()).toHaveTextContent("REQ-001 has no answer yet.");
    expect(panel()).toHaveTextContent("And one more on the sign-off page");
    expect(step()).toHaveTextContent("2 blockers. Waiting for you.");
  });

  it("claims nothing in any place once the bid has changed since the report", async () => {
    served = atTheSignOff(2);
    await show({ me });
    expect(largeLine()).toHaveTextContent("Asha, the sign-off needs you.");
    expect(now()).toHaveTextContent(CHANGED);
    expect(screen.getByRole("link", { name: "Open the sign-off" })).toBeInTheDocument();
    expect(within(now()).getByRole("link", { name: "See the final check" })).toBeInTheDocument();
    expect(panel()).toHaveTextContent("Not known since the bid changed");
    expect(step()).toHaveTextContent("The bid has changed. Waiting for you.");
    expect(document.body).not.toHaveTextContent(/Nothing blocks|ready to sign off/);
  });

  it("says the same to a person who cannot decide it, after whose move it is", async () => {
    served = atTheSignOff(2, { can_decide: false });
    await show({ me: asha("talent_reviewer", TALENT) });
    expect(largeLine()).toHaveTextContent("Meera Iyer has the next move.");
    expect(now()).toHaveTextContent(/Waiting since 10:12 IST today\. The bid has changed since/);
  });

  it("sees a colleague's final check end, by reading the report every 30 seconds", async () => {
    served = atTheSignOff(2);
    const older = (final_check_current: boolean) =>
      report(0, { tender_state_version: 1, final_check_current });
    api.getReadiness.mockResolvedValue(older(false));
    await show({ me });
    expect(now()).toHaveTextContent("No complete final check has seen the bid as it is now");
    expect(api.getReadiness).toHaveBeenCalledTimes(1);
    await wait(29_000);
    expect(api.getReadiness).toHaveBeenCalledTimes(1);
    await wait(1_000);
    expect(api.getReadiness).toHaveBeenCalledTimes(2);

    // Out of sight it rests.
    const seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await wait(120_000);
    expect(api.getReadiness).toHaveBeenCalledTimes(2);
    seen.mockRestore();
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await settle();
    expect(api.getReadiness).toHaveBeenCalledTimes(3);

    api.getReadiness.mockResolvedValue(older(true));
    await wait(30_000);
    expect(now()).toHaveTextContent("The final check has run on the bid as it is now.");
    const reads = api.getReadiness.mock.calls.length;
    await wait(300_000);
    expect(api.getReadiness).toHaveBeenCalledTimes(reads);
  });

  it("stops after 15 minutes in which no check has ended", async () => {
    served = atTheSignOff(2);
    api.getReadiness.mockResolvedValue(
      report(0, { tender_state_version: 1, final_check_current: false }),
    );
    await show({ me });
    await wait(16 * 60_000);
    const reads = api.getReadiness.mock.calls.length;
    expect(reads).toBeLessThanOrEqual(31);
    await wait(10 * 60_000);
    expect(api.getReadiness).toHaveBeenCalledTimes(reads);
  });

  it("shows loading lines until the report is read, and no large line that changes", async () => {
    let answer: (one: ReturnType<typeof report>) => void = () => {};
    api.getReadiness.mockImplementation(() => new Promise((give) => (answer = give)));
    await show({ me });
    expect(largeLine()).toBeNull();
    expect(document.body).not.toHaveTextContent(/blocks the sign-off/);
    await act(async () => answer(about(1)));
    await settle();
    expect(largeLine()).toHaveTextContent("Asha, the bid is ready to sign off.");
    expect(announce).not.toHaveBeenCalled();
  });

  it("keeps the whole page while a changed bid's report is read, then moves on at once", async () => {
    await show({ me });
    expect(now()).toHaveTextContent("Nothing blocks the sign-off.");
    let answer: (one: ReturnType<typeof report>) => void = () => {};
    api.getReadiness.mockImplementation(() => new Promise((give) => (answer = give)));
    served = atTheSignOff(2);
    await wait(10_000);
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(now()).toHaveTextContent("Nothing blocks the sign-off.");
    await act(async () => answer(about(1)));
    await settle();
    expect(now()).toHaveTextContent(CHANGED);
  });

  it("reads the bid again when the report is about a newer one", async () => {
    api.getTender.mockResolvedValueOnce(atTheSignOff(1));
    served = atTheSignOff(2);
    api.getReadiness.mockResolvedValue(about(2, 1));
    await show({ me });
    expect(largeLine()).toBeNull();
    await wait(ROUND_GAP_MS);
    expect(now()).toHaveTextContent("One thing blocks the sign-off.");
  });

  it("says when it opened, and offers to read it, when the report cannot be read", async () => {
    api.getReadiness.mockRejectedValueOnce(new ApiError(500, {}));
    await show({ me });
    expect(now()).toHaveTextContent("When it opened, nothing blocked the sign-off.");
    expect(panel()).toHaveTextContent("Nothing when it opened");
    const unread = screen.getByText("What blocks the sign-off now could not be read.");
    expect(unread).toBeInTheDocument();
    const again = within(now()).getByRole("button", { name: "Check again" });
    again.focus();
    await press(again);
    expect(unread).not.toBeInTheDocument();
    expect(now()).toHaveTextContent("Nothing blocks the sign-off.");
    expect(largeLine()).toHaveFocus();
  });

  it("keeps the page when a later read fails, and says it may be out of date", async () => {
    await show({ me });
    api.getReadiness.mockRejectedValueOnce(new ApiError(500, {}));
    await wait(10_000);
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(now()).toHaveTextContent("Nothing blocks the sign-off.");
    expect(now()).toHaveTextContent("This may be out of date.");
  });

  it("is read when the page opens and on coming back, and never in the page's rounds", async () => {
    await show({ me });
    await act(async () => stream().onopen?.());
    await settle();
    await act(async () => stream().onmessage?.(new MessageEvent("message", { data: "{}" })));
    await wait(60_000);
    expect(api.getTender.mock.calls.length).toBeGreaterThan(1);
    expect(api.getReadiness).toHaveBeenCalledTimes(1);
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(api.getReadiness).toHaveBeenCalledTimes(2);
  });

  it("is read by every Check again, also one that is there for another read", async () => {
    await show({ me });
    api.getTender.mockRejectedValueOnce(new ApiError(500, {}));
    await act(async () => stream().onopen?.());
    await settle();
    expect(api.getReadiness).toHaveBeenCalledTimes(1);
    api.getReadiness.mockResolvedValue(about(1, 1));
    const notice = document.querySelector(".bid-notice") as HTMLElement;
    await press(within(notice).getByRole("button", { name: "Check again" }));
    expect(api.getReadiness).toHaveBeenCalledTimes(2);
    expect(now()).toHaveTextContent("One thing blocks the sign-off.");
  });

  it("is never read at another review", async () => {
    served = atTheirReview();
    await show();
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(api.getReadiness).not.toHaveBeenCalled();
  });

  it("keeps what a save did to the check on the page, said once, until it is known", async () => {
    served = atTheSignOff(2);
    await show({ me, given: arriving(NOTICE, true) });
    expect(screen.getByText(NOTICE).closest("[role]")).toBeNull();
    const link = screen.getByRole("link", { name: "Open the final check" });
    expect(link).toHaveAttribute("href", "/tenders/b1/redteam");
    expect(announce.mock.calls).toEqual([[NOTICE]]);
    expect(largeLine()).toHaveFocus();
    // Taken from the address: a reload is an ordinary visit.
    expect(screen.getByTestId("state")).toHaveTextContent("null");

    // A new report counts the change: the notice is over.
    api.getReadiness.mockResolvedValue(about(2));
    await wait(10_000);
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(now()).toHaveTextContent("Nothing blocks the sign-off.");
  });

  it("shows no notice for a save that did nothing to the check", async () => {
    await show({ me, given: arriving("Saved.") });
    expect(announce.mock.calls).toEqual([["Saved."]]);
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(screen.queryByRole("link", { name: "Open the final check" })).toBeNull();
  });

  it("asks nine requests of the api on opening", async () => {
    await show({ me });
    await act(async () => stream().onopen?.());
    await settle();
    await wait(60_000);
    // The bid twice (again once the stream is open), its documents, its
    // history, its reviews, a ticket, the stream, the background checks and
    // the report. The role table is read once a session.
    expect({
      bid: api.getTender.mock.calls.length,
      rest: [
        api.listDocuments,
        api.getBidHistory,
        api.listGates,
        api.mintWorkflowEventsTicket,
        api.getReadiness,
      ].map((one) => one.mock.calls.length),
      streams: FakeEventSource.instances.length,
    }).toEqual({ bid: 2, rest: [1, 1, 1, 1, 1], streams: 1 });
  });
});

describe("Edit details, at the top", () => {
  it("is there for a person who may edit a bid, and for nobody else", async () => {
    await show();
    expect(screen.getByRole("link", { name: "Edit details" })).toHaveAttribute(
      "href",
      "/tenders/b1/edit",
    );
    cleanup();
    await show({ me: asha("proposal_writer", WRITER) });
    expect(screen.queryByRole("link", { name: "Edit details" })).toBeNull();
  });
});

describe("the pack, on a bid that is signed off", () => {
  const LINE = "It is signed off, Asha. Now send it in.";
  const build = (status: "running" | "succeeded" | "failed", error_message: string | null = null) =>
    ({ operation_id: "op-1", tender_id: "b1", status, error_message }) as OperationResponse;
  // The next answer to a build that is being followed.
  const nextAnswer = async () => {
    await wait(3_000);
    await settle();
  };

  beforeEach(() => {
    served = signedOff();
    gates = [approvedSignOff()];
    api.requestSubmissionPack.mockResolvedValue(build("running"));
    api.getOperation.mockResolvedValue(build("running"));
  });

  it("is made here, stays said once, and keeps focus on the page all the way", async () => {
    await show();
    expect(largeLine()).toHaveTextContent(LINE);
    const make = button("Make the pack");
    make.focus();
    await press(make);
    // The same element, at work: focus has not moved.
    expect(make).toHaveFocus();
    expect(make).toHaveTextContent("Making the pack");
    expect(now()).toHaveTextContent("You can leave this page.");
    expect(announce).not.toHaveBeenCalled();

    api.getOperation.mockResolvedValue(build("succeeded"));
    api.getSubmissionPack.mockResolvedValue(pack());
    await nextAnswer();
    expect(largeLine()).toHaveTextContent(LINE);
    expect(button("Download the pack")).toBeEnabled();
    expect(now()).toHaveTextContent(/The pack is ready\. Asha Rao made it at 11:42 (IST )?today\./);
    expect(largeLine()).toHaveFocus();
    expect(announce.mock.calls).toEqual([["The pack is ready."]]);
    // The build is a row of the history.
    expect(api.getBidHistory).toHaveBeenCalledTimes(2);
  });

  it("says the new large line, and only that, when the pack changes it", async () => {
    await show();
    await press(button("Make the pack"));
    api.getOperation.mockResolvedValue(build("succeeded"));
    api.getSubmissionPack.mockResolvedValue(
      pack({ state: "changed_since_sign_off", changed_files: ["proposal.docx", "team.xlsx"] }),
    );
    await nextAnswer();
    const line = "Asha, read these two again before you send it in.";
    expect(largeLine()).toHaveTextContent(line);
    expect(announce.mock.calls).toEqual([[line]]);

    const panel = document.querySelector(".bid-panel") as HTMLElement;
    expect(within(panel).getByRole("heading")).toHaveTextContent("Against what was signed off");
    const changed = [...panel.querySelectorAll(".bid-panel__row--changed")];
    expect(changed.map((row) => row.textContent)).toEqual([
      "ProposalChanged since",
      "TeamChanged since",
    ]);
  });

  it("says why it was not made, and the button is there to try again", async () => {
    await show();
    await press(button("Make the pack"));
    api.getOperation.mockResolvedValue(build("failed", "The storage could not be reached."));
    await nextAnswer();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The pack was not made. The storage could not be reached.",
    );
    expect(button("Make the pack")).toBeEnabled();
    // The alert says it: nothing else does.
    expect(announce).not.toHaveBeenCalled();
  });

  it("shows loading lines and no large line until the pack is read, and says nothing then", async () => {
    let answer: (one: null) => void = () => {};
    api.getSubmissionPack.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await show({ given: arriving("Saved.") });
    expect(largeLine()).toBeNull();
    expect(now()).toHaveAttribute("aria-busy", "true");
    expect(announce).not.toHaveBeenCalled();
    await act(async () => answer(null));
    await settle();
    expect(largeLine()).toHaveTextContent(LINE);
    // What the page was opened with waits for the line too.
    expect(largeLine()).toHaveFocus();
    expect(announce.mock.calls).toEqual([["Saved."]]);
  });

  it("keeps the review until the pack is read as the bid is signed off, then finds focus a place", async () => {
    // The sign-off happens while the page is open, on another screen.
    served = atTheirReview();
    api.getTender.mockImplementation(async () => served);
    await show();
    await act(async () => stream().onopen?.());
    const see = screen.getByRole("link", { name: "See the answers" });
    see.focus();
    let answer: (one: null) => void = () => {};
    api.getSubmissionPack.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    served = signedOff();
    await act(async () => stream().onmessage?.(new MessageEvent("message")));
    await wait(ROUND_GAP_MS);
    // The page is never emptied: what it showed stays, whole, until then.
    expect(api.getSubmissionPack).toHaveBeenCalledTimes(1);
    expect(see).toHaveFocus();
    expect(largeLine()).not.toHaveTextContent(LINE);
    expect(announce).not.toHaveBeenCalled();
    await act(async () => answer(null));
    await settle();
    expect(see).not.toBeInTheDocument();
    expect(largeLine()).toHaveFocus();
    expect(announce.mock.calls).toEqual([[LINE]]);
  });

  it("keeps what it shows when the pack cannot be read again, and says so", async () => {
    api.getSubmissionPack.mockResolvedValueOnce(pack());
    await show();
    api.getSubmissionPack.mockRejectedValueOnce(new ApiError(500, {}));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(button("Download the pack")).toBeEnabled();
    expect(now()).toHaveTextContent("The pack may have changed.");
    api.getSubmissionPack.mockResolvedValue(pack());
    const again = within(now()).getByRole("button", { name: "Check again" });
    again.focus();
    await press(again);
    expect(now()).not.toHaveTextContent("The pack may have changed.");
    expect(largeLine()).toHaveFocus();
  });

  it("is never asked for by a role that may not see it", async () => {
    await show({ me: asha("proposal_writer", WRITER) });
    expect(largeLine()).toHaveTextContent("This bid is signed off.");
    expect(api.getSubmissionPack).not.toHaveBeenCalled();
    expect(api.getActiveOperation).not.toHaveBeenCalled();
  });

  it("is not asked for on a bid that is not signed off", async () => {
    served = working();
    await show();
    expect(api.getSubmissionPack).not.toHaveBeenCalled();
    expect(api.getActiveOperation).not.toHaveBeenCalled();
  });
});

// How a bid ends, from the page itself. closeBid.test.ts has every failure and
// closedWords.test.ts every sentence; here they are on the page, with focus,
// what is said aloud, and what is shown while the reads are out. The made-up
// api keeps the status it is given, and writes the history's row for it.
describe("marking the bid", () => {
  const KEY = {
    submitted: "bid_marked_submitted",
    won: "bid_marked_won",
    lost: "bid_marked_lost",
    withdrawn: "bid_marked_withdrawn",
    created: "bid_reopened",
  } as const;
  let rows: ReturnType<typeof entry>[];
  const mark = (status: TenderStatus, by = ASHA) => {
    served = { ...served, status, state_version: served.state_version + 1 };
    rows = [entry({ [KEY[status]]: 1 }, { at: new Date().toISOString(), actor: by }), ...rows];
  };

  beforeEach(() => {
    rows = [];
    served = signedOff({ submission_due_at: "2026-12-20T15:00:00+05:30", due_time_set: true });
    gates = [approvedSignOff()];
    api.getBidHistory.mockImplementation(async () => ({ entries: rows, next_cursor: null }));
    api.updateTender.mockImplementation(async (_id, body) => {
      mark(body.status!);
      return served;
    });
  });

  const shownAs = (status: TenderStatus, by = ASHA) => {
    mark(status, by);
    return show();
  };
  const choices = () => screen.queryByRole("group", { name: "What should it say instead?" });
  const CHANGE = "Marked by mistake? Change it";

  it("marks it submitted with one press, moves focus to the new line and says it once", async () => {
    await show();
    const sent = button("Mark as submitted");
    sent.focus();
    await press(sent);
    expect(api.updateTender.mock.calls).toEqual([["b1", { status: "submitted" }]]);
    expect(largeLine()).toHaveTextContent("This bid is in, Asha.");
    expect(largeLine()).toHaveFocus();
    expect(now()).toHaveTextContent(
      /You marked it submitted at 12:00 (IST )?today, two days before the deadline\./,
    );
    expect(announce.mock.calls).toEqual([["This bid is in, Asha."]]);
    // A signed-off bid's run has ended: nothing to cancel.
    expect(api.cancelWorkflowRun).not.toHaveBeenCalled();
  });

  it("asks six requests of the api for it", async () => {
    await show();
    const all = () =>
      [
        api.getTender,
        api.listDocuments,
        api.listGates,
        api.getBidHistory,
        api.updateTender,
        api.getSubmissionPack,
        api.getActiveOperation,
      ].reduce((sum, one) => sum + one.mock.calls.length, 0);
    const before = all();
    await press(button("Mark as submitted"));
    await wait(60_000);
    expect(all() - before).toBe(6);
  });

  it("keeps the whole page, with its button at work, until the new history is in", async () => {
    await show();
    let answer = () => {};
    api.getBidHistory.mockImplementation(
      () =>
        new Promise((resolve) => (answer = () => resolve({ entries: rows, next_cursor: null }))),
    );
    const sent = button("Mark as submitted");
    sent.focus();
    await press(sent);
    expect(served.status).toBe("submitted");
    expect(largeLine()).toHaveTextContent("It is signed off, Asha. Now send it in.");
    expect(sent).toHaveTextContent("Marking it submitted");
    expect(sent).toHaveFocus();
    // A second press sends nothing.
    await press(sent);
    expect(api.updateTender).toHaveBeenCalledTimes(1);
    await act(async () => answer());
    await settle();
    expect(largeLine()).toHaveTextContent("This bid is in, Asha.");
    expect(largeLine()).toHaveFocus();
    expect(announce.mock.calls).toEqual([["This bid is in, Asha."]]);
  });

  it("goes from submitted to won, with the win in the band and the pack to download", async () => {
    api.getSubmissionPack.mockResolvedValue(pack());
    await shownAs("submitted");
    expect(api.getSubmissionPack).not.toHaveBeenCalled();
    await press(button("We won"));
    expect(largeLine()).toHaveTextContent("Your team won this one.");
    expect(largeLine().querySelector("mark")).toHaveTextContent("won this one");
    expect(button("Download the pack")).toBeEnabled();
    expect(api.getSubmissionPack).toHaveBeenCalledTimes(1);
    expect(announce.mock.calls).toEqual([["Your team won this one."]]);
  });

  it("goes from submitted to lost, and opens it again", async () => {
    await shownAs("submitted");
    await press(button("We lost"));
    expect(largeLine()).toHaveTextContent("Not this time, Asha.");
    expect(document.querySelector("mark")).toBeNull();
    cleanup();

    served = signedOff({ status: "submitted" });
    await show();
    await press(button("Marked by mistake? Reopen it"));
    expect(api.updateTender).toHaveBeenLastCalledWith("b1", { status: "created" });
    expect(largeLine()).toHaveTextContent("It is signed off, Asha. Now send it in.");
    expect(largeLine()).toHaveFocus();
  });

  it("opens the choices in place, and Escape and Leave it give focus back", async () => {
    await shownAs("won");
    const change = button(CHANGE);
    expect(change).toHaveAttribute("aria-expanded", "false");
    for (const leave of [
      () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }),
      () => {
        // Pressed with focus on it, as a person presses it.
        button("Leave it").focus();
        fireEvent.click(button("Leave it"));
      },
    ]) {
      change.focus();
      await press(change);
      expect(change).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByRole("heading", { name: "What should it say instead?" })).toHaveFocus();
      expect(
        within(choices()!)
          .getAllByRole("button")
          .map((one) => one.textContent),
      ).toEqual(["Leave it", "Submitted, no answer yet", "Lost", "Open the bid again"]);
      await act(async () => leave());
      expect(choices()).toBeNull();
      expect(change).toHaveFocus();
    }
    expect(api.updateTender).not.toHaveBeenCalled();
  });

  it("makes a choice with one press, closes the choices and goes to the new line", async () => {
    await shownAs("won");
    await press(button(CHANGE));
    const lost = within(choices()!).getByRole("button", { name: "Lost" });
    lost.focus();
    await press(lost);
    expect(api.updateTender.mock.calls).toEqual([["b1", { status: "lost" }]]);
    expect(choices()).toBeNull();
    // The button that opened them is still here, and focus is not on it.
    expect(button(CHANGE)).toHaveAttribute("aria-expanded", "false");
    expect(largeLine()).toHaveTextContent("Not this time, Asha.");
    expect(largeLine()).toHaveFocus();
    expect(announce.mock.calls).toEqual([["Not this time, Asha."]]);
  });

  it("overwrites nothing that somebody else marked, and says so in one breath", async () => {
    await show();
    mark("withdrawn", MEERA);
    const sent = button("Mark as submitted");
    sent.focus();
    await press(sent);
    expect(api.updateTender).not.toHaveBeenCalled();
    expect(screen.getByText("This bid was changed while you were here.")).toBeVisible();
    expect(largeLine()).toHaveTextContent("This bid was withdrawn.");
    expect(now()).toHaveTextContent("Meera Iyer withdrew it");
    expect(largeLine()).toHaveFocus();
    expect(announce.mock.calls).toEqual([
      ["This bid was changed while you were here. This bid was withdrawn."],
    ]);
  });

  it("says why it was not marked, and the button is there to try again", async () => {
    await show();
    api.updateTender.mockRejectedValueOnce(new ApiError(500, {}));
    const sent = button("Mark as submitted");
    sent.focus();
    await press(sent);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "TenderOS could not do this just now, so the bid is not marked submitted. Try again.",
    );
    expect(sent).toHaveFocus();
    expect(announce).not.toHaveBeenCalled();
    await press(sent);
    expect(largeLine()).toHaveTextContent("This bid is in, Asha.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens a closed bid with loading lines until its history is read, and says nothing", async () => {
    mark("withdrawn");
    let answer = () => {};
    api.getBidHistory.mockImplementation(
      () =>
        new Promise((resolve) => (answer = () => resolve({ entries: rows, next_cursor: null }))),
    );
    await show();
    expect(largeLine()).toBeNull();
    expect(now()).toHaveAttribute("aria-busy", "true");
    await act(async () => answer());
    await settle();
    expect(largeLine()).toHaveTextContent("You stepped back from this one, Asha.");
    expect(announce).not.toHaveBeenCalled();
  });

  it("says less, and still opens, when the history cannot be read", async () => {
    mark("withdrawn");
    api.getBidHistory.mockRejectedValue(new ApiError(500, {}));
    await show();
    expect(largeLine()).toHaveTextContent("This bid was withdrawn.");
    expect(now()).toHaveTextContent("Everything on it is still here.");
    expect(button("Open the bid again")).toBeEnabled();
  });

  it("reads a won bid's pack only for a role that may see it", async () => {
    api.getSubmissionPack.mockResolvedValue(pack());
    mark("won");
    await show({ me: asha("proposal_writer", WRITER) });
    expect(api.getSubmissionPack).not.toHaveBeenCalled();
    expect(largeLine().querySelector("mark")).toHaveTextContent("won this one");
    noButton("Download the pack");
    noButton(CHANGE);
    expect(screen.getByRole("link", { name: "Read the proposal" })).toBeVisible();
    cleanup();
    await show();
    expect(api.getSubmissionPack).toHaveBeenCalledTimes(1);
    expect(button("Download the pack")).toBeEnabled();
  });

  it("shows a run that is still going on a closed bid, and cancels it there", async () => {
    served = working();
    mark("withdrawn");
    await show();
    expect(now()).toHaveTextContent("Its run is still going.");
    api.cancelWorkflowRun.mockImplementation(async () => {
      served = { ...served, run: { ...served.run!, status: "cancelled" } };
      return {} as never;
    });
    await press(button("Cancel this run"));
    await press(button("Cancel the run"));
    expect(api.cancelWorkflowRun).toHaveBeenCalledTimes(1);
    expect(now()).not.toHaveTextContent("Its run is still going.");
    noButton("Cancel this run");
    expect(largeLine()).toHaveTextContent("You stepped back from this one, Asha.");
    expect(largeLine()).toHaveFocus();
  });

  it("says 'Not done' of the steps a closed bid never reached", async () => {
    served = cancelled();
    gates = [];
    mark("withdrawn");
    await show();
    const steps = document.querySelectorAll(".bid-trail__step .visually-hidden");
    const said = [...steps].map((step) => step.textContent);
    expect(said).toHaveLength(8);
    expect(said).not.toContain("Later: ");
    expect(said.at(-1)).toBe("Not done: ");
  });
});

describe("who did what", () => {
  const column = () => screen.getByRole("region", { name: "Who did what" });
  const answer = (...entries: ReturnType<typeof entry>[]) => ({ entries, next_cursor: null });

  it("shows the newest four, and the way to the rest", async () => {
    const at = "2026-12-18T04:42:00Z";
    api.getBidHistory.mockResolvedValue(
      answer(
        entry({ submission_pack_built: 1 }, { actor: TENDEROS, at }),
        entry(
          { review_decided: 1 },
          {
            actor: MEERA,
            at: "2026-12-17T10:50:00Z",
            labels: {
              review_decided: [
                label({ kind: "approval_gate", name: "final_readiness", detail: "approved" }),
              ],
            },
          },
        ),
        entry({ run_stopped_worker_lost: 1 }, { actor: TENDEROS, at: "2026-12-16T04:42:00Z" }),
        entry({ run_started: 1 }, { at: "2026-12-16T04:32:00Z" }),
        entry({ bid_created: 1 }, { at: "2026-12-15T04:32:00Z" }),
      ),
    );
    await show();
    const said = within(column())
      .getAllByRole("listitem")
      .map((one) => one.querySelector(".who-did-what__said")!.textContent);
    expect(said).toEqual([
      "TenderOS built the pack.Today, 10:12 IST",
      "Meera Iyer signed the bid off.17 Dec, 16:20 IST",
      "The run stopped. The machine running it was lost.16 Dec, 10:12 IST",
      "You started a run.16 Dec, 10:02 IST",
    ]);
    expect(within(column()).getByRole("link", { name: "Full history" })).toHaveAttribute(
      "href",
      "/tenders/b1/history",
    );
  });

  it("is not read in a round that changes nothing it shows, and is when a review opens", async () => {
    served = working(12);
    await show();
    await act(async () => stream().onopen?.());
    served = working(13);
    await wait(60_000);
    expect(api.getTender.mock.calls.length).toBeGreaterThan(2);
    expect(api.getBidHistory).toHaveBeenCalledTimes(1);

    served = atTheirReview();
    await act(async () => stream().onmessage?.(new MessageEvent("message")));
    await wait(ROUND_GAP_MS);
    expect(api.getBidHistory).toHaveBeenCalledTimes(2);
  });

  it("keeps what it shows when it cannot be read again, and says so", async () => {
    served = working();
    api.getBidHistory.mockResolvedValueOnce(answer(entry({ run_started: 1 })));
    await show();
    await act(async () => stream().onopen?.());
    api.getBidHistory.mockRejectedValueOnce(new ApiError(500, {}));
    served = atTheirReview();
    await act(async () => stream().onmessage?.(new MessageEvent("message")));
    await wait(ROUND_GAP_MS);
    expect(column()).toHaveTextContent("You started a run.");
    expect(within(column()).getByRole("status")).toHaveTextContent(
      "This may be out of date. It could not be read again just now.",
    );
    const again = within(column()).getByRole("button", { name: "Check again" });
    again.focus();
    await press(again);
    expect(within(column()).queryByRole("status")).toBeNull();
    expect(largeLine()).toHaveFocus();
  });
});

describe("what the Bid page asks the api for on opening", () => {
  const counts = () => ({
    bid: api.getTender.mock.calls.length,
    documents: api.listDocuments.mock.calls.length,
    history: api.getBidHistory.mock.calls.length,
    reviews: api.listGates.mock.calls.length,
    tasks: api.listWorkflowTasks.mock.calls.length,
    tickets: api.mintWorkflowEventsTicket.mock.calls.length,
    streams: FakeEventSource.instances.length,
    checks: api.listReanalysisClaims.mock.calls.length,
    packs: api.getSubmissionPack.mock.calls.length + api.getActiveOperation.mock.calls.length,
    reports: api.getReadiness.mock.calls.length,
    roles: api.listRolePermissions.mock.calls.length,
  });

  it("three reads with no run", async () => {
    await show();
    await wait(60_000);
    expect(counts()).toEqual({
      bid: 1,
      documents: 1,
      history: 1,
      reviews: 0,
      tasks: 0,
      tickets: 0,
      streams: 0,
      checks: 0,
      packs: 0,
      reports: 0,
      roles: 1,
    });
  });

  // The person who sends it in: the pack too, and whether one is being made.
  it.each([
    ["six", "bid_manager", MANAGER, 2],
    ["four", "proposal_writer", WRITER, 0],
  ] as const)(
    "%s for a bid that is signed off, for a %s, with no stream and no background check",
    async (_count, role, actions, packs) => {
      served = signedOff();
      gates = [
        gate("compliance_review", "approved", { summary: complianceGate().summary }),
        approvedSignOff(),
      ];
      await show({ me: asha(role, [...actions]) });
      await wait(60_000);
      expect(counts()).toEqual({
        bid: 1,
        documents: 1,
        history: 1,
        reviews: 1,
        tasks: 0,
        tickets: 0,
        streams: 0,
        checks: 0,
        packs,
        reports: 0,
        roles: 1,
      });
    },
  );

  it("seven at a review that is someone else's, once compliance has been checked", async () => {
    served = atTheirReview();
    gates = [
      gate("compliance_review", "pending", {
        gate_id: "gate-1",
        summary: complianceGate().summary,
      }),
    ];
    await show();
    await act(async () => stream().onopen?.());
    await settle();
    await wait(60_000);
    // The bid, its documents, its history, its reviews, a ticket, the stream,
    // the bid again once the stream is open, and the background checks.
    expect(counts()).toEqual({
      bid: 2,
      documents: 1,
      history: 1,
      reviews: 1,
      tasks: 0,
      tickets: 1,
      streams: 1,
      checks: 1,
      packs: 0,
      reports: 0,
      roles: 1,
    });
    expect(api.listReanalysisClaims).toHaveBeenCalledWith("b1", undefined, 5);
  });

  it("ten at a compliance review that is mine: the item beside it is read once, not twice", async () => {
    served = bid({ ...atTheirReview(), open_gate: complianceGate() });
    // The live counts differ from the bid's own, as they do once an answer
    // has been approved: the panel must not start from the older ones.
    const summary = complianceGate().summary;
    gates = [
      gate("compliance_review", "pending", {
        gate_id: "gate-1",
        summary,
        live_summary: { ...summary, needs_judgement_count: 3 },
      }),
    ];
    api.listRequirements.mockResolvedValue([
      { id: "req-1", display_code: "REQ-001", mandatory: true, rejected_at: null },
    ] as never);
    api.listCompliance.mockResolvedValue([
      {
        id: "ans-1",
        requirement_id: "req-1",
        status: "non_compliant",
        human_approved: false,
        needs_look: "not_met",
        blocks: ["mandatory_requirement_not_met"],
        requirement_changed_at: null,
        decided_by: "analysis",
        reasoning_summary: "Nothing in your library names a subcontractor.",
      },
    ] as never);
    api.getRequirement.mockResolvedValue({ id: "req-1", citations: [] } as never);
    await show();
    await act(async () => stream().onopen?.());
    await settle();
    await wait(60_000);

    expect(largeLine()).toHaveTextContent("Asha, three answers need you.");
    expect(document.querySelector(".bid-panel")).toHaveTextContent(
      "Start with this one. It can stop the sign-off.",
    );
    expect(counts()).toEqual({
      bid: 2,
      documents: 1,
      history: 1,
      reviews: 1,
      tasks: 0,
      tickets: 1,
      streams: 1,
      checks: 1,
      packs: 0,
      reports: 0,
      roles: 1,
    });
    expect(api.listRequirements).toHaveBeenCalledTimes(1);
    expect(api.listCompliance).toHaveBeenCalledTimes(1);
    expect(api.getRequirement).toHaveBeenCalledTimes(1);
  });

  describe("at a compliance review whose last answer is closed to this person", () => {
    const answers: PermissionAction = "approve_compliance";
    const opens: PermissionAction = "view_money_papers";
    const closedReview = () => {
      served = bid({
        ...atTheirReview(),
        open_gate: complianceGate(undefined, { closed_needs_judgement_count: 1 }),
      });
      const summary = { ...complianceGate().summary, needs_judgement_count: 1 };
      gates = [
        gate("compliance_review", "pending", {
          gate_id: "gate-1",
          summary,
          live_summary: { ...summary, closed_needs_judgement_count: 1 },
        }),
      ];
      api.listRequirements.mockResolvedValue([
        { id: "req-1", display_code: "ELIG-002", mandatory: true, rejected_at: null },
      ] as never);
      api.listCompliance.mockResolvedValue([
        {
          id: "ans-1",
          requirement_id: "req-1",
          status: "non_compliant",
          human_approved: false,
          needs_look: "not_met",
          blocks: ["mandatory_requirement_not_met"],
          reasoning_summary: null,
          answer_closed: true,
          latest_closed: true,
          money_papers: [{ document_id: "d-1", name: "Audited accounts 2025-26" }],
        },
      ] as never);
      api.getRequirement.mockResolvedValue({ id: "req-1", citations: [] } as never);
    };
    const panel = () => document.querySelector(".bid-panel")!;

    it("says for whom it waits, on the line, the trail and the panel, and who can answer it", async () => {
      api.listRolePermissions.mockResolvedValue([
        { role: "bid_manager", actions: [answers, opens] },
        { role: "solution_architect", actions: [answers] },
        { role: "commercial_reviewer", actions: [opens] },
        { role: "admin", actions: [answers, opens] },
      ]);
      closedReview();
      await show();
      await settle();
      expect(largeLine()).toHaveTextContent("Asha, one answer waits for somebody else.");
      expect(largeLine().querySelector("mark")).toBeNull();
      expect(document.body).toHaveTextContent("One is waiting for somebody else.");
      expect(panel()).toHaveTextContent(
        "This one waits for somebody else. It can stop the sign-off.",
      );
      expect(panel()).toHaveTextContent(
        "ELIG-002, mandatory. TenderOS read Audited accounts 2025-26 for it, and your role cannot open it. A bid manager or an admin can answer it.",
      );
    });

    it("leaves who can out when the role table is not to hand", async () => {
      api.listRolePermissions.mockRejectedValue(new ApiError(503, {}));
      closedReview();
      await show();
      await settle();
      expect(panel()).toHaveTextContent(/your role cannot open it\.$/);
    });
  });

  it("does not ask about background checks before compliance has been checked", async () => {
    served = bid({
      id: "b1",
      documents: THREE_READ,
      run: run({ status: "waiting_for_human", step: "awaiting_requirement_review" }),
      open_gate: requirementGate({ can_decide: false }),
    });
    gates = [gate("requirement_review", "pending", { gate_id: "gate-1" })];
    await show();
    expect(api.listReanalysisClaims).not.toHaveBeenCalled();
    expect(now()).not.toHaveTextContent("knowledge");
  });

  it("says a background check is running, in its own line", async () => {
    served = atTheirReview();
    gates = [
      gate("compliance_review", "pending", {
        gate_id: "gate-1",
        summary: complianceGate().summary,
      }),
    ];
    api.listReanalysisClaims.mockResolvedValue({
      claims: [{ id: "c1", status: "running", rerun_operation_id: null, blocks_readiness: false }],
      next_cursor: null,
    } as never);
    await show();
    expect(now()).toHaveTextContent(
      "TenderOS is working out what a change to this bid's knowledge means for its answers.",
    );
    expect(announce).not.toHaveBeenCalled();
  });
});
