import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import type { OperationResponse, SubmissionPackResponse } from "../api/client";
import { SubmissionPackPanel } from "./SubmissionPackPanel";

// PR 61: the Readiness page's submission pack block. The build follows its
// operation over SSE (jsdom has no EventSource; a minimal fake records the
// streams opened), then reads the pack again. Every fixture value is fake.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    getSubmissionPack: vi.fn(),
    requestSubmissionPack: vi.fn(),
    fetchSubmissionPackFile: vi.fn(),
    presentDocumentFile: vi.fn(),
    getActiveOperation: vi.fn(),
    getOperation: vi.fn(),
    mintOperationEventsTicket: vi.fn(),
  };
});

const getSubmissionPack = vi.mocked(apiClient.getSubmissionPack);
const requestSubmissionPack = vi.mocked(apiClient.requestSubmissionPack);
const fetchSubmissionPackFile = vi.mocked(apiClient.fetchSubmissionPackFile);
const presentDocumentFile = vi.mocked(apiClient.presentDocumentFile);
const getActiveOperation = vi.mocked(apiClient.getActiveOperation);
const getOperation = vi.mocked(apiClient.getOperation);
const mintOperationEventsTicket = vi.mocked(apiClient.mintOperationEventsTicket);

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

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  getActiveOperation.mockResolvedValue(null);
  mintOperationEventsTicket.mockResolvedValue({ ticket: "fake-ticket", expires_in_seconds: 30 });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function operation(status: OperationResponse["status"]): OperationResponse {
  return {
    operation_id: "op-pack",
    tender_id: "tender-a",
    kind: "submission_pack",
    status,
    error_code: null,
    error_message: null,
    created_at: "2026-01-01T00:00:00Z",
    started_at: null,
    finished_at: null,
  };
}

function pack(overrides: Partial<SubmissionPackResponse> = {}): SubmissionPackResponse {
  return {
    built_at: "2026-01-02T10:00:00Z",
    built_by_name: "Fake Builder",
    file_size_bytes: 1234,
    sha256: "a".repeat(64),
    state: "not_signed_off",
    changed_files: [],
    sign_off: null,
    entries: [],
    up_to_date: true,
    ...overrides,
  };
}

describe("SubmissionPackPanel", () => {
  it("is hidden for a role that may not view the pack (403)", async () => {
    getSubmissionPack.mockRejectedValue(new apiClient.ApiError(403, { error: {} }));

    render(<SubmissionPackPanel tenderId="tender-a" />);

    await waitFor(() => expect(getSubmissionPack).toHaveBeenCalledWith("tender-a"));
    expect(screen.queryByRole("heading", { name: "Submission pack" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Build the submission pack" }),
    ).not.toBeInTheDocument();
  });

  it("builds the pack, follows its operation and then offers the download", async () => {
    const user = userEvent.setup();
    getSubmissionPack.mockResolvedValueOnce(null).mockResolvedValueOnce(pack());
    requestSubmissionPack.mockResolvedValue(operation("queued"));
    getOperation
      .mockResolvedValueOnce(operation("running"))
      .mockResolvedValueOnce(operation("succeeded"));

    render(<SubmissionPackPanel tenderId="tender-a" />);
    expect(
      await screen.findByText("No submission pack has been built for this tender yet."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Build the submission pack" }));
    expect(requestSubmissionPack).toHaveBeenCalledWith("tender-a");
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    await waitFor(() => expect(getOperation).toHaveBeenCalledTimes(1));
    act(() => FakeEventSource.instances.at(-1)!.onmessage?.(new MessageEvent("message")));

    expect(
      await screen.findByRole("button", { name: "Download the submission pack" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/not signed off; built/)).toBeInTheDocument();
  });

  it("says a pack is out of date, and downloads it", async () => {
    const user = userEvent.setup();
    getSubmissionPack.mockResolvedValue(
      pack({ state: "changed_since_sign_off", up_to_date: false }),
    );
    const file = { filename: "t-1-submission-pack.zip", viewable: false, blob: new Blob() };
    fetchSubmissionPackFile.mockResolvedValue(file);

    render(<SubmissionPackPanel tenderId="tender-a" />);
    expect(
      await screen.findByText(/changed since the sign-off, out of date; built/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Download the submission pack" }));
    await waitFor(() => expect(presentDocumentFile).toHaveBeenCalledWith(file));
    expect(fetchSubmissionPackFile).toHaveBeenCalledWith("tender-a");
  });
});
