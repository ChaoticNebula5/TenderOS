import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import type { DocumentResponse } from "../api/client";
import { StandInAuthProvider } from "../auth/StandInAuthProvider";
import { AnnounceContext } from "../shell/announce";
import { UploadsContext } from "../uploads/uploadsContext";
import type { Uploads } from "../uploads/uploadsContext";
import type { Batch, FileStep, UploadFile } from "../uploads/uploadStore";
import { UploadAndProcessingStatus } from "./UploadAndProcessingStatus";

// The bid's page while this tab's files are on their way to it, as they are
// when New bid has just opened it: the list is read again as each file ends,
// and "Start processing" is held until none is still arriving. The store is
// stood in for by the batches a test gives; every file and bid is made up.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    listWorkflowRuns: vi.fn(),
    listDocuments: vi.fn(),
    createWorkflowRun: vi.fn(),
  };
});

const listWorkflowRuns = vi.mocked(apiClient.listWorkflowRuns);
const listDocuments = vi.mocked(apiClient.listDocuments);
const createWorkflowRun = vi.mocked(apiClient.createWorkflowRun);

const file = (name: string, at: FileStep): UploadFile => ({
  id: `upload-${name}`,
  name,
  size: 1200,
  refusedHere: false,
  at,
  run: 1,
});

const batch = (tenderId: string, files: UploadFile[]): Batch => ({
  tenderId,
  bidName: "Port operations platform",
  organizationId: "org-1",
  run: 1,
  files,
});

const onBid = (name: string, parse_status = "parsed") =>
  ({ id: `doc-${name}`, filename: name, doc_type: "rfp", parse_status }) as DocumentResponse;

const WAITING: FileStep = { step: "waiting" };
const ADDED: FileStep = { step: "added" };
const sending = (sent: number): FileStep => ({ step: "sending", sent, total: 100 });
const failed = (reason: string): FileStep => ({ step: "failed", reason, again: true });

const announce = vi.fn();

function page(batches: Batch[], tenderId = "tender-1") {
  const uploads: Uploads = {
    batches,
    onCard: new Set(),
    add: vi.fn(),
    retry: vi.fn(),
    dismiss: vi.fn(),
    show: vi.fn(() => () => {}),
    drag: null,
  };
  return (
    <MemoryRouter initialEntries={[`/tenders/${tenderId}`]}>
      <StandInAuthProvider>
        <AnnounceContext.Provider value={announce}>
          <UploadsContext.Provider value={uploads}>
            <Routes>
              <Route path="/tenders/:tenderId" element={<UploadAndProcessingStatus />} />
            </Routes>
          </UploadsContext.Provider>
        </AnnounceContext.Provider>
      </StandInAuthProvider>
    </MemoryRouter>
  );
}

const start = () => screen.getByRole("button", { name: "Start processing" });
const filenames = () =>
  [...document.querySelectorAll("table tbody tr td:first-child")].map((cell) => cell.textContent);
// The first read has answered.
const opened = () => waitFor(() => expect(listDocuments).toHaveBeenCalledTimes(1));

beforeEach(() => {
  listWorkflowRuns.mockResolvedValue([]);
  listDocuments.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the bid's page reads its documents again as each of this tab's files ends", () => {
  it("shows each file as it arrives, with no reload", async () => {
    listDocuments
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([onBid("rfp.pdf", "uploaded")])
      .mockResolvedValue([onBid("rfp.pdf"), onBid("scope.docx", "uploaded")]);
    const view = render(
      page([batch("tender-1", [file("rfp.pdf", sending(40)), file("scope.docx", WAITING)])]),
    );
    await opened();
    expect(filenames()).toEqual([]);

    // The first file has arrived; the second is on its way.
    view.rerender(
      page([batch("tender-1", [file("rfp.pdf", ADDED), file("scope.docx", sending(10))])]),
    );
    await waitFor(() => expect(filenames()).toEqual(["rfp.pdf"]));

    // The last has arrived, and the store has let the bid's batch go with it.
    view.rerender(page([]));
    await waitFor(() => expect(filenames()).toEqual(["rfp.pdf", "scope.docx"]));
  });

  it("reads once for each file that ends, and not while one only moves on", async () => {
    const view = render(
      page([batch("tender-1", [file("rfp.pdf", sending(10)), file("scope.docx", WAITING)])]),
    );
    await opened();

    // More of it has gone, then every byte, then it waits on a busy api:
    // none of these is an end.
    for (const step of [sending(60), { step: "checking" }, { step: "busy", seconds: 5 }] as const) {
      view.rerender(
        page([batch("tender-1", [file("rfp.pdf", step), file("scope.docx", WAITING)])]),
      );
    }
    await Promise.resolve();
    expect(listDocuments).toHaveBeenCalledTimes(1);

    view.rerender(page([batch("tender-1", [file("rfp.pdf", ADDED), file("scope.docx", WAITING)])]));
    await waitFor(() => expect(listDocuments).toHaveBeenCalledTimes(2));

    // Nothing more has ended: showing the page again reads nothing.
    view.rerender(page([batch("tender-1", [file("rfp.pdf", ADDED), file("scope.docx", WAITING)])]));
    await Promise.resolve();
    expect(listDocuments).toHaveBeenCalledTimes(2);
  });

  it("reads again when a file ends not added too: the list is the api's to say", async () => {
    const view = render(page([batch("tender-1", [file("rfp.pdf", sending(10))])]));
    await opened();
    view.rerender(page([batch("tender-1", [file("rfp.pdf", failed("The connection dropped."))])]));
    await waitFor(() => expect(listDocuments).toHaveBeenCalledTimes(2));
    expect(listDocuments).toHaveBeenLastCalledWith("tender-1");
  });

  it("does not read for another bid's files", async () => {
    const view = render(page([batch("tender-2", [file("rfp.pdf", sending(10))])]));
    await opened();
    view.rerender(page([batch("tender-2", [file("rfp.pdf", ADDED)])]));
    view.rerender(page([]));
    await Promise.resolve();
    expect(listDocuments).toHaveBeenCalledTimes(1);
  });

  it("shows no error when one of those reads fails, and keeps the rows it has", async () => {
    listDocuments
      .mockResolvedValueOnce([onBid("rfp.pdf")])
      .mockRejectedValueOnce(new ApiError(503, { detail: "busy" }));
    const view = render(page([batch("tender-1", [file("scope.docx", sending(10))])]));
    await waitFor(() => expect(filenames()).toEqual(["rfp.pdf"]));
    view.rerender(page([]));
    await waitFor(() => expect(listDocuments).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Failed to load documents")).toBeNull();
    expect(filenames()).toEqual(["rfp.pdf"]);
  });
});

describe("the bid's page while nothing has arrived yet", () => {
  it("says files are on their way, in place of saying there are no documents", async () => {
    const view = render(
      page([batch("tender-1", [file("rfp.pdf", sending(10)), file("scope.docx", WAITING)])]),
    );
    expect(
      await screen.findByText(
        "No documents have arrived yet. 2 files are on their way, and each shows here once it is added.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("No documents uploaded yet")).toBeNull();

    // Both ended not added, and the bid still has none: now it has no documents.
    view.rerender(
      page([
        batch("tender-1", [
          file("rfp.pdf", failed("The connection dropped.")),
          file("scope.docx", failed("The connection dropped.")),
        ]),
      ]),
    );
    expect(await screen.findByText("No documents uploaded yet")).toBeInTheDocument();
    expect(screen.queryByText(/on their way/)).toBeNull();
  });

  it("still says there are no documents on a bid no file is coming to", async () => {
    render(page([batch("tender-2", [file("rfp.pdf", sending(10))])]));
    expect(await screen.findByText("No documents uploaded yet")).toBeInTheDocument();
  });
});

describe("Start processing while this tab's files are still arriving", () => {
  const HELD_FOR_TWO =
    "2 files are still being sent to this bid. Processing can start once they have arrived.";

  it.each<[string, FileStep]>([
    ["waiting for its turn", WAITING],
    ["being sent", sending(40)],
    ["being checked by the api", { step: "checking" }],
    ["waiting on a busy api", { step: "busy", seconds: 5 }],
    ["being looked for after no answer", { step: "settling" }],
  ])("is held by a file %s: a press starts nothing and says why", async (_what, step) => {
    render(page([batch("tender-1", [file("rfp.pdf", step)])]));
    await opened();
    const reason =
      "1 file is still being sent to this bid. Processing can start once it has arrived.";
    expect(screen.getByText(reason)).toBeInTheDocument();
    // Enabled, so it keeps its place in the Tab order and can say why.
    expect(start()).toBeEnabled();
    expect(start()).not.toHaveAttribute("aria-disabled");
    expect(start()).toHaveAccessibleDescription(reason);

    fireEvent.click(start());
    expect(createWorkflowRun).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it("counts the files still arriving, and lets go once none is", async () => {
    createWorkflowRun.mockRejectedValue(new ApiError(409, {}));
    const view = render(
      page([batch("tender-1", [file("rfp.pdf", sending(40)), file("scope.docx", WAITING)])]),
    );
    await opened();
    expect(start()).toHaveAccessibleDescription(HELD_FOR_TWO);
    fireEvent.click(start());
    expect(createWorkflowRun).not.toHaveBeenCalled();

    view.rerender(page([]));
    await waitFor(() => expect(start()).not.toHaveAccessibleDescription());
    expect(screen.queryByText(/still being sent/)).toBeNull();
    fireEvent.click(start());
    await waitFor(() => expect(createWorkflowRun).toHaveBeenCalledTimes(1));
    expect(createWorkflowRun.mock.calls[0][0]).toBe("tender-1");
  });

  it("is not held by a file that was not added, and names it beside the button", async () => {
    createWorkflowRun.mockRejectedValue(new ApiError(409, {}));
    render(
      page([
        batch("tender-1", [
          file("rfp.pdf", ADDED),
          file("scope.docx", failed("The connection dropped while the file was being sent.")),
        ]),
      ]),
    );
    await opened();
    const without = "scope.docx was not added to this bid. A run started now will not read it.";
    expect(screen.getByText(without)).toBeInTheDocument();
    expect(start()).toHaveAccessibleDescription(without);
    expect(screen.queryByText(/still being sent/)).toBeNull();

    fireEvent.click(start());
    await waitFor(() => expect(createWorkflowRun).toHaveBeenCalledTimes(1));
    expect(announce).not.toHaveBeenCalled();
  });

  it("says both when one file is arriving and another was not added, and is held", async () => {
    render(
      page([
        batch("tender-1", [
          file("rfp.pdf", failed("The connection dropped.")),
          file("boq.xlsx", failed("The connection dropped.")),
          file("scope.docx", sending(40)),
        ]),
      ]),
    );
    await opened();
    expect(start()).toHaveAccessibleDescription(
      "1 file is still being sent to this bid. Processing can start once it has arrived. rfp.pdf and boq.xlsx were not added to this bid. A run started now will not read them.",
    );
    fireEvent.click(start());
    expect(createWorkflowRun).not.toHaveBeenCalled();
  });

  it("is not held by another bid's files", async () => {
    createWorkflowRun.mockRejectedValue(new ApiError(409, {}));
    render(page([batch("tender-2", [file("rfp.pdf", sending(40))])]));
    await opened();
    expect(start()).not.toHaveAccessibleDescription();
    fireEvent.click(start());
    await waitFor(() => expect(createWorkflowRun).toHaveBeenCalledTimes(1));
  });
});
