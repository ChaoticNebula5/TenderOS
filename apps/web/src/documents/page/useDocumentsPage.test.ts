import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../../api/client";
import { ApiError } from "../../api/client";
import type {
  BidListItemResponse,
  DocumentResponse,
  SubmissionItemResponse,
  WorkflowRunResponse,
} from "../../api/client";
import { bid, requirementGate, run } from "../../home/testBids";
import { QUIET_READ_FLOOR_MS } from "../../home/useBidList";
import { POLL_IDLE_LIMIT_MS } from "../../hooks/useBoundedPoll";
import { NOW, doc, inHand, item, requirement } from "./testDocs";
import { useDocumentsPage, useRequirementsOnce } from "./useDocumentsPage";

// Which reads the Documents page makes and when, and what an answer may
// change. The clock is faked: every wait here is moved by hand.

vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof apiClient>()),
  getTender: vi.fn(),
  listDocuments: vi.fn(),
  listSubmissionItems: vi.fn(),
  listWorkflowRuns: vi.fn(),
  listRequirements: vi.fn(),
}));
const api = vi.mocked(apiClient);

const DONE = run({ status: "completed", step: "awaiting_final_approval" });
let theBid: BidListItemResponse;
let docs: DocumentResponse[];
let items: SubmissionItemResponse[];

const parsing = (name: string) => doc(name, { parse_status: "parsing" });
const counts = () => ({
  bid: api.getTender.mock.calls.length,
  docs: api.listDocuments.mock.calls.length,
  items: api.listSubmissionItems.mock.calls.length,
});

// In steps of a second, each in its own act(): React starts the next timer
// only once act() ends.
async function wait(ms: number) {
  for (let left = ms; left > 0; left -= 1_000) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(Math.min(left, 1_000))));
  }
}
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
// What was read during a time.
async function readsIn(ms: number) {
  const before = counts();
  await wait(ms);
  const now = counts();
  return {
    bid: now.bid - before.bid,
    docs: now.docs - before.docs,
    items: now.items - before.items,
  };
}
async function open() {
  const hook = renderHook(() => useDocumentsPage("b1"));
  await settle();
  await settle();
  return hook;
}
// An answer given by hand.
function byHand<T>() {
  let answer!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  theBid = bid({ id: "b1", run: DONE });
  docs = [doc("rfp.pdf")];
  items = [item("Form A")];
  api.getTender.mockImplementation(async () => theBid);
  api.listDocuments.mockImplementation(async () => docs);
  api.listSubmissionItems.mockImplementation(async () => items);
  api.listWorkflowRuns.mockResolvedValue([]);
  api.listRequirements.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("the reads as the page opens and rests", () => {
  it("are three, with every version of the files, and none after", async () => {
    const { result } = await open();
    expect(counts()).toEqual({ bid: 1, docs: 1, items: 1 });
    expect(api.listDocuments).toHaveBeenCalledWith("b1", true);
    expect(result.current).toMatchObject({ ready: true, read: true, failed: false, stale: false });
    expect(await readsIn(10 * 60_000)).toEqual({ bid: 0, docs: 0, items: 0 });
    expect(api.listWorkflowRuns).not.toHaveBeenCalled();
    expect(api.listRequirements).not.toHaveBeenCalled();
  });

  it("are made again when the person comes back, ten seconds apart at least", async () => {
    await open();
    await wait(1_000);
    const before = counts();
    act(() => void window.dispatchEvent(new Event("focus")));
    await settle();
    act(() => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(counts()).toEqual({
      bid: before.bid + 1,
      docs: before.docs + 1,
      items: before.items + 1,
    });
    await wait(QUIET_READ_FLOOR_MS);
    act(() => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(counts().docs).toBe(before.docs + 2);
  });
});

describe("the poll", () => {
  it("reads the files alone while one is being parsed: at 5, 15 and 35 seconds", async () => {
    docs = [parsing("rfp.pdf")];
    await open();
    expect(await readsIn(4_000)).toEqual({ bid: 0, docs: 0, items: 0 });
    expect(await readsIn(1_000)).toEqual({ bid: 0, docs: 1, items: 0 });
    expect(await readsIn(10_000)).toEqual({ bid: 0, docs: 1, items: 0 });
    expect(await readsIn(20_000)).toEqual({ bid: 0, docs: 1, items: 0 });
    docs = [doc("rfp.pdf")];
    await wait(30_000);
    expect(await readsIn(5 * 60_000)).toEqual({ bid: 0, docs: 0, items: 0 });
  });

  it("reads the bid alone while a run works, and the rest once when its step moves", async () => {
    theBid = bid({ id: "b1", run: run() });
    await open();
    expect(await readsIn(5_000)).toEqual({ bid: 1, docs: 0, items: 0 });
    theBid = bid({ id: "b1", run: run({ step: "running_specialists" }) });
    expect(await readsIn(11_000)).toEqual({ bid: 1, docs: 1, items: 1 });
    // Another round with no step between: the bid alone.
    expect(await readsIn(5_000)).toEqual({ bid: 1, docs: 0, items: 0 });
  });

  it("reads nothing while a run waits at a review", async () => {
    theBid = bid({
      id: "b1",
      run: run({ status: "waiting_for_human", step: "awaiting_requirement_review" }),
      open_gate: requirementGate(),
    });
    await open();
    expect(await readsIn(5 * 60_000)).toEqual({ bid: 0, docs: 0, items: 0 });
  });

  it("stops after 15 minutes with no change, says so, and starts again when asked", async () => {
    docs = [parsing("rfp.pdf")];
    const { result } = await open();
    await wait(POLL_IDLE_LIMIT_MS + 30_000);
    expect(result.current.stopped).toBe(true);
    expect((await readsIn(5 * 60_000)).docs).toBe(0);
    await act(async () => result.current.checkAgain());
    expect(result.current.stopped).toBe(false);
    expect((await readsIn(5_000)).docs).toBe(1);
  });

  it("learns of a run a colleague started from a file that is being read", async () => {
    const { result } = await open();
    docs = [doc("rfp.pdf", { being_read: true })];
    await wait(6_000);
    await act(async () => result.current.now(["docs"]));
    theBid = bid({ id: "b1", run: run() });
    expect((await readsIn(5_000)).bid).toBe(1);
    expect(result.current.bid?.run?.status).toBe("running");
  });
});

describe("a read asked for soon", () => {
  it("is made once for all that ask within five seconds", async () => {
    const { result } = await open();
    act(() => {
      result.current.soon(["docs"]);
      result.current.soon(["docs", "items"]);
      result.current.soon(["docs"]);
    });
    expect(await readsIn(4_000)).toEqual({ bid: 0, docs: 0, items: 0 });
    expect(await readsIn(1_000)).toEqual({ bid: 0, docs: 1, items: 1 });
    // Nothing read lately: at once.
    await wait(10_000);
    act(() => result.current.soon(["docs"]));
    await settle();
    expect(counts().docs).toBe(3);
  });
});

describe("an answer that is older than what is shown", () => {
  it("takes no new file off the page", async () => {
    const { result } = await open();
    const slow = byHand<DocumentResponse[]>();
    api.listDocuments.mockReturnValueOnce(slow.promise);
    act(() => void result.current.now(["docs"]));
    docs = [doc("rfp.pdf"), doc("new.pdf")];
    await act(async () => result.current.now(["docs"]));
    expect(result.current.docs).toHaveLength(2);
    await act(async () => slow.answer([doc("rfp.pdf")]));
    expect(result.current.docs?.map(({ filename }) => filename)).toEqual(["rfp.pdf", "new.pdf"]);
  });

  it("puts no older bid over a newer one", async () => {
    const { result } = await open();
    const slow = byHand<BidListItemResponse>();
    api.getTender.mockReturnValueOnce(slow.promise);
    act(() => void result.current.now(["bid"]));
    theBid = bid({ id: "b1", name: "Newer", run: DONE });
    await act(async () => result.current.now(["bid"]));
    await act(async () => slow.answer(bid({ id: "b1", name: "Older", run: DONE })));
    expect(result.current.bid?.name).toBe("Newer");
  });

  it("undoes nothing this page changed meanwhile", async () => {
    const { result } = await open();
    const slowDocs = byHand<DocumentResponse[]>();
    const slowItems = byHand<SubmissionItemResponse[]>();
    api.listDocuments.mockReturnValueOnce(slowDocs.promise);
    api.listSubmissionItems.mockReturnValueOnce(slowItems.promise);
    act(() => void result.current.now(["docs", "items"]));
    act(() => {
      result.current.putDoc(doc("rfp.pdf", { doc_type: "annexure" }));
      result.current.putItem(inHand("Form A", null));
    });
    await act(async () => {
      slowDocs.answer([doc("rfp.pdf")]);
      slowItems.answer([item("Form A")]);
    });
    expect(result.current.docs?.[0].doc_type).toBe("annexure");
    expect(result.current.items?.[0].status).toBe("present");
  });

  it("brings no removed file back", async () => {
    docs = [doc("rfp.pdf"), doc("a.pdf")];
    const { result } = await open();
    act(() => result.current.removeDoc("id-a.pdf"));
    await act(async () => result.current.now(["docs"]));
    expect(result.current.docs?.map(({ filename }) => filename)).toEqual(["rfp.pdf"]);
  });
});

describe("a read that fails", () => {
  it("as the page opens: the bid or its files leave nothing to show", async () => {
    api.listDocuments.mockRejectedValueOnce(new ApiError(503, {}));
    const { result } = await open();
    expect(result.current).toMatchObject({ failed: true, ready: false, docs: null });
    await act(async () => result.current.checkAgain());
    await settle();
    expect(result.current).toMatchObject({ failed: false, ready: true });
  });

  it("as the page opens: the list alone leaves the files", async () => {
    api.listSubmissionItems.mockRejectedValue(new TypeError("Failed to fetch"));
    const { result } = await open();
    expect(result.current).toMatchObject({ failed: false, ready: true, stale: false, items: null });
  });

  it("later: what is shown stays, and is said to be old", async () => {
    const { result } = await open();
    api.listDocuments.mockRejectedValueOnce(new ApiError(503, {}));
    await act(async () => result.current.now(["docs"]));
    expect(result.current).toMatchObject({ failed: false, stale: true });
    expect(result.current.docs).toHaveLength(1);
    await act(async () => result.current.now(["docs"]));
    expect(result.current.stale).toBe(false);
  });

  it("with a 404 means that the bid is gone", async () => {
    api.getTender.mockRejectedValue(new ApiError(404, {}));
    expect((await open()).result.current.gone).toBe(true);
  });

  it("with a 429 is waited out, with nothing said and nothing asked meanwhile", async () => {
    const { result } = await open();
    api.listDocuments.mockRejectedValueOnce(new ApiError(429, {}, 20));
    await act(async () => result.current.now(["docs"]));
    expect(result.current.stale).toBe(false);
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(await readsIn(19_000)).toEqual({ bid: 0, docs: 0, items: 0 });
    expect((await readsIn(2_000)).docs).toBe(1);
  });

  it("says how the bid stands after a lost answer, or null when that read fails too", async () => {
    const { result } = await open();
    await act(async () => {
      expect(await result.current.docsNow()).toHaveLength(1);
      expect(await result.current.itemsNow()).toHaveLength(1);
      api.listDocuments.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      expect(await result.current.docsNow()).toBeNull();
    });
  });
});

describe("whether a run has read the tender", () => {
  const unsure = () => {
    theBid = bid({ id: "b1", run: run({ status: "failed", step: "planning" }) });
    docs = [doc("rfp.pdf", { extraction_state: "not_read" })];
    items = [];
  };
  const past = (step: string) => ({ step, send_back_count: 0 }) as WorkflowRunResponse;

  it.each([
    [[past("planning")], false],
    [[past("planning"), past("drafting")], true],
  ])("is asked of the bid's runs once, when nothing else says", async (runs, read) => {
    unsure();
    api.listWorkflowRuns.mockResolvedValue(runs);
    const { result } = await open();
    expect(result.current).toMatchObject({ ready: true, read });
    await act(async () => result.current.now());
    expect(api.listWorkflowRuns).toHaveBeenCalledTimes(1);
  });

  it("is not guessed when they cannot be read, and asked again by Check again", async () => {
    unsure();
    api.listWorkflowRuns.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result } = await open();
    expect(result.current).toMatchObject({ ready: true, read: null });
    api.listWorkflowRuns.mockResolvedValue([past("drafting")]);
    await act(async () => result.current.checkAgain());
    await settle();
    expect(result.current.read).toBe(true);
  });
});

describe("the requirements, for a question", () => {
  const once = (wanted: boolean, runKey = "k1") =>
    renderHook(
      (props: { wanted: boolean; runKey: string }) =>
        useRequirementsOnce("b1", props.wanted, props.runKey),
      {
        initialProps: { wanted, runKey },
      },
    );

  it("are read when the first one that needs them opens, and kept until the run moves", async () => {
    api.listRequirements.mockResolvedValue([requirement("1", ["id-rfp.pdf"])]);
    const { result, rerender } = once(false);
    await settle();
    expect(api.listRequirements).not.toHaveBeenCalled();
    rerender({ wanted: true, runKey: "k1" });
    expect(result.current).toBeNull();
    await settle();
    expect(result.current).toHaveLength(1);
    rerender({ wanted: false, runKey: "k1" });
    rerender({ wanted: true, runKey: "k1" });
    await settle();
    expect(api.listRequirements).toHaveBeenCalledTimes(1);
    rerender({ wanted: true, runKey: "k2" });
    expect(result.current).toBeNull();
    await settle();
    expect(api.listRequirements).toHaveBeenCalledTimes(2);
  });

  it("are asked for again by the next question when they could not be read", async () => {
    api.listRequirements.mockRejectedValueOnce(new ApiError(503, {}));
    const { result, rerender } = once(true);
    await settle();
    await settle();
    expect(result.current).toBeNull();
    expect(api.listRequirements).toHaveBeenCalledTimes(1);
    rerender({ wanted: false, runKey: "k1" });
    rerender({ wanted: true, runKey: "k1" });
    await settle();
    expect(result.current).toEqual([]);
  });
});
