import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import type { BidListItemResponse } from "../api/client";
import { bid, complianceGate, outcome, run } from "../home/testBids";
import { POLL_FIRST_DELAY_MS } from "../hooks/useBoundedPoll";
import { ROUND_GAP_MS } from "./bidReader";
import { useBidReads } from "./useBidReads";

// The hook's wiring: what asks the reader for a round, and when. The rounds
// themselves (what each reads, the gap) are bidReader.test.ts's. Every case
// counts the requests, because the request budget is the page's hardest rule.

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
  };
});

const getTender = vi.mocked(apiClient.getTender);
const listDocuments = vi.mocked(apiClient.listDocuments);
const listGates = vi.mocked(apiClient.listGates);
const listWorkflowTasks = vi.mocked(apiClient.listWorkflowTasks);
const mintTicket = vi.mocked(apiClient.mintWorkflowEventsTicket);

let served: BidListItemResponse;

const files = { total: 3, parsed: 3, failed: 0 };
const atReview = () =>
  bid({
    id: "b1",
    documents: files,
    run: run({ status: "waiting_for_human", step: "awaiting_compliance_review" }),
    open_gate: complianceGate(),
  });
const working = (done = 12) =>
  bid({ id: "b1", documents: files, run: run({ extraction: { done, total: 30 } }) });

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const settle = () => wait(0);
const stream = () => FakeEventSource.instances.at(-1)!;

// The page, opened, with its stream connected and open.
async function opened() {
  const view = renderHook(() => useBidReads("b1"));
  await settle();
  await settle();
  await act(async () => stream().onopen?.());
  await settle();
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-18T06:30:00Z"));
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  served = atReview();
  getTender.mockImplementation(async () => served);
  listDocuments.mockResolvedValue([]);
  listGates.mockResolvedValue([]);
  listWorkflowTasks.mockResolvedValue([]);
  mintTicket.mockResolvedValue({ ticket: "t", expires_in_seconds: 30 });
});

afterEach(() => {
  // The setup file unmounts nothing by itself. A page left mounted would
  // still hear the window's focus in the next test, and read.
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("useBidReads: opening the page", () => {
  it("makes no read before the stream connects, and one at once when it opens", async () => {
    renderHook(() => useBidReads("b1"));
    await settle();
    await settle();
    // The page's own first reads, a ticket and a stream. The stream hook asked
    // for a read before connecting; the page had just read the bid.
    expect(getTender).toHaveBeenCalledTimes(1);
    expect(listDocuments).toHaveBeenCalledTimes(1);
    expect(listGates).toHaveBeenCalledTimes(1);
    expect(mintTicket).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.instances).toHaveLength(1);

    await act(async () => stream().onopen?.());
    await settle();
    // At once: no 5 seconds have passed since the first read.
    expect(getTender).toHaveBeenCalledTimes(2);
    expect(listWorkflowTasks).not.toHaveBeenCalled();

    // At a review nothing else asks: no poll, no message.
    await wait(60_000);
    expect(getTender).toHaveBeenCalledTimes(2);
    expect(listGates).toHaveBeenCalledTimes(1);
  });

  it("makes no read while the stream is still connecting, however long that takes", async () => {
    renderHook(() => useBidReads("b1"));
    await settle();
    await settle();
    expect(getTender).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.instances).toHaveLength(1);

    // The stream has not opened. Well past the 5 second gap, the read the
    // stream hook asks for before it connects has still not been made.
    await wait(8_000);
    expect(getTender).toHaveBeenCalledTimes(1);
  });

  it("opens no stream for a bid with no run, or whose run has ended", async () => {
    served = bid({ id: "b1", documents: files });
    const first = renderHook(() => useBidReads("b1"));
    await settle();
    await settle();
    expect(mintTicket).not.toHaveBeenCalled();
    first.unmount();

    served = bid({
      id: "b1",
      documents: files,
      run: run({ status: "failed", completed_at: "2026-12-18T06:00:00Z" }),
      outcome: outcome("failed"),
    });
    renderHook(() => useBidReads("b1"));
    await settle();
    await settle();
    expect(mintTicket).not.toHaveBeenCalled();
    expect(FakeEventSource.instances).toHaveLength(0);
  });
});

describe("useBidReads: the run's stream", () => {
  it("reads the bid and the tasks for a message, at a review too", async () => {
    await opened();
    getTender.mockClear();
    await act(async () => stream().onmessage?.(new MessageEvent("message")));
    await wait(ROUND_GAP_MS);
    expect(getTender).toHaveBeenCalledTimes(1);
    expect(listWorkflowTasks).toHaveBeenCalledTimes(1);
    expect(listWorkflowTasks).toHaveBeenCalledWith("run-1");
  });

  it("holds a reconnect's read to the gap", async () => {
    await opened();
    getTender.mockClear();
    // The stream drops; the hook connects again after its own wait.
    await act(async () => stream().onerror?.());
    await wait(1_000);
    expect(FakeEventSource.instances).toHaveLength(2);
    await act(async () => stream().onopen?.());
    await settle();
    expect(getTender).not.toHaveBeenCalled();
    await wait(ROUND_GAP_MS);
    expect(getTender).toHaveBeenCalledTimes(1);
  });
});

describe("useBidReads: the working poll", () => {
  it("brings progress to the page with no message at all", async () => {
    served = working(12);
    const { result } = await opened();
    expect(result.current.bid?.run?.extraction?.done).toBe(12);
    const tasksSoFar = listWorkflowTasks.mock.calls.length;

    served = working(13);
    await wait(POLL_FIRST_DELAY_MS + ROUND_GAP_MS);
    expect(result.current.bid?.run?.extraction?.done).toBe(13);
    // A poll's round reads the bid only.
    expect(listWorkflowTasks).toHaveBeenCalledTimes(tasksSoFar);
  });

  it("makes at most twelve bid reads in a minute, with messages and the poll together", async () => {
    served = working(12);
    await opened();
    getTender.mockClear();
    for (let ms = 0; ms < 60_000; ms += 500) {
      await act(async () => stream().onmessage?.(new MessageEvent("message")));
      await wait(500);
    }
    expect(getTender.mock.calls.length).toBeLessThanOrEqual(12);
    expect(getTender.mock.calls.length).toBeGreaterThanOrEqual(11);
  });

  it("polls after a run that was cancelled while a file is still being read, until it is", async () => {
    const cancelled = (parsed: number) =>
      bid({
        id: "b1",
        documents: { total: 3, parsed, failed: 0 },
        run: run({ status: "cancelled", completed_at: "2026-12-18T06:00:00Z" }),
        outcome: outcome("cancelled"),
      });
    served = cancelled(2);
    const { result } = renderHook(() => useBidReads("b1"));
    await settle();
    expect(getTender).toHaveBeenCalledTimes(1);

    // No stream and no press: the file is read, and the page finds out.
    served = cancelled(3);
    await wait(POLL_FIRST_DELAY_MS + ROUND_GAP_MS);
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(result.current.bid?.documents.parsed).toBe(3);

    // Every file is read: nothing more to wait for.
    getTender.mockClear();
    await wait(120_000);
    expect(getTender).not.toHaveBeenCalled();
  });

  it("does not poll at a review", async () => {
    await opened();
    getTender.mockClear();
    await wait(120_000);
    expect(getTender).not.toHaveBeenCalled();
  });

  it("does not poll at a review for a file added since: that run is still going", async () => {
    served = { ...atReview(), documents: { total: 4, parsed: 3, failed: 0 } };
    await opened();
    getTender.mockClear();
    await wait(120_000);
    expect(getTender).not.toHaveBeenCalled();
  });
});

describe("useBidReads: the window coming back", () => {
  it("reads once, and not again inside 10 seconds", async () => {
    await opened();
    await wait(ROUND_GAP_MS);
    getTender.mockClear();
    listGates.mockClear();

    await act(async () => void window.dispatchEvent(new Event("focus")));
    await wait(ROUND_GAP_MS);
    expect(getTender).toHaveBeenCalledTimes(1);
    // An open review's live counts move with no message.
    expect(listGates).toHaveBeenCalledTimes(1);

    await act(async () => void window.dispatchEvent(new Event("focus")));
    await wait(ROUND_GAP_MS - 1_000);
    expect(getTender).toHaveBeenCalledTimes(1);
  });
});

describe("useBidReads: a person's press", () => {
  it("reads everything at once", async () => {
    const { result } = await opened();
    getTender.mockClear();
    listDocuments.mockClear();
    listGates.mockClear();
    await act(async () => void result.current.readNow());
    await settle();
    expect(getTender).toHaveBeenCalledTimes(1);
    expect(listDocuments).toHaveBeenCalledTimes(1);
    expect(listGates).toHaveBeenCalledTimes(1);
  });
});
