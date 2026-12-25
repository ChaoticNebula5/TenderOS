import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import type { DocumentResponse, WorkflowRunResponse } from "../api/client";
import { StandInAuthProvider } from "../auth/StandInAuthProvider";
import { TenderLayout } from "../shell/TenderLayout";
import { UploadAndProcessingStatus } from "./UploadAndProcessingStatus";

// The bid's documents page (/tenders/:tenderId/documents): the list, the
// upload, Retry and the parse poll. Starting a run, the run's progress,
// cancelling and the spend cap moved to the Bid page, and their tests with
// them (Bid.test.tsx, the bid/ tests, CancelRunControl.test.tsx). What is
// held here about them is that this page no longer does any of it.

// jsdom has no EventSource. This one only counts: the page must open none.
class CountedEventSource {
  static instances = 0;
  constructor() {
    CountedEventSource.instances += 1;
  }
  close(): void {}
}

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    listWorkflowRuns: vi.fn(),
    listDocuments: vi.fn(),
    listWorkflowTasks: vi.fn(),
    getWorkflowRun: vi.fn(),
    mintWorkflowEventsTicket: vi.fn(),
    uploadDocument: vi.fn(),
    reprocessDocument: vi.fn(),
    createWorkflowRun: vi.fn(),
    listGates: vi.fn(),
    cancelWorkflowRun: vi.fn(),
  };
});

const listWorkflowRuns = vi.mocked(apiClient.listWorkflowRuns);
const listDocuments = vi.mocked(apiClient.listDocuments);
const listWorkflowTasks = vi.mocked(apiClient.listWorkflowTasks);
const getWorkflowRun = vi.mocked(apiClient.getWorkflowRun);
const mintWorkflowEventsTicket = vi.mocked(apiClient.mintWorkflowEventsTicket);
const uploadDocument = vi.mocked(apiClient.uploadDocument);
const reprocessDocument = vi.mocked(apiClient.reprocessDocument);
const createWorkflowRun = vi.mocked(apiClient.createWorkflowRun);
const listGates = vi.mocked(apiClient.listGates);

beforeEach(() => {
  CountedEventSource.instances = 0;
  vi.stubGlobal("EventSource", CountedEventSource);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function failedRun(): WorkflowRunResponse {
  return {
    id: "run-1",
    tender_id: "tender-1",
    langgraph_thread_id: "thread-1",
    status: "failed",
    plan_version: 1,
    prompt_bundle_version: "v1",
    started_at: "2026-01-01T00:00:00Z",
    completed_at: "2026-01-01T00:05:00Z",
    created_at: "2026-01-01T00:00:00Z",
  };
}

function renderAt(tenderId: string) {
  return render(
    <MemoryRouter initialEntries={[`/tenders/${tenderId}/documents`]}>
      <StandInAuthProvider>
        <Routes>
          <Route path="/tenders/:tenderId/documents" element={<UploadAndProcessingStatus />} />
        </Routes>
      </StandInAuthProvider>
    </MemoryRouter>,
  );
}

// Fixture values are fake.
function parsedDocument(): DocumentResponse {
  return {
    id: "doc-1",
    filename: "rfp.pdf",
    doc_type: "rfp",
    parse_status: "parsed",
  } as DocumentResponse;
}

function documentWith(parse_status: string): DocumentResponse {
  return { ...parsedDocument(), parse_status } as DocumentResponse;
}

describe("the documents page", () => {
  it("is titled Documents, and starts, cancels and decides nothing", async () => {
    listDocuments.mockResolvedValue([parsedDocument()]);
    renderAt("tender-1");

    await screen.findByText("rfp.pdf");
    expect(screen.getByRole("heading", { level: 1, name: "Documents" })).toBeInTheDocument();
    // No run is started, followed or cancelled from here, and no review is
    // decided: each lives on the Bid page alone.
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByText(/Start/)).toBeNull();
    expect(screen.queryByText(/Cancel/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Cost budget gate" })).toBeNull();
    expect(CountedEventSource.instances).toBe(0);
    expect(listWorkflowRuns).not.toHaveBeenCalled();
    expect(getWorkflowRun).not.toHaveBeenCalled();
    expect(listWorkflowTasks).not.toHaveBeenCalled();
    expect(listGates).not.toHaveBeenCalled();
    expect(mintWorkflowEventsTicket).not.toHaveBeenCalled();
    expect(createWorkflowRun).not.toHaveBeenCalled();
  });

  it("keeps the parse cell's DOM text the backend word (the end-to-end run compares it to 'parsed')", async () => {
    listDocuments.mockResolvedValue([parsedDocument()]);
    const { container } = renderAt("tender-1");

    await screen.findByText("rfp.pdf");
    const cell = container.querySelector("table tbody tr td:nth-child(3)");
    expect(cell?.textContent).toBe("parsed");
    expect(cell?.querySelector(".parse-status .status-badge--ready")).not.toBeNull();
  });

  it("does not claim 'no documents' before the documents have loaded", async () => {
    let resolveDocuments: (docs: DocumentResponse[]) => void = () => {};
    listDocuments.mockReturnValue(
      new Promise<DocumentResponse[]>((r) => {
        resolveDocuments = r;
      }),
    );
    renderAt("tender-1");

    expect(screen.queryByText("No documents uploaded yet")).toBeNull();
    resolveDocuments([]);
    expect(await screen.findByText("No documents uploaded yet")).toBeInTheDocument();
  });

  it("has no links of its own: the strip above it has them", async () => {
    listDocuments.mockResolvedValue([]);
    renderAt("tender-1");

    await screen.findByText("No documents uploaded yet");
    expect(screen.queryAllByRole("link")).toEqual([]);
  });

  it("offers Retry for a file that could not be read, and shows the answer", async () => {
    listDocuments.mockResolvedValue([documentWith("failed")]);
    reprocessDocument.mockResolvedValue(documentWith("queued"));
    const { container } = renderAt("tender-1");

    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));

    await waitFor(() =>
      expect(container.querySelector("table tbody tr td:nth-child(3)")?.textContent).toBe("queued"),
    );
    expect(reprocessDocument).toHaveBeenCalledWith("doc-1");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("leaves the run's status to the tender bar's own read", async () => {
    listWorkflowRuns.mockResolvedValue([failedRun()]);
    listDocuments.mockResolvedValue([]);
    const { container } = render(
      <MemoryRouter initialEntries={["/tenders/tender-1/documents"]}>
        <StandInAuthProvider>
          <Routes>
            <Route element={<TenderLayout />}>
              <Route path="/tenders/:tenderId/documents" element={<UploadAndProcessingStatus />} />
            </Route>
          </Routes>
        </StandInAuthProvider>
      </MemoryRouter>,
    );

    await screen.findByText("No documents uploaded yet");
    await waitFor(() =>
      expect(container.querySelector(".tender-bar .status-badge")).toHaveTextContent("Failed"),
    );
    expect(container.querySelector(".tender-bar .status-badge")?.closest("main")).toBeNull();
    // The bar read the run list. The page read no run at all.
    expect(getWorkflowRun).not.toHaveBeenCalled();
  });
});

// CI run 39983426118 (Dependabot #33): the E2E uploaded a document on a
// freshly opened screen, the upload's row appeared, and the screen's first
// documents read, sent before the upload and answered after it, replaced
// the list with its empty picture. The table stayed at 0 rows and the spec
// timed out. Here the first read is held until the upload has landed, then
// answers with the list as it was when it started.
describe("an upload that lands before the first documents read answers", () => {
  it("keeps the uploaded row, then shows the server's list", async () => {
    const uploaded = { ...parsedDocument(), id: "doc-new", filename: "rfp.pdf" };
    let answerFirstRead: (docs: DocumentResponse[]) => void = () => {};
    let answerReread: (docs: DocumentResponse[]) => void = () => {};
    listDocuments
      .mockReturnValueOnce(
        new Promise<DocumentResponse[]>((r) => {
          answerFirstRead = r;
        }),
      )
      .mockReturnValueOnce(
        new Promise<DocumentResponse[]>((r) => {
          answerReread = r;
        }),
      );
    uploadDocument.mockResolvedValue(uploaded);
    const { container } = renderAt("tender-1");

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "rfp.pdf")] } });
    expect(await screen.findByText("rfp.pdf")).toBeInTheDocument();

    // The screen reads the list once more after the upload, so what it
    // shows ends as the server's state, not only the upload's own answer.
    // That read is held too: the first read answers before it, as in CI.
    await waitFor(() => expect(listDocuments).toHaveBeenCalledTimes(2));
    answerFirstRead([]);
    await new Promise((r) => setTimeout(r, 0));

    // The race itself: the late, older answer must not remove the row.
    expect(container.querySelectorAll("table tbody tr")).toHaveLength(1);

    answerReread([{ ...uploaded, parse_status: "parsing" }]);
    await screen.findByText("parsing");
    expect(container.querySelectorAll("table tbody tr")).toHaveLength(1);
  });
});

describe("plan item 78: parse status updates without a reload", () => {
  // Only the timers and the clock are faked (the poll's idle limit reads
  // Date.now()): the page's reads are mocked promises, and
  // each 1 s step gets its own act() so a read's answer schedules the next
  // read before time moves on (as in useBoundedPoll.test.ts).
  async function advance(ms: number) {
    if (ms === 0) {
      await act(async () => {}); // let answered reads apply
      return;
    }
    for (let left = ms; left > 0; left -= 1_000) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(Math.min(left, 1_000));
      });
    }
  }

  function parseCell(): string | null | undefined {
    return document.querySelector("table tbody tr td:nth-child(3)")?.textContent;
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the list again while a document is being parsed, and stops once none is", async () => {
    listDocuments
      .mockResolvedValueOnce([documentWith("uploaded")])
      .mockResolvedValueOnce([documentWith("parsing")])
      .mockResolvedValue([parsedDocument()]);

    renderAt("tender-1");
    await advance(0);
    expect(parseCell()).toBe("uploaded");

    await advance(2_000);
    expect(parseCell()).toBe("parsing");
    await advance(2_000);
    expect(parseCell()).toBe("parsed");

    const reads = listDocuments.mock.calls.length;
    await advance(10 * 60_000);
    expect(listDocuments).toHaveBeenCalledTimes(reads);
  });

  it("says it stopped checking after 15 minutes with no change, and Check again reads at once", async () => {
    listDocuments.mockResolvedValue([documentWith("parsing")]);

    renderAt("tender-1");
    await advance(15 * 60_000 + 30_000);
    expect(
      screen.getByText("Stopped checking parse progress: nothing has changed for 15 minutes."),
    ).toBeInTheDocument();
    const reads = listDocuments.mock.calls.length;
    await advance(60 * 60_000);
    expect(listDocuments).toHaveBeenCalledTimes(reads);

    listDocuments.mockResolvedValue([parsedDocument()]);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await advance(0);
    expect(listDocuments).toHaveBeenCalledTimes(reads + 1);
    expect(parseCell()).toBe("parsed");
    expect(screen.queryByText(/Stopped checking/)).not.toBeInTheDocument();
  });

  it("shows no error for a failed poll read, and the next read still lands", async () => {
    listDocuments
      .mockResolvedValueOnce([documentWith("parsing")])
      .mockRejectedValueOnce(new ApiError(503, { detail: "busy" }))
      .mockResolvedValue([parsedDocument()]);

    renderAt("tender-1");
    await advance(0);
    await advance(2_000);
    expect(screen.queryByText("Failed to load documents")).not.toBeInTheDocument();
    expect(parseCell()).toBe("parsing");

    await advance(4_000);
    expect(parseCell()).toBe("parsed");
  });
});
