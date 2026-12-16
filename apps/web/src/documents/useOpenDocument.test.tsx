import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  documentRestrictedTo,
  fetchDocumentFile,
  openTabForFile,
  presentDocumentFile,
} from "../api/client";
import type { DocumentPlace } from "./sourceWords";
import { useOpenDocument } from "./useOpenDocument";

vi.mock("../api/client", async (original) => ({
  ...(await original<typeof import("../api/client")>()),
  documentRestrictedTo: vi.fn(),
  fetchDocumentFile: vi.fn(),
  openTabForFile: vi.fn(),
  presentDocumentFile: vi.fn(),
}));

const PDF: DocumentPlace = { document_id: "rfp", document_filename: "RFP.pdf", page_num: 67 };
const SHEET: DocumentPlace = { document_id: "rates", document_filename: "Rates.xlsx" };
const FILE = { blob: new Blob(), filename: "RFP.pdf", viewable: true };

const tab = { close: vi.fn() } as unknown as Window;
let arrive: (file: typeof FILE) => void;
let fail: (error: unknown) => void;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(openTabForFile).mockReturnValue(tab);
  vi.mocked(documentRestrictedTo).mockReturnValue(null);
  vi.mocked(fetchDocumentFile).mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        arrive = resolve;
        fail = reject;
      }),
  );
});

afterEach(() => {
  cleanup();
});

const start = (place: DocumentPlace | null) =>
  renderHook((now: DocumentPlace | null) => useOpenDocument(now), { initialProps: place });

describe("useOpenDocument", () => {
  it("opens the tab inside the press, and shows the file in it when it comes", async () => {
    const { result } = start(PDF);
    act(() => result.current.open());

    // Before the file has come.
    expect(openTabForFile).toHaveBeenCalledWith("Opening RFP.pdf...");
    expect(fetchDocumentFile).toHaveBeenCalledWith("rfp");
    expect(result.current.opening).toBe(true);
    expect(presentDocumentFile).not.toHaveBeenCalled();

    await act(async () => arrive(FILE));
    expect(presentDocumentFile).toHaveBeenCalledExactlyOnceWith(FILE, 67, tab);
    expect(result.current).toMatchObject({ opening: false, problem: null });
    expect(tab.close).not.toHaveBeenCalled();
  });

  it("opens no tab for a file that will be saved", async () => {
    const { result } = start(SHEET);
    act(() => result.current.open());
    expect(openTabForFile).not.toHaveBeenCalled();

    await act(async () => arrive(FILE));
    expect(presentDocumentFile).toHaveBeenCalledExactlyOnceWith(FILE, undefined, null);
  });

  it("closes the tab and says who can open it, when it is refused", async () => {
    vi.mocked(documentRestrictedTo).mockReturnValue("pricing");
    const { result } = start(PDF);
    act(() => result.current.open());
    await act(async () => fail(new ApiError(403, "refused", null)));

    expect(tab.close).toHaveBeenCalledOnce();
    expect(presentDocumentFile).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({
      opening: false,
      problem: "Only pricing roles can open this file.",
    });
  });

  it.each([
    ["has gone", new ApiError(404, "gone", null), "This file is no longer here."],
    ["fails", new ApiError(500, "broken", null), "The file could not be opened. Try again."],
    ["never answers", new TypeError("network"), "The file could not be opened. Try again."],
  ])("closes the tab and says so, when the file %s", async (_name, error, words) => {
    const { result } = start(PDF);
    act(() => result.current.open());
    await act(async () => fail(error));

    expect(tab.close).toHaveBeenCalledOnce();
    expect(result.current.problem).toBe(words);
  });

  it("takes the last problem away at the next press", async () => {
    const { result } = start(PDF);
    act(() => result.current.open());
    await act(async () => fail(new TypeError("network")));
    act(() => result.current.open());

    expect(result.current).toMatchObject({ opening: true, problem: null });
  });

  it("says nothing about a document that is no longer the one shown", async () => {
    const { result, rerender } = start(PDF);
    act(() => result.current.open());
    rerender(SHEET);
    expect(result.current.opening).toBe(false);

    await act(async () => fail(new TypeError("network")));
    expect(tab.close).toHaveBeenCalledOnce();
    expect(result.current.problem).toBeNull();
  });

  it("does nothing when there is no document", () => {
    const { result } = start(null);
    act(() => result.current.open());
    expect(fetchDocumentFile).not.toHaveBeenCalled();
    expect(result.current.opening).toBe(false);
  });
});
