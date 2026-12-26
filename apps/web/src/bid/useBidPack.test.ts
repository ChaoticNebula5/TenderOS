import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import type { BidListItemResponse, OperationResponse, SubmissionPackResponse } from "../api/client";
import { bid, outcome } from "../home/testBids";
import { QUIET_READ_FLOOR_MS } from "../home/useBidList";
import { pack } from "./testPack";
import { packShows, useBidPack } from "./useBidPack";

// When the Bid page asks for the pack, what stays on the page while it does,
// and what a press on Make and Download does. The words are packWords.test.ts's.

class NoStream {
  onopen = null;
  onmessage = null;
  onerror = null;
  close(): void {}
}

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

const api = vi.mocked(apiClient);
const onEnded = vi.fn();

const build = (overrides: Partial<OperationResponse> = {}): OperationResponse => ({
  operation_id: "op-1",
  tender_id: "b1",
  kind: "submission_pack",
  target_id: null,
  status: "running",
  error_code: null,
  error_message: null,
  created_at: "2026-12-18T06:10:00Z",
  started_at: null,
  finished_at: null,
  ...overrides,
});

// Answers held until the test gives them.
function held() {
  const answers: { give: (one: SubmissionPackResponse | null) => void; fail: () => void }[] = [];
  api.getSubmissionPack.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        answers.push({ give: resolve, fail: () => reject(new Error("no answer")) });
      }),
  );
  return answers;
}

interface Props {
  read: boolean;
  make: boolean;
  shows: string;
}

const hook = (first: Partial<Props> = {}) =>
  renderHook((props: Props) => useBidPack("b1", { ...props, onEnded }), {
    initialProps: { read: true, make: true, shows: "a", ...first },
  });

async function settle() {
  for (let turn = 0; turn < 6; turn += 1) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
  }
}
const comeBack = () => act(async () => void window.dispatchEvent(new Event("focus")));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-18T06:30:00Z"));
  vi.stubGlobal("EventSource", NoStream);
  api.getSubmissionPack.mockResolvedValue(null);
  api.getActiveOperation.mockResolvedValue(null);
  api.getOperation.mockResolvedValue(build());
  // No stream: a build is then followed by asking every three seconds.
  api.mintOperationEventsTicket.mockRejectedValue(new ApiError(503, {}));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("useBidPack, reading", () => {
  it("reads once as the page opens, and asks whether one is being made", async () => {
    const one = pack();
    api.getSubmissionPack.mockResolvedValue(one);
    const { result } = hook();
    expect(result.current).toMatchObject({ pack: undefined, failed: false });
    await settle();
    expect(result.current).toMatchObject({ pack: one, failed: false, making: false });
    expect(api.getSubmissionPack.mock.calls).toEqual([["b1"]]);
    expect(api.getActiveOperation.mock.calls).toEqual([["b1", "submission_pack"]]);
  });

  it("asks for nothing when it is not wanted, coming back to the window included", async () => {
    hook({ read: false, make: false });
    await settle();
    await comeBack();
    await settle();
    expect(api.getSubmissionPack).not.toHaveBeenCalled();
    expect(api.getActiveOperation).not.toHaveBeenCalled();
  });

  it("reads again when what it is compared with moves, and not for the same bid again", async () => {
    const { rerender } = hook();
    await settle();
    rerender({ read: true, make: true, shows: "a" });
    await settle();
    expect(api.getSubmissionPack).toHaveBeenCalledTimes(1);
    rerender({ read: true, make: true, shows: "b" });
    await settle();
    expect(api.getSubmissionPack).toHaveBeenCalledTimes(2);
  });

  it("reads again on coming back to the window, at most once in ten seconds", async () => {
    hook();
    await settle();
    await comeBack();
    await comeBack();
    expect(api.getSubmissionPack).toHaveBeenCalledTimes(2);
    await act(async () => void (await vi.advanceTimersByTimeAsync(QUIET_READ_FLOOR_MS - 1)));
    await comeBack();
    expect(api.getSubmissionPack).toHaveBeenCalledTimes(2);
    await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
    await comeBack();
    expect(api.getSubmissionPack).toHaveBeenCalledTimes(3);
  });

  it("never reads by itself", async () => {
    hook();
    await settle();
    await act(async () => void (await vi.advanceTimersByTimeAsync(10 * 60_000)));
    expect(api.getSubmissionPack).toHaveBeenCalledTimes(1);
  });

  it("keeps what it shows while it reads again, and when that read fails", async () => {
    const answers = held();
    const { result, rerender } = hook();
    const old = pack();
    await act(async () => answers[0].give(old));
    rerender({ read: true, make: true, shows: "b" });
    await settle();
    expect(result.current).toMatchObject({ pack: old, failed: false });
    await act(async () => answers[1].fail());
    expect(result.current).toMatchObject({ pack: old, failed: true });

    act(() => void result.current.readAgain());
    expect(result.current).toMatchObject({ pack: old, failed: true });
    const newer = pack({ up_to_date: false });
    await act(async () => answers[2].give(newer));
    expect(result.current).toMatchObject({ pack: newer, failed: false });
  });

  it("never puts an older answer over a newer one", async () => {
    const answers = held();
    const { result, rerender } = hook();
    rerender({ read: true, make: true, shows: "b" });
    const newer = pack({ up_to_date: false });
    await act(async () => answers[1].give(newer));
    await act(async () => answers[0].give(null));
    expect(result.current.pack).toEqual(newer);
  });
});

describe("useBidPack, making", () => {
  it("follows the build, and has the new pack in the step that says it ended", async () => {
    const { result } = hook();
    await settle();
    api.requestSubmissionPack.mockResolvedValue(build());
    act(() => void result.current.make());
    expect(result.current.making).toBe(true);
    await settle();
    expect(result.current).toMatchObject({ making: true, made: 0, pack: null });

    const answers = held();
    api.getOperation.mockResolvedValue(build({ status: "succeeded" }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(3000)));
    await settle();
    // Not before the pack itself is here.
    expect(result.current).toMatchObject({ making: true, made: 0, pack: null });
    const one = pack();
    await act(async () => answers[0].give(one));
    await settle();
    expect(result.current).toMatchObject({ making: false, made: 1, pack: one, trouble: null });
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  it("follows one that was being made as the page opened", async () => {
    api.getActiveOperation.mockResolvedValue(build());
    const { result } = hook();
    await settle();
    expect(result.current.making).toBe(true);
    expect(api.requestSubmissionPack).not.toHaveBeenCalled();
  });

  it("does not read on coming back while one is being made: its end does", async () => {
    api.getActiveOperation.mockResolvedValue(build());
    hook();
    await settle();
    await comeBack();
    expect(api.getSubmissionPack).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["The proposal has no text.", "The pack was not made. The proposal has no text."],
    [null, "The pack was not made."],
  ])("gives the api's own reason when the build failed: %s", async (error_message, why) => {
    const { result } = hook();
    await settle();
    api.requestSubmissionPack.mockResolvedValue(build());
    api.getOperation.mockResolvedValue(build({ status: "failed", error_message }));
    await act(async () => result.current.make());
    await act(async () => void (await vi.advanceTimersByTimeAsync(3000)));
    await settle();
    expect(result.current).toMatchObject({ making: false, made: 0, trouble: why });
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  it("says why it did not start, and forgets it once the bid has moved on", async () => {
    const { result, rerender } = hook();
    await settle();
    api.requestSubmissionPack.mockRejectedValue(new ApiError(429, {}, 40));
    await act(async () => result.current.make());
    expect(result.current.making).toBe(false);
    expect(result.current.trouble).toBe(
      "The pack was not made. TenderOS is busy. Try again in 40 seconds.",
    );
    rerender({ read: true, make: true, shows: "b" });
    expect(result.current.trouble).toBeNull();
  });
});

describe("useBidPack, downloading", () => {
  it("hands the file to the browser", async () => {
    const { result } = hook();
    await settle();
    const file = { filename: "pack.zip", viewable: false, blob: new Blob(["x"]) };
    api.fetchSubmissionPackFile.mockResolvedValue(file);
    let done = Promise.resolve();
    act(() => void (done = result.current.download()));
    expect(result.current.downloading).toBe(true);
    await act(async () => done);
    expect(api.presentDocumentFile).toHaveBeenCalledExactlyOnceWith(file);
    expect(result.current).toMatchObject({ downloading: false, trouble: null });
  });

  it("says why it did not come, and a second press clears it", async () => {
    const { result } = hook();
    await settle();
    api.fetchSubmissionPackFile.mockRejectedValueOnce(new ApiError(404, {}));
    await act(async () => result.current.download());
    expect(api.presentDocumentFile).not.toHaveBeenCalled();
    expect(result.current.trouble).toMatch(/^TenderOS could not find the pack's file\./);
    api.fetchSubmissionPackFile.mockReturnValue(new Promise(() => {}));
    act(() => void result.current.download());
    expect(result.current.trouble).toBeNull();
  });
});

describe("what makes it read the pack again", () => {
  const before = bid({ state_version: 3, outcome: outcome("signed_off") });
  const moved = (change: Partial<BidListItemResponse>) =>
    packShows({ ...before, ...change }) !== packShows(before);

  it.each<[string, Partial<BidListItemResponse>]>([
    ["the bid's version", { state_version: 4 }],
    ["the tender number", { tender_number: "CR/1" }],
    ["the sign-off", { outcome: outcome("signed_off", { decided_at: "2026-12-17T10:50:00Z" }) }],
  ])("%s", (_what, change) => {
    expect(moved(change)).toBe(true);
  });

  // The client is in the internal file, which the api does not compare.
  it("not what the api leaves out of the comparison", () => {
    expect(moved({ estimated_value: "100.00", client_name: "Central Railway" })).toBe(false);
  });
});
