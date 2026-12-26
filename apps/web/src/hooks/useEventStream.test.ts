import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import { useEventStream } from "./useEventStream";

// B15: EventSource isn't implemented in jsdom - a minimal fake standing in
// for exactly the two things this hook actually uses (readyState, .close(),
// onmessage/onerror callbacks, and the URL it was constructed with).
class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];

  readyState = FakeEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  close(): void {
    this.readyState = FakeEventSource.CLOSED;
  }
}

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return { ...actual, mintWorkflowEventsTicket: vi.fn() };
});

const mintWorkflowEventsTicket = vi.mocked(apiClient.mintWorkflowEventsTicket);

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

const fetcher = async () => ({ ok: true });

describe("useEventStream", () => {
  it("mints a ticket and opens EventSource with it, not the raw access token", async () => {
    mintWorkflowEventsTicket.mockResolvedValue({ ticket: "real-ticket", expires_in_seconds: 30 });

    renderHook(() => useEventStream(fetcher, "run-1", true));

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const url = FakeEventSource.instances[0]!.url;
    expect(url).toContain("ticket=real-ticket");
    expect(url).not.toContain("access_token");
  });

  it("opens the stream on the page's origin when the API base URL is relative (plan item 27)", async () => {
    // The production build sets VITE_API_BASE_URL=/api, served by the same
    // nginx as the page. The hook reads the base URL when its module loads,
    // so the module (and the client it imports) is loaded again under it.
    vi.stubEnv("VITE_API_BASE_URL", "/api");
    vi.resetModules();
    const client = await import("../api/client");
    vi.mocked(client.mintWorkflowEventsTicket).mockResolvedValue({
      ticket: "t",
      expires_in_seconds: 30,
    });
    const { useEventStream: useRelativeEventStream } = await import("./useEventStream");

    renderHook(() => useRelativeEventStream(fetcher, "run-9", true));

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    expect(FakeEventSource.instances[0]!.url).toBe(
      `${window.location.origin}/api/workflow-runs/run-9/events/stream?ticket=t`,
    );
  });

  it("reads the resource again once the stream opens (plan item 54)", async () => {
    // The read sent before the stream opened answered with the old state;
    // the change landed before the server fixed the stream's starting set,
    // so no message will ever announce it. Only the read on open shows it.
    mintWorkflowEventsTicket.mockResolvedValue({ ticket: "t", expires_in_seconds: 30 });
    const states = ["before the change", "after the change"];
    let reads = 0;
    const changing = async () => states[Math.min(reads++, states.length - 1)];

    const { result } = renderHook(() => useEventStream(changing, "run-6", true));

    await waitFor(() => expect(result.current.data).toBe("before the change"));
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    FakeEventSource.instances[0]!.onopen?.();
    await waitFor(() => expect(result.current.data).toBe("after the change"));
  });

  it("tells the fetcher why it is asked: before connecting, on each opening, for a message", async () => {
    mintWorkflowEventsTicket.mockResolvedValue({ ticket: "t", expires_in_seconds: 30 });
    const told: string[] = [];
    const listening = async (why: string) => {
      told.push(why);
    };

    renderHook(() => useEventStream(listening, "run-10", true));

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    expect(told).toEqual(["connecting"]);
    const first = FakeEventSource.instances[0]!;
    first.onopen?.();
    first.onmessage?.(new MessageEvent("message"));
    expect(told).toEqual(["connecting", "open", "message"]);

    // A reconnect says the same three, in the same order.
    first.readyState = FakeEventSource.CLOSED;
    first.onerror?.();
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2), { timeout: 2000 });
    FakeEventSource.instances[1]!.onopen?.();
    expect(told).toEqual(["connecting", "open", "message", "connecting", "open"]);
  });

  // Plan item 56: the read sent before the stream opened and the read on
  // open are both in flight; the older one can answer last (a slow request,
  // or one that waited for an access-token refresh), and no message may
  // follow to correct the screen.
  function readsAnsweredByHand() {
    const pending: { resolve: (v: string) => void; reject: (e: unknown) => void }[] = [];
    const fetcher = () =>
      new Promise<string>((resolve, reject) => {
        pending.push({ resolve, reject });
      });
    return { fetcher, pending };
  }

  it("an older read that answers last does not replace a newer one (plan item 56)", async () => {
    mintWorkflowEventsTicket.mockResolvedValue({ ticket: "t", expires_in_seconds: 30 });
    const { fetcher: reads, pending } = readsAnsweredByHand();
    const { result } = renderHook(() => useEventStream(reads, "run-7", true));

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    FakeEventSource.instances[0]!.onopen?.();
    await waitFor(() => expect(pending).toHaveLength(2));

    await act(async () => pending[1]!.resolve("newer"));
    expect(result.current.data).toBe("newer");
    await act(async () => pending[0]!.resolve("older"));
    expect(result.current.data).toBe("newer");
  });

  it("an older read that fails last does not show an error over newer data (plan item 56)", async () => {
    mintWorkflowEventsTicket.mockResolvedValue({ ticket: "t", expires_in_seconds: 30 });
    const { fetcher: reads, pending } = readsAnsweredByHand();
    const { result } = renderHook(() => useEventStream(reads, "run-8", true));

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    FakeEventSource.instances[0]!.onopen?.();
    await waitFor(() => expect(pending).toHaveLength(2));

    await act(async () => pending[1]!.resolve("newer"));
    await act(async () => pending[0]!.reject(new Error("older read failed")));
    expect(result.current.data).toBe("newer");
    expect(result.current.error).toBeNull();
  });

  it("a 401 minting the ticket surfaces as error and does not retry", async () => {
    mintWorkflowEventsTicket.mockRejectedValue(new ApiError(401, { detail: "expired session" }));

    const { result } = renderHook(() => useEventStream(fetcher, "run-2", true));

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(mintWorkflowEventsTicket).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it("a terminal EventSource failure mints a fresh ticket and opens a new connection", async () => {
    mintWorkflowEventsTicket
      .mockResolvedValueOnce({ ticket: "first-ticket", expires_in_seconds: 30 })
      .mockResolvedValueOnce({ ticket: "second-ticket", expires_in_seconds: 30 });

    renderHook(() => useEventStream(fetcher, "run-3", true));

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const first = FakeEventSource.instances[0]!;

    // Simulate the shape a reused single-use ticket actually produces:
    // EventSource gives up on its own (readyState CLOSED) rather than
    // auto-retrying, since the server rejects it outright.
    first.readyState = FakeEventSource.CLOSED;
    first.onerror?.();

    // No new connection appears in the same tick - the whole point of the
    // backoff fix is that this reconnect is no longer instant.
    expect(FakeEventSource.instances).toHaveLength(1);

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2), { timeout: 2000 });
    expect(mintWorkflowEventsTicket).toHaveBeenCalledTimes(2);
    expect(FakeEventSource.instances[1]!.url).toContain("ticket=second-ticket");
  });

  it("a drop the browser would retry itself is closed and reconnected with a fresh ticket", async () => {
    // Phase 4 plan item 34. An error with readyState still CONNECTING is
    // EventSource about to reconnect on its own, to the same URL, with a
    // ticket the server has already consumed. The hook must close it and
    // open its own connection with a new ticket instead.
    mintWorkflowEventsTicket
      .mockResolvedValueOnce({ ticket: "first-ticket", expires_in_seconds: 30 })
      .mockResolvedValueOnce({ ticket: "second-ticket", expires_in_seconds: 30 });

    renderHook(() => useEventStream(fetcher, "run-5", true));

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const first = FakeEventSource.instances[0]!;
    first.onopen?.();
    first.readyState = FakeEventSource.CONNECTING;
    first.onerror?.();

    expect(first.readyState).toBe(FakeEventSource.CLOSED);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2), { timeout: 2000 });
    expect(mintWorkflowEventsTicket).toHaveBeenCalledTimes(2);
    expect(FakeEventSource.instances[1]!.url).toContain("ticket=second-ticket");
  });

  describe("how long it waits before it connects again", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      mintWorkflowEventsTicket.mockResolvedValue({ ticket: "t", expires_in_seconds: 30 });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    async function connected() {
      renderHook(() => useEventStream(fetcher, "run-4", true));
      await vi.advanceTimersByTimeAsync(0);
      expect(FakeEventSource.instances).toHaveLength(1);
    }

    // The newest connection drops: how long until there is another, in
    // seconds. Null for `stood`: it never opened.
    async function waitAfter(stood: number | null): Promise<number> {
      const source = FakeEventSource.instances.at(-1)!;
      const before = FakeEventSource.instances.length;
      if (stood !== null) {
        source.onopen?.();
        await vi.advanceTimersByTimeAsync(stood);
      }
      source.readyState = FakeEventSource.CLOSED;
      source.onerror?.();
      let waited = 0;
      while (FakeEventSource.instances.length === before) {
        expect(waited).toBeLessThan(60_000);
        await vi.advanceTimersByTimeAsync(500);
        waited += 500;
      }
      return waited / 1000;
    }

    async function waits(stood: number | null, times: number): Promise<number[]> {
      const all: number[] = [];
      for (let drop = 0; drop < times; drop += 1) all.push(await waitAfter(stood));
      return all;
    }

    const GROWING = [1, 2, 4, 8, 16, 30, 30, 30, 30, 30];

    it("longer after each connection that never opens, up to 30 seconds", async () => {
      await connected();
      expect(await waits(null, 10)).toEqual(GROWING);
    });

    it("just as long when each one opens and drops at once", async () => {
      await connected();
      expect(await waits(0, 10)).toEqual(GROWING);
    });

    it("just as long when each one stands a little under 10 seconds", async () => {
      await connected();
      expect(await waits(9_999, 7)).toEqual(GROWING.slice(0, 7));
    });

    it("one second again after a connection that stood for 10 seconds", async () => {
      await connected();
      expect(await waits(null, 5)).toEqual(GROWING.slice(0, 5));
      // One that something cuts every 10 or 20 seconds never waits longer.
      expect(await waits(10_000, 3)).toEqual([1, 1, 1]);
      expect(await waits(20_000, 3)).toEqual([1, 1, 1]);
      // And from there it grows as before.
      expect(await waits(0, 3)).toEqual([2, 4, 8]);
    });

    it("counts each connection's own time, not the one before it", async () => {
      await connected();
      await waitAfter(10_000);
      // This one never opened: the one before it does not speak for it.
      expect(await waits(null, 3)).toEqual([2, 4, 8]);
    });
  });
});
