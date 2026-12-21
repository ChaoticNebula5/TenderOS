import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, listTenders } from "../api/client";
import type { BidListItemResponse, BidListState } from "../api/client";
import { POLL_FIRST_DELAY_MS } from "../hooks/useBoundedPoll";
import { bid, run } from "./testBids";
import { QUIET_READ_FLOOR_MS, useBidList } from "./useBidList";

// When the list is read, and what the page is told about each read.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, listTenders: vi.fn() };
});

const served: Record<BidListState, BidListItemResponse[]> = { open: [], closed: [], all: [] };

// Lets every answer already given reach the hook.
const settle = () => act(async () => vi.advanceTimersByTimeAsync(0));
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const reads = () => vi.mocked(listTenders).mock.calls.length;

function focusWindow() {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-18T06:30:00Z"));
  served.open = [bid()];
  served.closed = [];
  served.all = served.open;
  vi.mocked(listTenders).mockImplementation(
    async (_org: string, state: BidListState = "open") => served[state],
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("useBidList: First time", () => {
  it("is First time only when the organisation has no bid in any state", async () => {
    served.open = [];
    served.all = [];
    const { result } = renderHook(() => useBidList("org-1", "open", { askFirstTime: true }));
    await settle();
    expect(result.current.firstTime).toBe(true);
    expect(vi.mocked(listTenders).mock.calls).toEqual([
      ["org-1", "open"],
      ["org-1", "all"],
    ]);
  });

  it("is not First time when only closed bids exist", async () => {
    served.open = [];
    served.all = [bid({ status: "lost" })];
    const { result } = renderHook(() => useBidList("org-1", "open", { askFirstTime: true }));
    await settle();
    expect(result.current.bids).toEqual([]);
    expect(result.current.firstTime).toBe(false);
  });

  it("does not ask about every state when open bids exist, or when the page does not ask", async () => {
    renderHook(() => useBidList("org-1", "open", { askFirstTime: true }));
    await settle();
    served.open = [];
    renderHook(() => useBidList("org-1", "open"));
    await settle();
    expect(vi.mocked(listTenders).mock.calls.every(([, state]) => state === "open")).toBe(true);
  });
});

describe("useBidList: the poll", () => {
  it("reads again while a bid is unfinished", async () => {
    served.open = [bid({ run: run() })];
    renderHook(() => useBidList("org-1", "open"));
    await settle();
    expect(reads()).toBe(1);
    await wait(POLL_FIRST_DELAY_MS);
    expect(reads()).toBe(2);
  });

  it("does not read again while nothing is unfinished", async () => {
    served.open = [bid({ documents: { total: 2, parsed: 2, failed: 0 } })];
    renderHook(() => useBidList("org-1", "open"));
    await settle();
    await wait(60_000);
    expect(reads()).toBe(1);
  });
});

describe("useBidList: the quiet read", () => {
  it("reads when the window comes back into focus, at most once in the floor", async () => {
    renderHook(() => useBidList("org-1", "open"));
    await settle();
    focusWindow();
    await settle();
    expect(reads()).toBe(2);
    await wait(QUIET_READ_FLOOR_MS - 1_000);
    focusWindow();
    await settle();
    expect(reads()).toBe(2);
    await wait(1_000);
    focusWindow();
    await settle();
    expect(reads()).toBe(3);
  });

  it("does not read while the tab is hidden", async () => {
    renderHook(() => useBidList("org-1", "open"));
    await settle();
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settle();
    expect(reads()).toBe(1);
    hidden.mockRestore();
  });
});

describe("useBidList: what the page is told", () => {
  it("reports a first read that failed, with its status", async () => {
    vi.mocked(listTenders).mockRejectedValueOnce(new ApiError(500, null));
    const { result } = renderHook(() => useBidList("org-1", "open"));
    await settle();
    expect(result.current.bids).toBeNull();
    expect(result.current.failed).toEqual({ status: 500 });
  });

  it("keeps the last list when a later read fails, and says since when", async () => {
    const { result } = renderHook(() => useBidList("org-1", "open"));
    await settle();
    vi.mocked(listTenders).mockRejectedValueOnce(new ApiError(503, null));
    focusWindow();
    await settle();
    expect(result.current.bids).toHaveLength(1);
    expect(result.current.failed).toBeNull();
    expect(result.current.staleSince).toEqual(new Date("2026-12-18T06:30:00Z"));
    // The next good read clears it.
    await wait(QUIET_READ_FLOOR_MS);
    focusWindow();
    await settle();
    expect(result.current.staleSince).toBeNull();
  });

  it("drops a slow answer for the organisation the page has left", async () => {
    let answerFirst: (bids: BidListItemResponse[]) => void = () => {};
    vi.mocked(listTenders).mockImplementationOnce(
      () => new Promise((resolve) => (answerFirst = resolve)),
    );
    const second = bid({ name: "Second org's bid" });
    vi.mocked(listTenders).mockImplementationOnce(async () => [second]);
    const { result, rerender } = renderHook(({ org }) => useBidList(org, "open"), {
      initialProps: { org: "org-1" },
    });
    rerender({ org: "org-2" });
    await settle();
    expect(result.current.bids).toEqual([second]);
    await act(async () => answerFirst([bid({ name: "First org's bid" })]));
    expect(result.current.bids).toEqual([second]);
  });

  it("drops a slow answer when a newer read of the same list has been shown", async () => {
    const { result } = renderHook(() => useBidList("org-1", "open"));
    await settle();
    let answerSlow: (bids: BidListItemResponse[]) => void = () => {};
    vi.mocked(listTenders).mockImplementationOnce(
      () => new Promise((resolve) => (answerSlow = resolve)),
    );
    const newest = bid({ name: "Newest" });
    vi.mocked(listTenders).mockImplementationOnce(async () => [newest]);
    focusWindow();
    act(() => result.current.checkAgain());
    await settle();
    expect(result.current.bids).toEqual([newest]);
    await act(async () => answerSlow([bid({ name: "Older" })]));
    expect(result.current.bids).toEqual([newest]);
  });

  it("does not call the list stale for a failure older than the list shown", async () => {
    const { result } = renderHook(() => useBidList("org-1", "open"));
    await settle();
    let failSlow: (err: Error) => void = () => {};
    vi.mocked(listTenders).mockImplementationOnce(
      () => new Promise((_, reject) => (failSlow = reject)),
    );
    const newest = bid({ name: "Newest" });
    vi.mocked(listTenders).mockImplementationOnce(async () => [newest]);
    focusWindow();
    act(() => result.current.checkAgain());
    await settle();
    expect(result.current.bids).toEqual([newest]);
    await act(async () => failSlow(new ApiError(503, null)));
    expect(result.current.staleSince).toBeNull();
    expect(result.current.bids).toEqual([newest]);
  });

  it("shows nothing of the old chip while the new one is read", async () => {
    const { result, rerender } = renderHook(({ state }) => useBidList("org-1", state), {
      initialProps: { state: "open" as BidListState },
    });
    await settle();
    expect(result.current.bids).toHaveLength(1);
    vi.mocked(listTenders).mockImplementationOnce(() => new Promise(() => {}));
    rerender({ state: "closed" });
    expect(result.current.bids).toBeNull();
  });
});
