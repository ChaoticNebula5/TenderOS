import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import type { GateResponse } from "../api/client";
import { StandInAuthProvider } from "../auth/StandInAuthProvider";
import { accessTokenOf, person } from "../auth/testPeople";
import { expectBusy } from "../components/ui/testBusy";
import { SpendDecision } from "./SpendDecision";

// The spend cap's two buttons: what each sends, that stopping asks first, and
// where the words about a decision that did not save are shown. The sending
// itself (retries, what a refusal means) is gates/settleDecision.test.ts's.
// Every value is made up.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return { ...actual, decideGate: vi.fn(), getGate: vi.fn() };
});

const decideGate = vi.mocked(apiClient.decideGate);
const getGate = vi.mocked(apiClient.getGate);

const GATE = {
  gate_id: "gate-spend",
  gate_type: "cost_budget",
  workflow_run_id: "run-1",
  status: "pending",
  targets: [],
  summary: { accumulated_cost_usd: 25.62, budget_usd: 25, overage_usd: 0.62 },
  allowed_decisions: ["approve", "reject"],
  decision_payload: null,
  decided_by: null,
  requested_at: "2026-12-18T04:42:00Z",
  decided_at: null,
} as unknown as GateResponse;

const decidedAs = (decision: "approve" | "reject") =>
  ({
    ...GATE,
    status: decision === "approve" ? "approved" : "rejected",
    decision_payload: { decision },
    decided_by: "u1",
    decided_at: "2026-12-18T06:30:00Z",
  }) as unknown as GateResponse;

const onDecided = vi.fn();

function show() {
  return render(
    <StandInAuthProvider me={person()}>
      <MemoryRouter initialEntries={["/tenders/b1"]}>
        <Routes>
          <Route
            path="/tenders/:tenderId"
            element={
              <SpendDecision
                gate={GATE}
                approveWords="Approve and carry on"
                stopWords="Stop the bid"
                onDecided={onDecided}
              />
            }
          />
        </Routes>
      </MemoryRouter>
    </StandInAuthProvider>,
  );
}

const approve = () => screen.getByRole("button", { name: "Approve and carry on" });
const stop = () => screen.getByRole("button", { name: "Stop the bid" });
const question = () => screen.getByRole("group", { name: "Stop this bid?" });

beforeEach(() => {
  // A refusal reads the review again. Unless a test says what it finds, it
  // finds the review still open.
  getGate.mockResolvedValue(GATE);
  apiClient.startSession(accessTokenOf("u1"));
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe("Approve and carry on", () => {
  it("sends the approval at once, with no question, and tells the page when it is saved", async () => {
    decideGate.mockResolvedValue(decidedAs("approve"));
    show();
    fireEvent.click(approve());

    await waitFor(() => expect(onDecided).toHaveBeenCalled());
    expect(decideGate).toHaveBeenCalledTimes(1);
    expect(decideGate.mock.calls[0][0]).toBe("gate-spend");
    expect(decideGate.mock.calls[0][1]).toMatchObject({ decision: "approve" });
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is busy while it is being saved, and Stop cannot be pressed meanwhile", async () => {
    decideGate.mockReturnValue(new Promise(() => {}));
    show();
    fireEvent.click(approve());
    const saving = await screen.findByRole("button", { name: "Approving" });
    expectBusy(saving);
    expect(stop()).toBeDisabled();
  });

  it("says why under the buttons when the api refuses, and keeps both buttons", async () => {
    decideGate.mockRejectedValue(new ApiError(403, {}));
    show();
    fireEvent.click(approve());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your role cannot decide this review.",
    );
    expect(screen.queryByRole("group")).toBeNull();
    expect(approve()).toBeEnabled();
    expect(stop()).toBeEnabled();
    expect(onDecided).not.toHaveBeenCalled();
  });
});

describe("Stop the bid", () => {
  it("asks first, with the safe answer in focus, and sends nothing", () => {
    show();
    stop().focus();
    fireEvent.click(stop());
    expect(decideGate).not.toHaveBeenCalled();
    expect(question()).toHaveAccessibleDescription(
      "The run ends here and cannot be carried on. Everything found so far is kept, and a new run starts from the beginning.",
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep it open" }));
    // Both buttons stay on the page behind the question.
    expect(approve()).toBeEnabled();
    expect(screen.getAllByRole("button", { name: "Stop the bid" })).toHaveLength(2);
  });

  it("closes on the safe answer, and gives focus back to the button that asked", () => {
    show();
    stop().focus();
    fireEvent.click(stop());
    fireEvent.click(screen.getByRole("button", { name: "Keep it open" }));
    expect(screen.queryByRole("group")).toBeNull();
    expect(decideGate).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(stop());
  });

  it("sends the stop when confirmed, and tells the page when it is saved", async () => {
    decideGate.mockResolvedValue(decidedAs("reject"));
    show();
    fireEvent.click(stop());
    fireEvent.click(within(question()).getByRole("button", { name: "Stop the bid" }));

    await waitFor(() => expect(onDecided).toHaveBeenCalled());
    expect(decideGate).toHaveBeenCalledTimes(1);
    expect(decideGate.mock.calls[0][1]).toMatchObject({ decision: "reject", notes: null });
  });

  it("says why inside the question when the api refuses, and leaves it open", async () => {
    decideGate.mockRejectedValue(new ApiError(403, {}));
    show();
    fireEvent.click(stop());
    fireEvent.click(within(question()).getByRole("button", { name: "Stop the bid" }));
    expect(await within(question()).findByRole("alert")).toHaveTextContent(
      "Your role cannot decide this review.",
    );
    // Said once, in the question, and not again under the buttons.
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("a press on Approve closes the question", () => {
    decideGate.mockReturnValue(new Promise(() => {}));
    show();
    fireEvent.click(stop());
    fireEvent.click(approve());
    expect(screen.queryByRole("group")).toBeNull();
    expect(decideGate.mock.calls[0][1]).toMatchObject({ decision: "approve" });
  });
});

describe("a decision nobody can say was saved", () => {
  it("offers Check again, which asks the api what happened", async () => {
    vi.useFakeTimers();
    decideGate.mockRejectedValue(new TypeError("Failed to fetch"));
    getGate.mockRejectedValue(new TypeError("Failed to fetch"));
    show();
    fireEvent.click(approve());
    // The sending tries again by itself before it gives up.
    await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not reach the server, so it is not known whether your decision was saved.",
    );

    // It was saved after all.
    getGate.mockResolvedValue(decidedAs("approve"));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    expect(onDecided).toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
