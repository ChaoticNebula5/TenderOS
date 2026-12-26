import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, getReadiness } from "../api/client";
import type { ReadinessReportResponse } from "../api/client";
import { report } from "./testSignOff";
import { useSignOffReport } from "./useSignOffReport";

// When the Bid page asks what blocks the sign-off, and what stays while it
// does. What the page then says is signOffNow.test.ts's.

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  getReadiness: vi.fn(),
}));

const get = vi.mocked(getReadiness);

// Answers held until the test gives them.
let answers: { give: (one: ReadinessReportResponse) => void; fail: (why: unknown) => void }[];

const hook = (shows: string | null) =>
  renderHook(({ shows }: { shows: string | null }) => useSignOffReport("b1", shows), {
    initialProps: { shows },
  });
const answer = (which: number, one: ReadinessReportResponse) =>
  act(async () => answers[which].give(one));
const fail = (which: number, why: unknown) => act(async () => answers[which].fail(why));
const comeBack = () => act(async () => void window.dispatchEvent(new Event("focus")));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-18T06:30:00Z") });
  answers = [];
  get.mockImplementation(
    () => new Promise((give, reject) => void answers.push({ give, fail: reject })),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("useSignOffReport", () => {
  it("reads nothing without an open sign-off, whatever is asked", async () => {
    const { result } = hook(null);
    await act(() => result.current.readAgain());
    await comeBack();
    expect(get).not.toHaveBeenCalled();
  });

  it("reads once on opening, and not again in a round that changes nothing", async () => {
    const { result, rerender } = hook("g1 4");
    expect(result.current.read).toEqual({ report: null, failed: false, endedFor: null });
    const first = report();
    await answer(0, first);
    expect(result.current.read).toEqual({ report: first, failed: false, endedFor: "g1 4" });
    rerender({ shows: "g1 4" });
    rerender({ shows: "g1 4" });
    expect(get).toHaveBeenCalledExactlyOnceWith("b1");
  });

  it("reads again when the bid changes and when a sign-off opens, keeping the last report", async () => {
    const { result, rerender } = hook(null);
    rerender({ shows: "g1 4" });
    expect(get).toHaveBeenCalledTimes(1);
    const first = report();
    await answer(0, first);
    rerender({ shows: "g1 5" });
    expect(get).toHaveBeenCalledTimes(2);
    expect(result.current.read).toEqual({ report: first, failed: false, endedFor: "g1 4" });
    const second = report(1);
    await answer(1, second);
    expect(result.current.read).toEqual({ report: second, failed: false, endedFor: "g1 5" });
  });

  it("reads again on asking, and once for one return to the window", async () => {
    const { result } = hook("g1 4");
    await answer(0, report());
    act(() => void result.current.readAgain());
    expect(get).toHaveBeenCalledTimes(2);

    await comeBack();
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(get).toHaveBeenCalledTimes(3);
    vi.setSystemTime(new Date("2026-12-18T06:30:05Z"));
    await comeBack();
    expect(get).toHaveBeenCalledTimes(4);
  });

  it("takes a 404 as an answer: there is no report", async () => {
    const { result } = hook("g1 4");
    await fail(0, new ApiError(404, null));
    expect(result.current.read).toEqual({ report: null, failed: false, endedFor: "g1 4" });
  });

  it("keeps the last report when a later read fails, and says that it did", async () => {
    const { result } = hook("g1 4");
    const first = report();
    await answer(0, first);
    act(() => void result.current.readAgain());
    await fail(1, new ApiError(500, null));
    expect(result.current.read).toEqual({ report: first, failed: true, endedFor: "g1 4" });
    act(() => void result.current.readAgain());
    await answer(2, first);
    expect(result.current.read.failed).toBe(false);
  });

  it("drops an older answer that comes after a newer one", async () => {
    const { result } = hook("g1 4");
    act(() => void result.current.readAgain());
    const newer = report(1);
    await answer(1, newer);
    await answer(0, report());
    expect(result.current.read.report).toBe(newer);
    act(() => void result.current.readAgain());
    act(() => void result.current.readAgain());
    await answer(3, newer);
    await fail(2, new ApiError(500, null));
    expect(result.current.read.failed).toBe(false);
  });

  // The page shows the bid once `endedFor` is the bid as it is: an older
  // answer that set it back would hold the page until the next read.
  it.each([
    [500, true],
    [404, false],
  ])("drops an older answer that comes after a newer read's %i", async (status, failed) => {
    const { result, rerender } = hook("g1 4");
    rerender({ shows: "g1 5" });
    await fail(1, new ApiError(status, null));
    const after = { report: null, failed, endedFor: "g1 5" };
    expect(result.current.read).toEqual(after);
    await answer(0, report());
    expect(result.current.read).toEqual(after);
  });

  it("drops it also when a still newer read is out, whose answer then counts", async () => {
    const { result, rerender } = hook("g1 4");
    rerender({ shows: "g1 5" });
    rerender({ shows: "g1 6" });
    await fail(1, new ApiError(500, null));
    await answer(0, report());
    expect(result.current.read).toEqual({ report: null, failed: false, endedFor: null });
    const newest = report(1);
    await answer(2, newest);
    expect(result.current.read).toEqual({ report: newest, failed: false, endedFor: "g1 6" });
  });
});
