import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import type { WorkflowRunResponse } from "../api/client";
import { CancelRunControl } from "./CancelRunControl";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return { ...actual, cancelWorkflowRun: vi.fn() };
});

const cancelWorkflowRun = vi.mocked(apiClient.cancelWorkflowRun);

function cancelled(id: string): WorkflowRunResponse {
  return {
    id,
    tender_id: "tender-1",
    langgraph_thread_id: "thread-1",
    status: "cancelled",
    plan_version: 1,
    prompt_bundle_version: "v1",
    started_at: "2026-01-01T00:00:00Z",
    completed_at: "2026-01-01T00:05:00Z",
    created_at: "2026-01-01T00:00:00Z",
  };
}

const read = () => vi.fn().mockResolvedValue(undefined);
// A press puts focus on the button; fireEvent.click alone does not.
function open() {
  const button = screen.getByRole("button", { name: "Cancel this run" });
  button.focus();
  fireEvent.click(button);
}
const question = () => screen.queryByRole("group", { name: "Cancel this run?" });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("CancelRunControl", () => {
  it("says when the run started, beside the button", () => {
    render(
      <CancelRunControl runId="run-A" started="Started at 14:19 today." onCancelled={read()} />,
    );
    expect(screen.getByText("Started at 14:19 today.")).toBeInTheDocument();
  });

  it("asks before it cancels, and cancels nothing on the safe answer", () => {
    render(<CancelRunControl runId="run-A" started={null} onCancelled={read()} />);
    open();
    expect(question()).toBeInTheDocument();
    // The safe button has focus, and takes the question away.
    const keep = screen.getByRole("button", { name: "Keep it running" });
    expect(keep).toHaveFocus();
    fireEvent.click(keep);
    expect(question()).not.toBeInTheDocument();
    expect(cancelWorkflowRun).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Cancel this run" })).toHaveFocus();
  });

  it("cancels the run the question was opened for, then has the page read again", async () => {
    cancelWorkflowRun.mockResolvedValue(cancelled("run-A"));
    const onCancelled = read();
    render(<CancelRunControl runId="run-A" started={null} onCancelled={onCancelled} />);

    open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel the run" }));

    await waitFor(() => expect(onCancelled).toHaveBeenCalledTimes(1));
    expect(cancelWorkflowRun).toHaveBeenCalledTimes(1);
    expect(cancelWorkflowRun).toHaveBeenCalledWith("run-A");
    // The read could not show the run as cancelled here, so the question closes.
    await waitFor(() => expect(question()).not.toBeInTheDocument());
  });

  it("says why when the api refuses, and keeps the question open", async () => {
    cancelWorkflowRun.mockRejectedValue(new apiClient.ApiError(403, null));
    const onCancelled = read();
    render(<CancelRunControl runId="run-A" started={null} onCancelled={onCancelled} />);

    open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel the run" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Your role cannot cancel runs.");
    expect(question()).toBeInTheDocument();
    expect(onCancelled).not.toHaveBeenCalled();
  });

  it("closes a question opened for run A when the followed run changes straight to run B", async () => {
    // A question opened for run A must not still be open on run B, where its
    // yes would cancel a run the person was never asked about.
    cancelWorkflowRun.mockResolvedValue(cancelled("run-B"));
    const onCancelled = read();
    const { rerender } = render(
      <CancelRunControl runId="run-A" started={null} onCancelled={onCancelled} />,
    );

    open();
    expect(question()).toBeInTheDocument();

    rerender(<CancelRunControl runId="run-B" started={null} onCancelled={onCancelled} />);

    expect(question()).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel this run" })).toBeInTheDocument();

    // Asked again, now about run B: yes cancels run B, and never run A.
    open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel the run" }));
    await waitFor(() => expect(onCancelled).toHaveBeenCalledTimes(1));
    expect(cancelWorkflowRun).toHaveBeenCalledTimes(1);
    expect(cancelWorkflowRun).toHaveBeenCalledWith("run-B");
  });
});
