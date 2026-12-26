import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getBidHistory } from "../api/client";
import type { BidHistoryPage, BidListItemResponse, TenderStatus } from "../api/client";
import { bid, complianceGate, outcome, run } from "../home/testBids";
import { entry } from "./testHistory";
import { historyShows, useBidHistory } from "./useBidHistory";

// When the Bid page reads the history: once as it opens, again when something
// it shows has moved, never in a round that moved nothing; and what stays on
// the page while it does.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, getBidHistory: vi.fn() };
});

const read = vi.mocked(getBidHistory);

const page = (...entries: BidHistoryPage["entries"]): BidHistoryPage => ({
  entries,
  next_cursor: null,
});

// Answers held until the test gives them.
function held() {
  const answers: { give: (page: BidHistoryPage) => void; fail: () => void }[] = [];
  read.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        answers.push({ give: resolve, fail: () => reject(new Error("no answer")) });
      }),
  );
  return answers;
}

const settle = () => act(async () => {});

interface Props {
  shows: string;
  held: boolean;
  status?: TenderStatus;
}

const hook = (first: Partial<Props> = {}) =>
  renderHook(
    ({ shows, held, status = "created" }: Props) => useBidHistory("b1", shows, held, status),
    { initialProps: { shows: "a", held: false, ...first } },
  );

beforeEach(() => {
  read.mockResolvedValue(page());
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("useBidHistory", () => {
  it("reads once as the page opens, the api's own 20", async () => {
    const one = entry({ bid_created: 1 });
    read.mockResolvedValue(page(one));
    const { result } = hook();
    expect(result.current).toMatchObject({ entries: null, failed: false });
    await settle();
    expect(result.current).toMatchObject({ entries: [one], failed: false });
    expect(read.mock.calls).toEqual([["b1"]]);
  });

  it("does not read again until something it shows has moved", async () => {
    const { rerender } = hook();
    await settle();
    rerender({ shows: "a", held: false });
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    rerender({ shows: "b", held: false });
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("waits while files are going in, and then reads once for all of them", async () => {
    const { rerender } = hook({ held: true });
    await settle();
    // Opening is not held.
    expect(read).toHaveBeenCalledTimes(1);
    for (const shows of ["b", "c", "d"]) rerender({ shows, held: true });
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    rerender({ shows: "d", held: false });
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps what it shows while it reads again, and when that read fails", async () => {
    const answers = held();
    const { result, rerender } = hook();
    const old = entry({ bid_created: 1 });
    await act(async () => answers[0].give(page(old)));
    rerender({ shows: "b", held: false });
    await settle();
    expect(result.current).toMatchObject({ entries: [old], failed: false });
    await act(async () => answers[1].fail());
    expect(result.current).toMatchObject({ entries: [old], failed: true });

    const newer = entry({ bid_marked_submitted: 1 });
    act(() => void result.current.readAgain());
    // Pressed again: still shown, and still said to be out of date.
    expect(result.current).toMatchObject({ entries: [old], failed: true });
    await act(async () => answers[2].give(page(newer, old)));
    expect(result.current).toMatchObject({ entries: [newer, old], failed: false });
  });

  it("says so when the first read fails", async () => {
    read.mockRejectedValue(new Error("no answer"));
    const { result } = hook();
    await settle();
    expect(result.current).toMatchObject({ entries: null, failed: true });
  });

  it("says which status its entries were read for, and which its last read ended for", async () => {
    const answers = held();
    const { result, rerender } = hook({ status: "submitted" });
    expect(result.current).toMatchObject({ entriesOf: null, endedOf: null });
    await act(async () => answers[0].give(page()));
    expect(result.current).toMatchObject({ entriesOf: "submitted", endedOf: "submitted" });

    // Won: until the next answer these entries are from before it was.
    rerender({ shows: "b", held: false, status: "won" });
    await settle();
    expect(result.current).toMatchObject({ entriesOf: "submitted", endedOf: "submitted" });
    await act(async () => answers[1].fail());
    expect(result.current).toMatchObject({ entriesOf: "submitted", endedOf: "won" });

    act(() => void result.current.readAgain());
    await act(async () => answers[2].give(page()));
    expect(result.current).toMatchObject({ entriesOf: "won", endedOf: "won" });
  });

  it("never puts an older answer over a newer one", async () => {
    const answers = held();
    const { result, rerender } = hook();
    rerender({ shows: "b", held: false });
    const newer = entry({ bid_marked_submitted: 1 });
    await act(async () => answers[1].give(page(newer)));
    await act(async () => answers[0].give(page()));
    expect(result.current.entries).toEqual([newer]);

    rerender({ shows: "c", held: false });
    rerender({ shows: "d", held: false });
    await act(async () => answers[3].give(page(newer)));
    // The older of the two fails late: nothing is out of date.
    await act(async () => answers[2].fail());
    expect(result.current.failed).toBe(false);
  });
});

describe("what makes it read again", () => {
  const before = bid({
    id: "b1",
    documents: { total: 3, parsed: 1, failed: 0 },
    run: run({ extraction: { done: 3, total: 30 } }),
  });
  const moved = (change: Partial<BidListItemResponse>) =>
    historyShows({ ...before, ...change }) !== historyShows(before);

  it.each<[string, Partial<BidListItemResponse>]>([
    ["the status", { status: "submitted" }],
    ["another run", { run: run({ id: "run-2" }) }],
    ["how the run stands", { run: run({ status: "waiting_for_human" }) }],
    ["the open review", { open_gate: complianceGate() }],
    ["the ending", { outcome: outcome("signed_off") }],
    ["the name", { name: "Another name" }],
    ["the client", { client_name: "Central Railway" }],
    ["the number", { tender_number: "CR/1" }],
    ["the value", { estimated_value: "100.00" }],
    ["the deadline", { submission_due_at: "2027-01-08T15:00:00+05:30" }],
    ["a document added or removed", { documents: { total: 4, parsed: 1, failed: 0 } }],
  ])("%s", (_what, change) => {
    expect(moved(change)).toBe(true);
  });

  it.each<[string, Partial<BidListItemResponse>]>([
    ["a part read", { run: run({ extraction: { done: 4, total: 30 } }) }],
    ["the run's next step", { run: run({ step: "drafting" }) }],
    ["a document read", { documents: { total: 3, parsed: 2, failed: 0 } }],
    ["the bid's version", { state_version: 9, updated_at: "2026-12-18T00:00:00Z" }],
  ])("not %s", (_what, change) => {
    expect(moved(change)).toBe(false);
  });
});
