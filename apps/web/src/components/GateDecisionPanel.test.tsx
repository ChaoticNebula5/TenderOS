import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import * as testingLibrary from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CommercialApprovalGateResponse,
  ComplianceReviewGateResponse,
  CostBudgetGateResponse,
  FinalReadinessGateResponse,
  FindingResolutionGateResponse,
  GateResponse,
  RequirementReviewGateResponse,
  ResourceSelectionGateResponse,
} from "../api/client";
import * as apiClient from "../api/client";
import { StandInAuthProvider } from "../auth/StandInAuthProvider";
import { accessTokenOf, person } from "../auth/testPeople";
import { formatDate } from "../format/date";
import { GateDecisionPanel } from "./GateDecisionPanel";
import { expectBusy } from "./ui/testBusy";

// Real ApiError class preserved, only decideGate mocked - GateDecisionPanel
// does `err instanceof ApiError`, which breaks silently (falls to the
// generic error branch) against a mocked class that isn't the real one.
vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return { ...actual, decideGate: vi.fn(), getGate: vi.fn() };
});

const decideGate = vi.mocked(apiClient.decideGate);
const getGate = vi.mocked(apiClient.getGate);

// A decision is sent only as the person on the screen, so there is one.
const SignedIn = ({ children }: { children: ReactNode }) => (
  <StandInAuthProvider me={person()}>{children}</StandInAuthProvider>
);
const render = (ui: ReactNode) => testingLibrary.render(ui, { wrapper: SignedIn });

// The panel reads the gate again after a refusal. Unless a test says what it
// finds, it finds nothing.
beforeEach(() => {
  getGate.mockRejectedValue(new TypeError("Failed to fetch"));
  apiClient.startSession(accessTokenOf("u1"));
});

afterEach(() => {
  cleanup();
  // Reset, not only cleared: no test is answered with the gate of the last one.
  vi.resetAllMocks();
  // Belt-and-braces alongside each fake-timer test's own vi.useRealTimers()
  // - a real-timers reset here means a test that throws before reaching its
  // own cleanup still can't leak fake timers into the next test.
  vi.useRealTimers();
});

// The summary is a definition grid (restyle batch 3): each count is a <dt>
// term followed by its <dd> value, where it used to be one "Label: n" <li>.
function expectSummaryItem(term: string, value: string) {
  const dt = screen.getByText(term, { selector: "dt" });
  expect(dt.nextElementSibling?.tagName).toBe("DD");
  expect(dt.nextElementSibling).toHaveTextContent(value);
}

const BASE = {
  gate_id: "11111111-1111-1111-1111-111111111111",
  workflow_run_id: "22222222-2222-2222-2222-222222222222",
  status: "pending" as const,
  targets: [],
  allowed_decisions: ["approve", "reject", "request_changes"],
  decision_payload: null,
  decided_by: null,
  requested_at: "2026-01-01T00:00:00Z",
  decided_at: null,
};

function requirementReviewGate(): RequirementReviewGateResponse {
  return {
    ...BASE,
    gate_type: "requirement_review",
    summary: {
      requirement_count: 12,
      mandatory_count: 5,
      unverified_mandatory_count: 2,
      submission_item_count: 3,
      clarification_count: 1,
    },
  };
}

function complianceReviewGate(): ComplianceReviewGateResponse {
  return {
    ...BASE,
    gate_type: "compliance_review",
    summary: { compliance_entry_count: 8, pending_count: 3, high_risk_count: 1 },
  };
}

function resourceSelectionGate(): ResourceSelectionGateResponse {
  return {
    ...BASE,
    gate_type: "resource_selection",
    summary: { role_count: 4, candidate_count: 9, unselected_count: 2 },
  };
}

function commercialApprovalGate(): CommercialApprovalGateResponse {
  return {
    ...BASE,
    gate_type: "commercial_approval",
    summary: { finding_count: 6, pending_count: 4, critical_count: 1 },
  };
}

function findingResolutionGate(): FindingResolutionGateResponse {
  return {
    ...BASE,
    gate_type: "finding_resolution",
    summary: { open_finding_count: 3, critical_count: 2 },
  };
}

function finalReadinessGate(overrides: { ready: boolean }): FinalReadinessGateResponse {
  return {
    ...BASE,
    gate_type: "final_readiness",
    summary: {
      ready: overrides.ready,
      blockers: overrides.ready
        ? []
        : [
            {
              category: "unresolved_mandatory_requirement",
              target_type: "requirement",
              target_id: "33333333-3333-3333-3333-333333333333",
              message: "REQ-001 has no resolved compliance decision.",
            },
          ],
      counts: null,
      degraded_stages: [],
    },
  };
}

describe("GateSummary - each gate_type renders its own typed fields", () => {
  it("requirement_review", () => {
    render(<GateDecisionPanel gate={requirementReviewGate()} onDecided={vi.fn()} />);
    expectSummaryItem("Requirements", "12");
    expectSummaryItem("Mandatory", "5");
    expectSummaryItem("Unverified mandatory", "2");
    expectSummaryItem("Submission items", "3");
    expectSummaryItem("Clarifications", "1");
  });

  it("requirement_review: the two unverified states apart, beside the total (plan item 59, Q5)", () => {
    const gate = requirementReviewGate();
    render(
      <GateDecisionPanel
        gate={{
          ...gate,
          summary: {
            ...gate.summary,
            mandatory_not_verified_yet_count: 1,
            mandatory_verification_failed_count: 1,
          },
        }}
        onDecided={vi.fn()}
      />,
    );
    expectSummaryItem("Unverified mandatory", "2");
    expectSummaryItem("Not verified yet", "1");
    expectSummaryItem("Verification failed", "1");
  });

  it("requirement_review: a gate opened before the two counts shows the total only", () => {
    render(<GateDecisionPanel gate={requirementReviewGate()} onDecided={vi.fn()} />);
    expectSummaryItem("Unverified mandatory", "2");
    expect(screen.queryByText("Not verified yet")).not.toBeInTheDocument();
    expect(screen.queryByText("Verification failed")).not.toBeInTheDocument();
  });

  it("compliance_review", () => {
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);
    expectSummaryItem("Compliance entries", "8");
    expectSummaryItem("Pending approval", "3");
    expectSummaryItem("High risk", "1");
  });

  it("resource_selection", () => {
    // Plan item 73 (item 79's C3): candidate_count counts (role, candidate)
    // matches, and the old unselected_count (matches) is not shown.
    render(<GateDecisionPanel gate={resourceSelectionGate()} onDecided={vi.fn()} />);
    expectSummaryItem("Roles", "4");
    expectSummaryItem("Candidate matches", "9");
    expect(screen.queryByText("Unselected roles")).not.toBeInTheDocument();
    expect(screen.queryByText("Roles without a pick")).not.toBeInTheDocument();
  });

  it("resource_selection with roles counted: 'Roles without a pick'", () => {
    const gate: ResourceSelectionGateResponse = {
      ...resourceSelectionGate(),
      summary: { role_count: 1, candidate_count: 4, unselected_count: 3, unselected_role_count: 0 },
    };
    render(<GateDecisionPanel gate={gate} onDecided={vi.fn()} />);
    expectSummaryItem("Roles", "1");
    expectSummaryItem("Candidate matches", "4");
    expectSummaryItem("Roles without a pick", "0");
  });

  it("resource_selection: 'Selected but removed from roster' only when the count exists (plan item 86)", () => {
    const counted: ResourceSelectionGateResponse = {
      ...resourceSelectionGate(),
      summary: { ...resourceSelectionGate().summary, archived_selected_count: 1 },
    };
    const { unmount } = render(<GateDecisionPanel gate={counted} onDecided={vi.fn()} />);
    expectSummaryItem("Selected but removed from roster", "1");
    unmount();

    render(<GateDecisionPanel gate={resourceSelectionGate()} onDecided={vi.fn()} />);
    expect(screen.queryByText("Selected but removed from roster")).not.toBeInTheDocument();
  });

  it("commercial_approval", () => {
    render(<GateDecisionPanel gate={commercialApprovalGate()} onDecided={vi.fn()} />);
    expectSummaryItem("Findings", "6");
    expectSummaryItem("Pending", "4");
    expectSummaryItem("Critical", "1");
  });

  it("finding_resolution", () => {
    render(<GateDecisionPanel gate={findingResolutionGate()} onDecided={vi.fn()} />);
    expectSummaryItem("Open findings", "3");
    expectSummaryItem("Critical", "2");
  });

  it("final_readiness - not ready, shows its blocker message", () => {
    render(<GateDecisionPanel gate={finalReadinessGate({ ready: false })} onDecided={vi.fn()} />);
    expect(screen.getByText("Not ready")).toHaveClass("status-badge--failed");
    expect(screen.getByText("REQ-001 has no resolved compliance decision.")).toBeInTheDocument();
  });

  // PR 55 (decision 0151): the title, the sentence and the who-and-when
  // lines are the response's, shown as they are.
  it("final_readiness - each blocker in the response's words: title, sentence, who and when", () => {
    const gate = finalReadinessGate({ ready: false });
    gate.summary.blockers = [
      {
        category: "mandatory_requirement_not_met",
        target_type: "requirement",
        target_id: "33333333-3333-3333-3333-333333333333",
        title: "A title only the response knows",
        message: "ELIG-001 is mandatory and marked Not met.",
        decided_line: "Decided by Asha Rao on 3 Dec 2026, 14:05 IST.",
      },
      {
        category: "document_not_parsed",
        target_type: "document",
        target_id: "44444444-4444-4444-4444-444444444444",
        title: "Document not read",
        message: "'rates.xlsx' could not be read.",
        added_line: "Added by Ravi Menon on 2 Dec 2026, 09:40 IST.",
      },
    ];
    const { container } = render(<GateDecisionPanel gate={gate} onDecided={vi.fn()} />);

    const items = Array.from(container.querySelectorAll(".gate-blockers > li")).map(
      (li) => li.textContent,
    );
    expect(items).toEqual([
      "A title only the response knows ELIG-001 is mandatory and marked Not met." +
        "Decided by Asha Rao on 3 Dec 2026, 14:05 IST.",
      "Document not read 'rates.xlsx' could not be read." +
        "Added by Ravi Menon on 2 Dec 2026, 09:40 IST.",
    ]);
    // Nothing is made from the category on this side.
    expect(container.textContent).not.toContain("mandatory_requirement_not_met");
    expect(container.textContent).not.toContain("Mandatory requirement");
  });
});

it.each<[string, () => void]>([
  ["no token either", () => apiClient.clearTokens()],
  ["somebody's token in the tab", () => {}],
])("sends nothing with nobody on the screen, and %s", async (_case, setUp) => {
  setUp();
  testingLibrary.render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />, {
    wrapper: StandInAuthProvider,
  });
  await userEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(decideGate).not.toHaveBeenCalled();
});

describe("final_readiness waive flag", () => {
  it("shows the waive checkbox when not ready, and omits it when ready", () => {
    const { rerender } = render(
      <GateDecisionPanel gate={finalReadinessGate({ ready: false })} onDecided={vi.fn()} />,
    );
    expect(screen.getByLabelText("Waive outstanding blockers")).toBeInTheDocument();

    rerender(<GateDecisionPanel gate={finalReadinessGate({ ready: true })} onDecided={vi.fn()} />);
    expect(screen.queryByLabelText("Waive outstanding blockers")).not.toBeInTheDocument();
  });

  // PR 55: a waiver needs a reason, so this one gives it.
  it("checking the box, giving the reason and approving sends waive: true with the reason", async () => {
    const user = userEvent.setup();
    const onDecided = vi.fn();
    decideGate.mockResolvedValue(finalReadinessGate({ ready: false }));
    render(<GateDecisionPanel gate={finalReadinessGate({ ready: false })} onDecided={onDecided} />);

    await user.click(screen.getByLabelText("Waive outstanding blockers"));
    await user.type(
      screen.getByLabelText("Reason for the waiver (required to approve)"),
      "The client accepted REQ-001 in writing.",
    );
    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(decideGate).toHaveBeenCalledWith(
      BASE.gate_id,
      {
        decision: "approve",
        waive: true,
        notes: "The client accepted REQ-001 in writing.",
      },
      expect.any(String),
    );
    expect(onDecided).toHaveBeenCalled();
  });

  // PR 55 (decision 0151): the server refuses a waiver with no reason (422
  // WAIVER_REASON_REQUIRED), so the panel does not send one.
  it.each([
    ["no notes", ""],
    ["spaces only", "   "],
  ])("a waiver with %s is not sent, and the panel says what is missing", async (_, typed) => {
    const user = userEvent.setup();
    const onDecided = vi.fn();
    decideGate.mockResolvedValue(finalReadinessGate({ ready: false }));
    render(<GateDecisionPanel gate={finalReadinessGate({ ready: false })} onDecided={onDecided} />);

    await user.click(screen.getByLabelText("Waive outstanding blockers"));
    if (typed !== "") await user.type(screen.getByRole("textbox"), typed);
    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(decideGate).not.toHaveBeenCalled();
    expect(onDecided).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "A waiver needs a reason. Say in the notes why this bid goes ahead with open blockers.",
    );
    // The buttons are not left busy: the reason can be typed and sent.
    await user.type(screen.getByRole("textbox"), "Accepted by the client.");
    await user.click(screen.getByRole("button", { name: "Approve" }));
    expect(decideGate).toHaveBeenCalledTimes(1);
    expect(decideGate).toHaveBeenCalledWith(
      BASE.gate_id,
      expect.objectContaining({ decision: "approve", waive: true }),
      expect.any(String),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the notes read as optional until the waive box is ticked", async () => {
    const user = userEvent.setup();
    render(<GateDecisionPanel gate={finalReadinessGate({ ready: false })} onDecided={vi.fn()} />);

    expect(screen.getByLabelText("Notes (optional)")).toBeInTheDocument();
    await user.click(screen.getByLabelText("Waive outstanding blockers"));
    expect(screen.queryByLabelText("Notes (optional)")).toBeNull();
    expect(
      screen.getByLabelText("Reason for the waiver (required to approve)"),
    ).toBeInTheDocument();
  });

  it("only an approval needs the reason: a rejection with the box ticked is sent", async () => {
    const user = userEvent.setup();
    decideGate.mockResolvedValue(finalReadinessGate({ ready: false }));
    render(<GateDecisionPanel gate={finalReadinessGate({ ready: false })} onDecided={vi.fn()} />);

    await user.click(screen.getByLabelText("Waive outstanding blockers"));
    await user.click(screen.getByRole("button", { name: "Reject" }));

    expect(decideGate).toHaveBeenCalledWith(
      BASE.gate_id,
      expect.objectContaining({ decision: "reject", notes: null }),
      expect.any(String),
    );
  });

  it("shows the server's message when a waiver is refused for its reason anyway", async () => {
    const user = userEvent.setup();
    decideGate.mockRejectedValue(
      new apiClient.ApiError(422, {
        error: {
          code: "WAIVER_REASON_REQUIRED",
          message: "The server's own words about the missing reason.",
        },
      }),
    );
    render(<GateDecisionPanel gate={finalReadinessGate({ ready: false })} onDecided={vi.fn()} />);

    await user.click(screen.getByLabelText("Waive outstanding blockers"));
    await user.type(screen.getByRole("textbox"), "x");
    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The server's own words about the missing reason.",
    );
  });

  it("approving without checking the box sends waive: false", async () => {
    const user = userEvent.setup();
    decideGate.mockResolvedValue(finalReadinessGate({ ready: false }));
    render(<GateDecisionPanel gate={finalReadinessGate({ ready: false })} onDecided={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(decideGate).toHaveBeenCalledWith(
      BASE.gate_id,
      expect.objectContaining({ waive: false }),
      expect.any(String),
    );
  });

  it("a non-final_readiness gate always sends waive: false, even though it has no checkbox to check", async () => {
    const user = userEvent.setup();
    decideGate.mockResolvedValue(complianceReviewGate());
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(decideGate).toHaveBeenCalledWith(
      BASE.gate_id,
      expect.objectContaining({ waive: false }),
      expect.any(String),
    );
  });
});

describe("notes and the waive box belong to their gate (plan item 102)", () => {
  // By role, not by label: since PR 55 the label says "Reason for the
  // waiver" once the waive box is ticked. The panel has one text box.
  function notesBox(): HTMLInputElement | HTMLTextAreaElement {
    return screen.getByRole("textbox") as HTMLInputElement | HTMLTextAreaElement;
  }
  function waiveBox(): HTMLInputElement {
    return screen.getByLabelText("Waive outstanding blockers") as HTMLInputElement;
  }

  it("keeps them through a fresher read of the same gate, and clears them for another gate", () => {
    const gateA = finalReadinessGate({ ready: false });
    const { rerender } = render(<GateDecisionPanel gate={gateA} onDecided={vi.fn()} />);
    fireEvent.change(notesBox(), { target: { value: "Waiving REQ-001 for this bid only." } });
    fireEvent.click(waiveBox());
    expect(waiveBox()).toBeChecked();

    // The screen re-reads gate A (a new object, the same gate).
    rerender(<GateDecisionPanel gate={{ ...gateA }} onDecided={vi.fn()} />);
    expect(notesBox()).toHaveValue("Waiving REQ-001 for this bid only.");
    expect(waiveBox()).toBeChecked();

    // The screen now shows a different gate: nothing typed for A carries over.
    const gateB = {
      ...finalReadinessGate({ ready: false }),
      gate_id: "44444444-4444-4444-4444-444444444444",
    };
    rerender(<GateDecisionPanel gate={gateB} onDecided={vi.fn()} />);
    expect(notesBox()).toHaveValue("");
    expect(waiveBox()).not.toBeChecked();
  });
});

describe("a decision answered after the shown gate changed (plan item 102)", () => {
  it("is dropped, so the newer gate stays on screen", async () => {
    const gateA = requirementReviewGate();
    const gateB: GateResponse = {
      ...requirementReviewGate(),
      gate_id: "55555555-5555-5555-5555-555555555555",
    };
    let answer: (gate: GateResponse) => void = () => {};
    decideGate.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    let showGate: (gate: GateResponse) => void = () => {};
    // A screen as the real ones are: it holds the shown gate and puts a
    // decision's answer on screen through onDecided.
    function Screen() {
      const [gate, setGate] = useState<GateResponse>(gateA);
      showGate = setGate;
      return (
        <>
          <p>
            Shown gate: {gate.gate_id} ({gate.status})
          </p>
          <GateDecisionPanel gate={gate} onDecided={setGate} />
        </>
      );
    }
    render(<Screen />);

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(decideGate).toHaveBeenCalledWith(gateA.gate_id, expect.anything(), expect.any(String));

    // The screen moves on to a newer gate before the decision answers.
    act(() => showGate(gateB));
    await act(async () => answer({ ...gateA, status: "approved" } as GateResponse));

    expect(screen.getByText(`Shown gate: ${gateB.gate_id} (pending)`)).toBeInTheDocument();
  });

  it("is applied when the decided gate is still the one shown", async () => {
    const gateA = requirementReviewGate();
    decideGate.mockResolvedValue({ ...gateA, status: "approved" } as GateResponse);
    function Screen() {
      const [gate, setGate] = useState<GateResponse>(gateA);
      return (
        <>
          <p>
            Shown gate: {gate.gate_id} ({gate.status})
          </p>
          <GateDecisionPanel gate={gate} onDecided={setGate} />
        </>
      );
    }
    render(<Screen />);

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    expect(await screen.findByText(`Shown gate: ${gateA.gate_id} (approved)`)).toBeInTheDocument();
  });
});

describe("decision buttons", () => {
  it("reject sends decision: reject and notes", async () => {
    const user = userEvent.setup();
    const onDecided = vi.fn();
    decideGate.mockResolvedValue(complianceReviewGate());
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={onDecided} />);

    await user.type(screen.getByLabelText("Notes (optional)"), "not ready yet");
    await user.click(screen.getByRole("button", { name: "Reject" }));

    expect(decideGate).toHaveBeenCalledWith(
      BASE.gate_id,
      expect.objectContaining({ decision: "reject", notes: "not ready yet" }),
      expect.any(String),
    );
    expect(onDecided).toHaveBeenCalledWith(complianceReviewGate());
  });

  // PR 59: a review's Request changes is a send-back and needs a note, so
  // this test types one (before PR 59 it clicked with none).
  it("request_changes sends decision: request_changes", async () => {
    const user = userEvent.setup();
    decideGate.mockResolvedValue(complianceReviewGate());
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);

    await user.type(screen.getByLabelText("Notes (optional)"), "check the ISO entry");
    await user.click(screen.getByRole("button", { name: "Request changes" }));

    expect(decideGate).toHaveBeenCalledWith(
      BASE.gate_id,
      expect.objectContaining({ decision: "request_changes", notes: "check the ISO entry" }),
      expect.any(String),
    );
  });

  it("blank notes are sent as null, not an empty string", async () => {
    const user = userEvent.setup();
    decideGate.mockResolvedValue(complianceReviewGate());
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(decideGate).toHaveBeenCalledWith(
      BASE.gate_id,
      expect.objectContaining({ notes: null }),
      expect.any(String),
    );
  });

  it("a 409 response shows the stale-readiness message immediately, with no retry", async () => {
    // retryTransient classifies 409 as terminal (an allowlist of retryable
    // statuses - 408/5xx - not a denylist), for two independent reasons:
    // Build Guide line 2707's IDEMPOTENCY_CONFLICT ("same key + different
    // request returns 409") is deterministic and permanent - retrying with
    // the same key this component already reuses can never resolve it - and
    // this gate's own stale-readiness 409 isn't plausibly self-resolving
    // within a few seconds of backoff either. No fake timers needed: a
    // terminal error re-throws on the first attempt.
    const user = userEvent.setup();
    decideGate.mockRejectedValue(
      new apiClient.ApiError(409, {
        error: {
          code: "READINESS_NOT_WAIVED",
          message:
            "Readiness has unresolved blockers. Resolve them, or resubmit with waive=true to approve anyway.",
        },
      }),
    );
    render(<GateDecisionPanel gate={finalReadinessGate({ ready: false })} onDecided={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(
      await screen.findByText(
        "This gate's readiness is stale or unresolved blockers block approval.",
      ),
    ).toBeInTheDocument();
    expect(decideGate).toHaveBeenCalledTimes(1);
  });

  it("a 409 with any other code shows that error's own message, not the readiness one", async () => {
    // Phase 4 blocker 2: the readiness message used to be shown for every
    // 409. Only READINESS_NOT_WAIVED means readiness. (IDEMPOTENCY_IN_PROGRESS
    // was the other code here until PR 72 made the panel wait for it:
    // gates/settleDecision.test.ts.)
    const user = userEvent.setup();
    decideGate.mockRejectedValue(
      new apiClient.ApiError(409, {
        error: {
          code: "IDEMPOTENCY_CONFLICT",
          message: "This request was already used for something else.",
        },
      }),
    );
    render(<GateDecisionPanel gate={finalReadinessGate({ ready: false })} onDecided={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(
      await screen.findByText("This request was already used for something else."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("This gate's readiness is stale or unresolved blockers block approval."),
    ).not.toBeInTheDocument();
    expect(decideGate).toHaveBeenCalledTimes(1);
  });

  it("a server that keeps failing leaves the decision unsaved, and says so once the gate says it is open", async () => {
    vi.useFakeTimers();
    decideGate.mockRejectedValue(new apiClient.ApiError(500, {}));
    getGate.mockResolvedValue(complianceReviewGate());
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your decision has not been saved. Try again.",
    );
    expect(decideGate).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it("a terminal 401 is shown immediately, with no retry", async () => {
    // The one case retryTransient must NOT retry - confirms the wiring
    // didn't accidentally make every failure transient. No fake timers
    // needed: a terminal error re-throws on the first attempt, so there's
    // no backoff delay for a test to wait out.
    const user = userEvent.setup();
    decideGate.mockRejectedValue(new apiClient.ApiError(401, {}));
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(await screen.findByText("Request failed (401)")).toBeInTheDocument();
    expect(decideGate).toHaveBeenCalledTimes(1);
  });

  it("reuses the same idempotency key across retries of one decision", async () => {
    vi.useFakeTimers();
    decideGate.mockRejectedValue(new apiClient.ApiError(500, {}));
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(decideGate).toHaveBeenCalledTimes(3);
    const keysUsed = decideGate.mock.calls.map((call) => call[2]);
    expect(new Set(keysUsed).size).toBe(1);
    vi.useRealTimers();
  });
});

describe("Q7: a gate someone else decided first (GATE_ALREADY_DECIDED)", () => {
  function alreadyDecided(details: Record<string, string | null>): apiClient.ApiError {
    return new apiClient.ApiError(409, {
      error: {
        code: "GATE_ALREADY_DECIDED",
        message: "This gate has already been decided.",
        details,
      },
    });
  }

  // A screen as the real ones are: it holds the gate and shows onDecided's.
  function Screen({ initial }: { initial: GateResponse }) {
    const [gate, setGate] = useState<GateResponse>(initial);
    return (
      <>
        <p>Shown status: {gate.status}</p>
        <GateDecisionPanel gate={gate} onDecided={setGate} />
      </>
    );
  }

  it("says who decided and when, and reloads the gate to show their decision", async () => {
    const pending = complianceReviewGate();
    decideGate.mockRejectedValue(
      alreadyDecided({
        decided_by: "33333333-3333-3333-3333-333333333333",
        decided_by_name: "Sam Approver",
        decided_at: "2026-01-02T00:00:00Z",
        decision: "approve",
      }),
    );
    getGate.mockResolvedValue({
      ...pending,
      status: "approved",
      decided_by: "33333333-3333-3333-3333-333333333333",
      decided_by_name: "Sam Approver",
      decided_at: "2026-01-02T00:00:00Z",
      decision_payload: { decision: "approve", notes: null, waived: false },
    } as GateResponse);
    const { container } = render(<Screen initial={pending} />);

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    const message = `Sam Approver had already approved this review, ${formatDate("2026-01-02T00:00:00Z")}. Your decision was not saved.`;
    expect(await screen.findByText("Shown status: approved")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(getGate).toHaveBeenCalledWith(pending.gate_id);
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    expect(container.querySelector("strong")).toBeNull();
  });

  it("says a gate a cancel closed was closed, with no name", async () => {
    const pending = complianceReviewGate();
    decideGate.mockRejectedValue(
      alreadyDecided({
        decided_by: null,
        decided_by_name: null,
        decided_at: "2026-01-02T00:00:00Z",
        decision: null,
      }),
    );
    getGate.mockResolvedValue({
      ...pending,
      status: "rejected",
      decided_at: "2026-01-02T00:00:00Z",
      decision_payload: { decision: null, closed_by: "run_cancelled" },
    } as GateResponse);
    render(<Screen initial={pending} />);

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    expect(await screen.findByText("Shown status: rejected")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      `This review was already closed, ${formatDate("2026-01-02T00:00:00Z")}. Your decision was not saved.`,
    );
  });

  it("keeps the message on the pending panel when the reload fails", async () => {
    const pending = complianceReviewGate();
    decideGate.mockRejectedValue(
      alreadyDecided({
        decided_by: "33333333-3333-3333-3333-333333333333",
        decided_by_name: "sam@example.com",
        decided_at: "2026-01-02T00:00:00Z",
        decision: "approve",
      }),
    );
    getGate.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<Screen initial={pending} />);

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "sam@example.com had already approved this review",
    );
    expect(screen.getByText("Shown status: pending")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
  });
});

describe("an already-decided gate", () => {
  it("renders the decision instead of the action buttons", () => {
    const decided: ComplianceReviewGateResponse = {
      ...complianceReviewGate(),
      status: "approved",
      decided_at: "2026-01-02T00:00:00Z",
    };
    render(<GateDecisionPanel gate={decided} onDecided={vi.fn()} />);

    expect(screen.getByText("approved", { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
  });
});

// Plan item 73, decision 3: live counts first, the snapshot below.
function gridValues(grid: Element): Record<string, string> {
  const values: Record<string, string> = {};
  grid.querySelectorAll("dt").forEach((dt) => {
    values[dt.textContent ?? ""] = dt.nextElementSibling?.textContent ?? "";
  });
  return values;
}

describe("plan item 73: live counts, then the snapshot taken when the gate opened", () => {
  it("shows the live counts first and the differing snapshot under its label", () => {
    const gate: ComplianceReviewGateResponse = {
      ...complianceReviewGate(),
      summary: { compliance_entry_count: 2, pending_count: 2, high_risk_count: 1 },
      live_summary: {
        compliance_entry_count: 2,
        pending_count: 0,
        high_risk_count: 0,
        closed_needs_judgement_count: 0,
      },
    };
    const { container } = render(<GateDecisionPanel gate={gate} onDecided={vi.fn()} />);

    const labels = [...container.querySelectorAll(".gate-panel__asof")].map((p) => p.textContent);
    expect(labels).toEqual(["Now", "When this gate opened, " + formatDate(BASE.requested_at)]);
    const [live, snapshot] = [...container.querySelectorAll("dl.gate-summary")];
    expect(gridValues(live)).toEqual({
      "Compliance entries": "2",
      "Pending approval": "0",
      "High risk": "0",
    });
    expect(gridValues(snapshot)).toEqual({
      "Compliance entries": "2",
      "Pending approval": "2",
      "High risk": "1",
    });
  });

  it("says the counts are unchanged instead of showing the same grid twice", () => {
    const counts = { compliance_entry_count: 2, pending_count: 1, high_risk_count: 0 };
    const gate: ComplianceReviewGateResponse = {
      ...complianceReviewGate(),
      summary: counts,
      // The live counts have one more than the stored ones, and the panel draws none.
      live_summary: { ...counts, closed_needs_judgement_count: 1 },
    };
    const { container } = render(<GateDecisionPanel gate={gate} onDecided={vi.fn()} />);

    expect(container.querySelectorAll("dl.gate-summary")).toHaveLength(1);
    expect(
      screen.getByText("Unchanged since this gate opened, " + formatDate(BASE.requested_at)),
    ).toBeInTheDocument();
  });

  it("shows a decided gate's snapshot alone, even if live counts were sent", () => {
    const gate: ComplianceReviewGateResponse = {
      ...complianceReviewGate(),
      status: "approved",
      decided_at: "2026-01-02T00:00:00Z",
      live_summary: {
        compliance_entry_count: 9,
        pending_count: 9,
        high_risk_count: 9,
        closed_needs_judgement_count: 9,
      },
    };
    const { container } = render(<GateDecisionPanel gate={gate} onDecided={vi.fn()} />);

    expect(screen.queryByText("Now")).not.toBeInTheDocument();
    const grids = container.querySelectorAll("dl.gate-summary");
    expect(grids).toHaveLength(1);
    expect(gridValues(grids[0])["Pending approval"]).not.toBe("9");
  });

  it("shows the cost budget gate's spend in US dollars, and its description while pending", () => {
    const gate: CostBudgetGateResponse = {
      ...BASE,
      gate_type: "cost_budget",
      summary: { accumulated_cost_usd: 25.5, budget_usd: 25, overage_usd: 0.5 },
      live_summary: { accumulated_cost_usd: 25.5, budget_usd: 25, overage_usd: 0.5 },
    };
    const { container } = render(
      <GateDecisionPanel gate={gate} onDecided={vi.fn()} description="Why it paused." />,
    );

    expect(gridValues(container.querySelector("dl.gate-summary")!)).toEqual({
      Spent: "$25.50",
      Budget: "$25.00",
      "Over budget by": "$0.50",
    });
    expect(screen.getByText("Why it paused.")).toHaveClass("gate-panel__description");
  });

  it("drops the description once the gate is decided", () => {
    const gate: FindingResolutionGateResponse = {
      ...findingResolutionGate(),
      status: "approved",
      decided_at: "2026-01-02T00:00:00Z",
    };
    render(<GateDecisionPanel gate={gate} onDecided={vi.fn()} description="Why it paused." />);

    expect(screen.queryByText("Why it paused.")).not.toBeInTheDocument();
  });
});

describe("plan items 71 and 72: what a decided gate recorded", () => {
  it("shows the reviewer's notes on a gate decided with Request changes", () => {
    const gate: RequirementReviewGateResponse = {
      ...requirementReviewGate(),
      status: "changes_requested",
      decision_payload: {
        decision: "request_changes",
        notes: "Upload the missing annex.",
        waived: false,
      },
      decided_at: "2026-01-02T00:00:00Z",
    };
    const { container } = render(<GateDecisionPanel gate={gate} onDecided={vi.fn()} />);

    expect(screen.getByText("Changes requested")).toHaveClass("status-badge--blocked");
    expect(container.querySelector(".gate-panel__notes")).toHaveTextContent(
      "Reviewer's notes: Upload the missing annex.",
    );
    expect(container.querySelector(".gate-panel__waived")).toBeNull();
    expect(container.querySelector("strong")).toBeNull();
  });

  it("says a note the api left out is private, in its place", () => {
    const gate: FinalReadinessGateResponse = {
      ...finalReadinessGate({ ready: true }),
      status: "changes_requested",
      decision_payload: { decision: "request_changes", notes: null, send_back_to: "pricing" },
      note_restricted_to: "pricing",
      decided_at: "2026-01-02T00:00:00Z",
    };
    const { container } = render(<GateDecisionPanel gate={gate} onDecided={vi.fn()} />);

    expect(screen.getByText("Sent back to Pricing")).toBeInTheDocument();
    expect(container.querySelector(".gate-panel__notes")!.textContent).toBe(
      "The reason is private to the people who decide pricing.",
    );
  });

  it("shows no notes line when the decision had none", () => {
    const gate: ComplianceReviewGateResponse = {
      ...complianceReviewGate(),
      status: "approved",
      decision_payload: { decision: "approve", notes: null, waived: false },
      decided_at: "2026-01-02T00:00:00Z",
    };
    const { container } = render(<GateDecisionPanel gate={gate} onDecided={vi.fn()} />);

    expect(container.querySelector(".gate-panel__notes")).toBeNull();
  });

  it("says when a final gate's approval waived outstanding blockers", () => {
    const gate: FinalReadinessGateResponse = {
      ...finalReadinessGate({ ready: false }),
      status: "approved",
      decision_payload: { decision: "approve", notes: null, waived: true, waived_blockers: [] },
      decided_at: "2026-01-02T00:00:00Z",
    };
    render(<GateDecisionPanel gate={gate} onDecided={vi.fn()} />);

    expect(screen.getByText("Approved with outstanding blockers waived.")).toBeInTheDocument();
  });

  it("labels a gate a cancel closed 'Closed by cancel', not 'Rejected'", () => {
    const gate: ComplianceReviewGateResponse = {
      ...complianceReviewGate(),
      status: "rejected",
      decision_payload: { decision: null, closed_by: "run_cancelled" },
      decided_at: "2026-01-02T00:00:00Z",
    };
    render(<GateDecisionPanel gate={gate} onDecided={vi.fn()} />);

    expect(screen.getByText("Closed by cancel")).toHaveClass("status-badge--neutral");
    expect(screen.queryByText("Rejected")).not.toBeInTheDocument();
    expect(screen.getByText(`Closed ${formatDate("2026-01-02T00:00:00Z")}`)).toBeInTheDocument();
  });
});

describe("restyle batch 3: status, decided line, busy state", () => {
  it.each([
    ["pending", "Awaiting decision", "blocked"],
    ["approved", "Approved", "ready"],
    ["rejected", "Rejected", "failed"],
    ["changes_requested", "Changes requested", "blocked"],
  ] as const)("a %s gate shows its status badge", (status, label, tone) => {
    const decided = status !== "pending";
    const gate: ComplianceReviewGateResponse = {
      ...complianceReviewGate(),
      status,
      decided_at: decided ? "2026-01-02T00:00:00Z" : null,
    };
    render(<GateDecisionPanel gate={gate} onDecided={vi.fn()} />);

    expect(screen.getByText(label)).toHaveClass("status-badge", `status-badge--${tone}`);
    expect(screen.queryByRole("button", { name: "Approve" }) !== null).toBe(!decided);
  });

  it("shows a decided gate's date through formatDate, with no raw ISO string and no <strong>", () => {
    const iso = "2026-01-02T00:00:00Z";
    const gate: ComplianceReviewGateResponse = {
      ...complianceReviewGate(),
      status: "approved",
      decided_at: iso,
    };
    const { container } = render(<GateDecisionPanel gate={gate} onDecided={vi.fn()} />);

    expect(screen.getByText(`Decided ${formatDate(iso)}`)).toBeInTheDocument();
    expect(container.textContent).not.toContain(iso);
    expect(container.querySelector("strong")).toBeNull();
  });

  it("labels the summary as the snapshot taken when the gate opened", () => {
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);
    expect(
      screen.getByText(`When this gate opened, ${formatDate(BASE.requested_at)}`),
    ).toBeInTheDocument();
  });

  it("while a decision is in flight: the clicked button is busy and keeps focus, and the other two are disabled", async () => {
    const user = userEvent.setup();
    let resolve: (gate: ComplianceReviewGateResponse) => void = () => {};
    decideGate.mockReturnValue(
      new Promise<ComplianceReviewGateResponse>((r) => {
        resolve = r;
      }),
    );
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);

    // PR 59: a send-back needs a note (before PR 59 none was typed).
    await user.type(screen.getByLabelText("Notes (optional)"), "check the ISO entry");
    await user.click(screen.getByRole("button", { name: "Request changes" }));

    const pressed = screen.getByRole("button", { name: "Request changes" });
    expectBusy(pressed);
    expect(pressed).toHaveFocus();
    expect(screen.getByRole("button", { name: "Approve" })).not.toHaveAttribute("aria-busy");
    for (const name of ["Approve", "Reject"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
    await user.click(pressed);
    expect(decideGate).toHaveBeenCalledTimes(1);

    await act(async () => resolve(complianceReviewGate()));
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  it("gives Approve, Request changes and Reject the primary, secondary and danger variants", () => {
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Approve" })).toHaveClass("btn--primary");
    expect(screen.getByRole("button", { name: "Request changes" })).toHaveClass("btn--secondary");
    expect(screen.getByRole("button", { name: "Reject" })).toHaveClass("btn--danger");
  });
});

// PR 59 (B10): a review's Request changes sends the run back with the note.
describe("send-back", () => {
  it("does not send a review back with no note, and says why", async () => {
    const user = userEvent.setup();
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Request changes" }));

    expect(decideGate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Sending a review back needs a note. Say what to look at again.",
    );
  });

  it("says a review needs a note to be sent back, only where it can be", () => {
    const { unmount } = render(
      <GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />,
    );
    expect(screen.getByText(/sends this review back to be done again/)).toBeInTheDocument();
    unmount();

    render(<GateDecisionPanel gate={finalReadinessGate({ ready: true })} onDecided={vi.fn()} />);
    expect(screen.queryByText(/sends this review back to be done again/)).toBeNull();
  });

  it("offers no Request changes, and no hint, when the run is at its send-back limit", () => {
    render(
      <GateDecisionPanel
        gate={{ ...complianceReviewGate(), allowed_decisions: ["approve", "reject"] }}
        onDecided={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Request changes" })).toBeNull();
    expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(screen.queryByText(/sends this review back to be done again/)).toBeNull();
  });

  it.each([
    [422, "NOTE_TOO_LONG", "The note is too long. Keep it to 2000 characters."],
    [409, "SEND_BACK_LIMIT_REACHED", "This run's reviews have been sent back 3 times, its limit."],
    [
      422,
      "SEND_BACK_STEP_NOT_OFFERED",
      "Only the sign-off's Request changes picks a step to send the bid back to.",
    ],
  ])("shows the server's message for %s %s", async (status, code, message) => {
    const user = userEvent.setup();
    decideGate.mockRejectedValue(new apiClient.ApiError(status, { error: { code, message } }));
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);

    await user.type(screen.getByLabelText("Notes (optional)"), "look again");
    await user.click(screen.getByRole("button", { name: "Request changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
  });

  it("caps the note at the server's limit", () => {
    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);
    expect(screen.getByLabelText("Notes (optional)")).toHaveAttribute("maxlength", "2000");
  });

  it("says a reopened review was sent back, and a first opening says nothing", () => {
    const { unmount } = render(
      <GateDecisionPanel
        gate={{ ...complianceReviewGate(), send_back_number: 2, reopened_from_gate_id: "g-1" }}
        onDecided={vi.fn()}
      />,
    );
    expect(
      screen.getByText("Sent back for changes and opened again (send-back 2)."),
    ).toBeInTheDocument();
    unmount();

    render(<GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} />);
    expect(screen.queryByText(/opened again/)).toBeNull();
  });

  it("says who sent a reopened review back and the note, read from the sent-back gate", async () => {
    getGate.mockResolvedValue({
      ...complianceReviewGate(),
      gate_id: "g-1",
      status: "changes_requested",
      decided_by_name: "Asha Rao",
      decision_payload: { decision: "request_changes", notes: "Check the ISO expiry dates." },
    });
    render(
      <GateDecisionPanel
        gate={{ ...complianceReviewGate(), send_back_number: 1, reopened_from_gate_id: "g-1" }}
        onDecided={vi.fn()}
      />,
    );

    expect(await screen.findByText("Sent back by Asha Rao with this note:")).toBeInTheDocument();
    expect(screen.getByText("Check the ISO expiry dates.", { exact: false })).toBeInTheDocument();
    expect(getGate).toHaveBeenCalledWith("g-1");
  });

  it("says who sent it back, and that the note is private, when the api left it out", async () => {
    getGate.mockResolvedValue({
      ...finalReadinessGate({ ready: true }),
      gate_id: "g-1",
      status: "changes_requested",
      decided_by_name: "Asha Rao",
      decision_payload: { decision: "request_changes", notes: null, send_back_to: "pricing" },
      note_restricted_to: "pricing",
    });
    const { container } = render(
      <GateDecisionPanel
        gate={{ ...complianceReviewGate(), send_back_number: 1, reopened_from_gate_id: "g-1" }}
        onDecided={vi.fn()}
      />,
    );

    await screen.findByText("The sign-off was sent back to Pricing by Asha Rao.");
    expect(container.querySelector(".gate-panel__notes")!.textContent).toBe(
      "The sign-off was sent back to Pricing by Asha Rao. The reason is private to the people who decide pricing.",
    );
  });

  it("keeps the sent-back line alone when the sent-back gate cannot be read", async () => {
    getGate.mockRejectedValue(new TypeError("Failed to fetch"));
    render(
      <GateDecisionPanel
        gate={{ ...complianceReviewGate(), send_back_number: 1, reopened_from_gate_id: "g-1" }}
        onDecided={vi.fn()}
      />,
    );

    await waitFor(() => expect(getGate).toHaveBeenCalledWith("g-1"));
    expect(
      screen.getByText("Sent back for changes and opened again (send-back 1)."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/with this note/)).toBeNull();
  });
});

// PR 60: the sign-off's Request changes sends the bid back to a step.
describe("sign-off send-back", () => {
  const STEPS = ["requirements", "compliance", "team", "pricing", "proposal"] as const;
  const STEP_REQUIRED = "Sending the sign-off back needs a step. Pick the step to do again.";

  function signOff(): FinalReadinessGateResponse {
    return { ...finalReadinessGate({ ready: true }), send_back_steps: [...STEPS] };
  }

  it("offers the five steps in run order, with the hint", () => {
    render(<GateDecisionPanel gate={signOff()} onDecided={vi.fn()} />);

    const group = screen.getByRole("group", { name: "Send the bid back to" });
    const labels = Array.from(group.querySelectorAll("label")).map((l) => l.textContent);
    expect(labels).toEqual(["Requirements", "Compliance", "Team", "Pricing", "Proposal"]);
    expect(
      screen.getByText(
        "Request changes needs a step and a note. The step you pick runs again with your " +
          "note, and the steps that use its results run again after it. Their reviews open " +
          "again, then the sign-off.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/sends this review back to be done again/)).toBeNull();
    expect(screen.queryByText(/Sections a person edited or approved are kept/)).toBeNull();
  });

  it("adds the kept-sections sentence only with Proposal picked", async () => {
    const user = userEvent.setup();
    render(<GateDecisionPanel gate={signOff()} onDecided={vi.fn()} />);

    await user.click(screen.getByRole("radio", { name: "Pricing" }));
    expect(screen.queryByText(/Sections a person edited or approved are kept/)).toBeNull();
    await user.click(screen.getByRole("radio", { name: "Proposal" }));
    expect(
      screen.getByText(/Sections a person edited or approved are kept; edit them directly\./),
    ).toBeInTheDocument();
  });

  it("does not send the sign-off back without a step, and says so before the note", async () => {
    const user = userEvent.setup();
    render(<GateDecisionPanel gate={signOff()} onDecided={vi.fn()} />);

    // No step and no note: the step is named first, as the server checks it first.
    await user.click(screen.getByRole("button", { name: "Request changes" }));
    expect(decideGate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(STEP_REQUIRED);

    await user.type(screen.getByLabelText("Notes (optional)"), "the ISO entry");
    await user.click(screen.getByRole("button", { name: "Request changes" }));
    expect(decideGate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(STEP_REQUIRED);
  });

  it("asks for a note once a step is picked", async () => {
    const user = userEvent.setup();
    render(<GateDecisionPanel gate={signOff()} onDecided={vi.fn()} />);

    await user.click(screen.getByRole("radio", { name: "Compliance" }));
    await user.click(screen.getByRole("button", { name: "Request changes" }));

    expect(decideGate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Sending a review back needs a note. Say what to look at again.",
    );
  });

  it("sends the picked step with the note", async () => {
    const user = userEvent.setup();
    decideGate.mockResolvedValue(signOff());
    render(<GateDecisionPanel gate={signOff()} onDecided={vi.fn()} />);

    await user.click(screen.getByRole("radio", { name: "Compliance" }));
    await user.type(screen.getByLabelText("Notes (optional)"), "check the ISO expiry");
    await user.click(screen.getByRole("button", { name: "Request changes" }));

    expect(decideGate).toHaveBeenCalledWith(
      BASE.gate_id,
      expect.objectContaining({
        decision: "request_changes",
        notes: "check the ISO expiry",
        send_back_to: "compliance",
      }),
      expect.any(String),
    );
  });

  it("sends no step with an approval, even with one picked", async () => {
    const user = userEvent.setup();
    decideGate.mockResolvedValue(signOff());
    render(<GateDecisionPanel gate={signOff()} onDecided={vi.fn()} />);

    await user.click(screen.getByRole("radio", { name: "Team" }));
    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(decideGate).toHaveBeenCalledTimes(1);
    expect(decideGate.mock.calls[0][1]).not.toHaveProperty("send_back_to");
  });

  it("shows no picker and no hint when no steps are offered", () => {
    render(
      <GateDecisionPanel
        gate={{ ...signOff(), send_back_steps: [], allowed_decisions: ["approve", "reject"] }}
        onDecided={vi.fn()}
      />,
    );
    expect(screen.queryByRole("group", { name: "Send the bid back to" })).toBeNull();
    expect(screen.queryByText(/The step you pick runs again/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Request changes" })).toBeNull();
  });

  it("shows the server's message when the step is refused", async () => {
    const user = userEvent.setup();
    decideGate.mockRejectedValue(
      new apiClient.ApiError(422, {
        error: { code: "SEND_BACK_STEP_REQUIRED", message: STEP_REQUIRED },
      }),
    );
    render(<GateDecisionPanel gate={signOff()} onDecided={vi.fn()} />);

    await user.click(screen.getByRole("radio", { name: "Team" }));
    await user.type(screen.getByLabelText("Notes (optional)"), "look again");
    await user.click(screen.getByRole("button", { name: "Request changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(STEP_REQUIRED);
  });

  it("says which step a decided sign-off was sent back to", () => {
    render(
      <GateDecisionPanel
        gate={{
          ...finalReadinessGate({ ready: true }),
          status: "changes_requested",
          decided_at: "2026-01-02T00:00:00Z",
          decision_payload: {
            decision: "request_changes",
            notes: "the pricing sheet",
            send_back_to: "pricing",
          },
        }}
        onDecided={vi.fn()}
      />,
    );
    expect(screen.getByText("Sent back to Pricing")).toBeInTheDocument();
  });

  it("a review a sign-off redo reopened names the sign-off and its step", async () => {
    getGate.mockResolvedValue({
      ...finalReadinessGate({ ready: true }),
      gate_id: "g-9",
      status: "changes_requested",
      decided_by_name: "Asha Rao",
      decision_payload: {
        decision: "request_changes",
        notes: "Add the 2025 contract.",
        send_back_to: "requirements",
      },
    });
    render(
      <GateDecisionPanel
        gate={{ ...complianceReviewGate(), send_back_number: 3, reopened_from_gate_id: "g-9" }}
        onDecided={vi.fn()}
      />,
    );

    expect(
      await screen.findByText(
        "The sign-off was sent back to Requirements by Asha Rao with this note:",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Add the 2025 contract.", { exact: false })).toBeInTheDocument();
  });
});

// PR 63: claims grounded again after a compliance change. While that runs
// the sign-off's Approve waits; a blocker the waiver cannot pass says so;
// both of the server's refusals are shown in its own words. Fake data.
describe("PR 63: claims being checked again, and a blocker that cannot be waived", () => {
  const WAITS =
    "Claims are being checked again after a compliance change. Approve when the check has finished.";
  const UNWAIVABLE = "Some blockers cannot be waived. Resolve them first; each says how.";

  function gateWithUnwaivable(): FinalReadinessGateResponse {
    const gate = finalReadinessGate({ ready: false });
    gate.summary.blockers.push({
      category: "claims_not_regrounded",
      target_type: "tender",
      target_id: "44444444-4444-4444-4444-444444444444",
      message: "A compliance answer changed, and the proposal's claims could not be checked.",
      waivable: false,
    });
    return gate;
  }

  it("holds Approve back while the claims are being checked again, and only Approve", () => {
    render(
      <GateDecisionPanel
        gate={finalReadinessGate({ ready: true })}
        onDecided={vi.fn()}
        claimsRegrounding
      />,
    );

    expect(screen.getByText(WAITS)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Request changes" })).toBeEnabled();
  });

  it("offers Approve as before when nothing is being checked again", () => {
    render(<GateDecisionPanel gate={finalReadinessGate({ ready: true })} onDecided={vi.fn()} />);

    expect(screen.queryByText(WAITS)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  it("does not hold back another gate's Approve", () => {
    render(
      <GateDecisionPanel gate={complianceReviewGate()} onDecided={vi.fn()} claimsRegrounding />,
    );

    expect(screen.queryByText(WAITS)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  it("says a blocker cannot be waived only when one cannot", () => {
    render(<GateDecisionPanel gate={gateWithUnwaivable()} onDecided={vi.fn()} />);
    expect(screen.getByText(UNWAIVABLE)).toBeInTheDocument();
    cleanup();

    render(<GateDecisionPanel gate={finalReadinessGate({ ready: false })} onDecided={vi.fn()} />);
    expect(screen.queryByText(UNWAIVABLE)).not.toBeInTheDocument();
  });

  it.each([
    [
      "CLAIMS_REGROUNDING",
      "Claims are being checked again after a compliance change. Try again in a moment.",
    ],
    [
      "READINESS_NOT_WAIVABLE",
      "Readiness has a blocker that cannot be waived. Resolve it first; the blocker says how.",
    ],
  ])("shows the server's own sentence for a 409 %s", async (code, message) => {
    const user = userEvent.setup();
    decideGate.mockRejectedValue(new apiClient.ApiError(409, { error: { code, message } }));
    render(<GateDecisionPanel gate={gateWithUnwaivable()} onDecided={vi.fn()} />);

    await user.click(screen.getByRole("checkbox", { name: "Waive outstanding blockers" }));
    await user.type(screen.getByRole("textbox"), "Going ahead.");
    await user.click(screen.getByRole("button", { name: "Approve" }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(
      screen.queryByText("This gate's readiness is stale or unresolved blockers block approval."),
    ).not.toBeInTheDocument();
    expect(decideGate).toHaveBeenCalledTimes(1);
  });
});
