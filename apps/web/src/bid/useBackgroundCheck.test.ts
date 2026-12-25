import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import type { ReanalysisClaim, ReanalysisClaimPage } from "../api/client";
import { POLL_FIRST_DELAY_MS, POLL_IDLE_LIMIT_MS } from "../hooks/useBoundedPoll";
import { checkOf, useBackgroundCheck } from "./useBackgroundCheck";

// The background check after a change to the bid's knowledge: what the claims
// come to (checkOf), and when the hook reads them: not at all until wanted,
// once then, and again on a bounded poll only while a check is running.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return { ...actual, listReanalysisClaims: vi.fn() };
});

const listReanalysisClaims = vi.mocked(apiClient.listReanalysisClaims);

const WHEN = "2026-12-01T06:00:00Z";

function claim(over: Partial<ReanalysisClaim> = {}): ReanalysisClaim {
  return {
    id: "claim-1",
    knowledge_item_id: "item-1",
    item_title: "Quality certificate",
    state_version: 4,
    attempt: 1,
    status: "completed",
    started_at: WHEN,
    completed_at: WHEN,
    failed_at: null,
    failure_code: null,
    failure_message: null,
    blocks_readiness: false,
    can_rerun: false,
    rerun_operation_id: null,
    ...over,
  };
}

const running = (over: Partial<ReanalysisClaim> = {}) =>
  claim({ status: "running", completed_at: null, ...over });
const failedAndBlocks = (over: Partial<ReanalysisClaim> = {}) =>
  claim({
    status: "failed",
    completed_at: null,
    failed_at: WHEN,
    failure_code: "EVALUATION_FAILED",
    failure_message: "The check did not finish.",
    blocks_readiness: true,
    can_rerun: true,
    ...over,
  });

const page = (...claims: ReanalysisClaim[]): ReanalysisClaimPage => ({ claims, next_cursor: null });

describe("checkOf", () => {
  it("is nothing before the claims are read, and with none", () => {
    expect(checkOf(null)).toBeNull();
    expect(checkOf([])).toBeNull();
  });

  it("is running when a claim is running", () => {
    expect(checkOf([claim({ id: "claim-2" }), running()])).toBe("running");
  });

  it("is running when a failed one is being applied again", () => {
    expect(checkOf([failedAndBlocks({ rerun_operation_id: "op-1" })])).toBe("running");
  });

  it("is running, not failed, while one runs beside one that blocks", () => {
    expect(checkOf([running({ id: "claim-2" }), failedAndBlocks()])).toBe("running");
  });

  it("is failed when one blocks the sign-off and none runs", () => {
    expect(checkOf([claim({ id: "claim-2" }), failedAndBlocks()])).toBe("failed");
  });

  it("is nothing when every claim ended and none blocks", () => {
    const passed = claim();
    // An earlier failure that a later attempt made good does not block.
    const madeGood = claim({ id: "claim-2", status: "failed", failed_at: WHEN });
    expect(checkOf([passed, madeGood])).toBeNull();
  });
});

interface Props {
  wanted: boolean;
}

function renderCheck(wanted: boolean) {
  return renderHook(({ wanted }: Props) => useBackgroundCheck("bid-1", wanted), {
    initialProps: { wanted },
  });
}

// Advances fake time by `ms` and returns how many reads happened in it, in
// slices of at most a second, each in its own act(): React applies a read's
// answer, which sets the next timer, only when act() ends.
async function readsDuring(ms: number): Promise<number> {
  const before = listReanalysisClaims.mock.calls.length;
  for (let left = ms; left > 0; left -= 1_000) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(left, 1_000));
    });
  }
  return listReanalysisClaims.mock.calls.length - before;
}

// Lets every answer already given land, without moving the clock on.
const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => "visible",
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("useBackgroundCheck", () => {
  it("reads nothing while the page does not want it", async () => {
    listReanalysisClaims.mockResolvedValue(page(running()));
    const { result } = renderCheck(false);

    expect(await readsDuring(60_000)).toBe(0);
    expect(result.current.check).toBeNull();
    expect(listReanalysisClaims).not.toHaveBeenCalled();
  });

  it("reads the five newest once it is wanted, and no more when none is running", async () => {
    listReanalysisClaims.mockResolvedValue(page(claim()));
    const { result, rerender } = renderCheck(false);
    await settle();
    expect(listReanalysisClaims).not.toHaveBeenCalled();

    rerender({ wanted: true });
    await settle();
    expect(listReanalysisClaims).toHaveBeenCalledTimes(1);
    expect(listReanalysisClaims).toHaveBeenCalledWith("bid-1", undefined, 5);
    expect(result.current.check).toBeNull();

    expect(await readsDuring(120_000)).toBe(0);
  });

  it("says one failed and blocks the sign-off, and does not poll for it", async () => {
    listReanalysisClaims.mockResolvedValue(page(failedAndBlocks()));
    const { result } = renderCheck(true);
    await settle();

    expect(result.current.check).toBe("failed");
    expect(await readsDuring(120_000)).toBe(0);
    expect(listReanalysisClaims).toHaveBeenCalledTimes(1);
  });

  it("polls while one is running, first after 2 seconds, then twice as long", async () => {
    listReanalysisClaims.mockResolvedValue(page(running()));
    const { result } = renderCheck(true);
    await settle();
    expect(result.current.check).toBe("running");
    expect(listReanalysisClaims).toHaveBeenCalledTimes(1);

    expect(await readsDuring(POLL_FIRST_DELAY_MS - 1)).toBe(0);
    expect(await readsDuring(1)).toBe(1);
    expect(await readsDuring(4_000 - 1)).toBe(0);
    expect(await readsDuring(1)).toBe(1);
    expect(listReanalysisClaims).toHaveBeenLastCalledWith("bid-1", undefined, 5);
    expect(result.current.check).toBe("running");
  });

  it("stops reading once an answer shows none running", async () => {
    listReanalysisClaims
      .mockResolvedValueOnce(page(running()))
      .mockResolvedValueOnce(page(running()))
      .mockResolvedValue(page(claim()));
    const { result } = renderCheck(true);
    await settle();
    expect(result.current.check).toBe("running");

    expect(await readsDuring(2_000)).toBe(1);
    expect(result.current.check).toBe("running");
    expect(await readsDuring(4_000)).toBe(1);
    expect(result.current.check).toBeNull();

    expect(await readsDuring(120_000)).toBe(0);
    expect(listReanalysisClaims).toHaveBeenCalledTimes(3);
  });

  it("says a check that ended in a failure blocks, and stops reading", async () => {
    listReanalysisClaims
      .mockResolvedValueOnce(page(running()))
      .mockResolvedValue(page(failedAndBlocks()));
    const { result } = renderCheck(true);
    await settle();

    expect(await readsDuring(2_000)).toBe(1);
    expect(result.current.check).toBe("failed");
    expect(await readsDuring(120_000)).toBe(0);
  });

  it("shows nothing when its first read fails", async () => {
    listReanalysisClaims.mockRejectedValue(new Error("no answer"));
    const { result } = renderCheck(true);
    await settle();

    expect(result.current.check).toBeNull();
    expect(await readsDuring(120_000)).toBe(0);
    expect(listReanalysisClaims).toHaveBeenCalledTimes(1);
  });

  it("keeps what it showed when a later read fails, and reads again", async () => {
    listReanalysisClaims
      .mockResolvedValueOnce(page(running()))
      .mockRejectedValueOnce(new Error("no answer"))
      .mockResolvedValue(page(claim()));
    const { result } = renderCheck(true);
    await settle();
    expect(result.current.check).toBe("running");

    expect(await readsDuring(2_000)).toBe(1);
    expect(result.current.check).toBe("running");

    expect(await readsDuring(4_000)).toBe(1);
    expect(result.current.check).toBeNull();
  });

  it("says it stopped after 15 minutes with a check still running, and reads at once when asked", async () => {
    listReanalysisClaims.mockResolvedValue(page(running()));
    const { result } = renderCheck(true);
    await settle();
    expect(result.current.stopped).toBe(false);

    await readsDuring(POLL_IDLE_LIMIT_MS + 60_000);
    // The line still says what the last read said; the page is told that
    // nothing is watching it any more.
    expect(result.current.check).toBe("running");
    expect(result.current.stopped).toBe(true);
    expect(await readsDuring(120_000)).toBe(0);

    listReanalysisClaims.mockResolvedValue(page(claim()));
    const before = listReanalysisClaims.mock.calls.length;
    await act(async () => result.current.checkAgain());
    await settle();
    expect(listReanalysisClaims).toHaveBeenCalledTimes(before + 1);
    expect(result.current.check).toBeNull();
    expect(result.current.stopped).toBe(false);
  });

  it("has not stopped when no check is running", async () => {
    listReanalysisClaims.mockResolvedValue(page(failedAndBlocks()));
    const { result } = renderCheck(true);
    await settle();
    await readsDuring(POLL_IDLE_LIMIT_MS + 60_000);
    expect(result.current.stopped).toBe(false);
  });

  it("shows nothing, and stops reading, once the page no longer wants it", async () => {
    listReanalysisClaims.mockResolvedValue(page(running()));
    const { result, rerender } = renderCheck(true);
    await settle();
    expect(result.current.check).toBe("running");

    rerender({ wanted: false });
    expect(result.current.check).toBeNull();
    expect(await readsDuring(120_000)).toBe(0);
    expect(listReanalysisClaims).toHaveBeenCalledTimes(1);
  });
});
