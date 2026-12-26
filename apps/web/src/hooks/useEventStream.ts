import { useEffect, useRef, useState } from "react";

import { ApiError, mintOperationEventsTicket, mintWorkflowEventsTicket } from "../api/client";

const BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000";
const _MAX_MINT_RETRIES = 3;
// How long a connection has to stand before a drop counts as the first one.
const _STOOD_MS = 10_000;

// B14. Same { data, error } contract usePolling.ts already promised this
// swap would preserve - callers destructure the return value identically,
// only the import changes. fetcher is reused exactly as usePolling used
// it: called once on mount, again when each connection opens (plan item
// 54, see source.onopen), then again on every real SSE message, so the
// actual data always comes from the normal REST route (listWorkflowTasks/
// getWorkflowRun), never from the stream's own payload directly. That's
// deliberate, not a shortcut - GET .../events/stream sends G13's
// metadata-only wake-up pings (event_type/workflow_run_id/task_id/
// task_type/timestamp, no task content), so there is nothing richer in
// the stream to read; re-fetching is the only correct source for current
// state, matching the backend's own "re-query, don't trust the payload"
// design (KNOWN_LIMITATIONS.md's B14 SSE-transport entry).
//
// Honesty requirement carried from the backend: GET .../events/stream is
// itself server-side polling of the outbox at ~1s, re-emitted as a push
// stream - not database-level push. This hook is a thin EventSource
// wrapper around that; it doesn't change what "live" actually means here.
//
// B15: EventSource still cannot send an Authorization header, but the raw
// 15-minute access token no longer travels in the URL at all - see
// sse_tickets.py's own module docstring and KNOWN_LIMITATIONS.md's B14/B15
// SSE-auth entries. This hook now mints a short-lived, single-use ticket
// (mintWorkflowEventsTicket) before every connection attempt, including
// reconnects, and opens EventSource with that instead.
//
// This makes the old token-expiry-mid-stream gap this hook used to
// document MORE pressing, not less: because a ticket is single-use,
// EventSource's own automatic reconnect (which always replays the exact
// same URL after any drop, not just after 15 minutes) would now fail on
// EVERY reconnect, not just an occasional one past the token's lifetime.
// openStream below handles this actively: on a terminal failure
// (readyState CLOSED - the connection failed in a way EventSource itself
// won't retry, e.g. the 401 a reused/expired ticket gets), it mints a
// fresh ticket and opens a new connection itself, rather than relying on
// EventSource's own reconnect logic at all. Minting failure is split by
// cause: a 401 means the user's own session/access token has expired -
// retrying would get the identical rejection forever, so this surfaces as
// `error` and stops; anything else (a network hiccup, the API momentarily
// unreachable) gets a bounded retry with backoff, the same shape
// gemini_adapter.py's own _call_with_retry uses server-side. A terminal
// EventSource failure AFTER a successful mint+open (source.onerror with
// readyState CLOSED) gets the identical exponential-backoff treatment,
// via its own streamFailures counter reset only once a connection has
// stood for a while (_STOOD_MS) - the original version reconnected those with openStream(0) directly, no
// delay and no cap, which hammers the mint endpoint in a tight loop
// whenever the stream itself (not just minting) keeps failing the same
// way.
//
// Phase 4 plan item 34: the mint goes through client.ts, which refreshes
// an expired access token and retries the mint once, so a 401 that
// reaches this hook means the session itself is over (client.ts has
// already sent the user to login); it still stops here. And any error on
// the stream, not only a CLOSED one, now closes it and reconnects with a
// fresh ticket: on a CONNECTING error the browser's own reconnect would
// replay the consumed ticket, get a 401, and only then reach the CLOSED
// path, one wasted request per drop.
// Phase 4: what a stream follows. A workflow run's progress (B14) and an
// async operation's status use the same transport; only the ticket route
// and the stream path differ.
export type EventStreamTarget = { kind: "workflowRun" | "operation"; id: string };

const STREAM_ROUTES = {
  workflowRun: {
    mintTicket: mintWorkflowEventsTicket,
    path: (id: string) => `/workflow-runs/${id}/events/stream`,
  },
  operation: {
    mintTicket: mintOperationEventsTicket,
    path: (id: string) => `/operations/${id}/events/stream`,
  },
} as const;

// Why the hook asks for a read: before it connects, when a connection opens
// (the first one or a reconnect), or because a message came. The fetcher is
// told, and may ignore it: a fetcher that takes no argument works as before.
// The Bid page uses it (bid/useBidReads.ts) to skip the read before the
// connection, which it has just made itself, and to tell a message's read
// from an opening's.
export type StreamRead = "connecting" | "open" | "message";

// The workflow-run form every existing caller uses; unchanged behaviour.
export function useEventStream<T>(
  fetcher: (why: StreamRead) => Promise<T>,
  workflowRunId: string,
  enabled: boolean,
): { data: T | null; error: unknown; streamDown: boolean } {
  return useEventStreamFor(fetcher, { kind: "workflowRun", id: workflowRunId }, enabled);
}

export function useEventStreamFor<T>(
  fetcher: (why: StreamRead) => Promise<T>,
  target: EventStreamTarget,
  enabled: boolean,
): { data: T | null; error: unknown; streamDown: boolean } {
  const { kind: targetKind, id: targetId } = target;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  // Phase 4: true while there is no live stream (a ticket could not be
  // minted, or the connection closed and is backing off), false once a
  // connection opens. `error` only reports the failures this hook gives up
  // on; a caller that must not wait on a reconnecting stream (useOperation's
  // polling fallback) reads this instead.
  const [streamDown, setStreamDown] = useState(false);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let source: EventSource | null = null;
    let retryTimeout: ReturnType<typeof setTimeout> | null = null;
    // Separate from mintAttempt: a terminal stream failure (readyState
    // CLOSED - e.g. the ticket got consumed by a duplicate tab, or the
    // server dropped the connection) used to call openStream(0) directly,
    // with zero delay and no cap. Every reconnect that failed the same way
    // immediately retried, hammering the ticket-mint endpoint in a tight
    // loop.
    //
    // It goes back to zero after a connection that stood for _STOOD_MS, not
    // when one opens: a stream that opens and drops at once (a proxy that
    // cuts it, a server on its way down) would otherwise reconnect every
    // second for as long as the page is open, with a ticket and the screen's
    // own reads each time. One that stood and then drops, an api restart,
    // connects again after a second.
    let streamFailures = 0;
    // When the connection there is now opened. Null until it does.
    let openedAt: number | null = null;
    const _MAX_STREAM_BACKOFF_MS = 30_000;

    // Plan item 56: reads overlap (one on mount, one each time a connection
    // opens, one per message) and can answer out of order: a slow request,
    // or one that waited for client.ts to refresh an expired access token.
    // An answer, data or error, is applied only if no later read's answer
    // has been applied yet, so an older picture never replaces a newer one,
    // and no message may follow to correct it. The same rule as
    // useListReads.ts's merge() for list screens. Counted per effect run,
    // like `cancelled`, so a new target starts from zero.
    let reads = 0;
    let lastApplied = 0;
    async function refetch(why: StreamRead) {
      const read = ++reads;
      try {
        const result = await fetcherRef.current(why);
        if (!cancelled && read > lastApplied) {
          lastApplied = read;
          setData(result);
          setError(null);
        }
      } catch (err) {
        if (!cancelled && read > lastApplied) {
          lastApplied = read;
          setError(err);
        }
      }
    }

    async function openStream(mintAttempt: number): Promise<void> {
      if (cancelled) return;

      let ticket: string;
      try {
        ticket = (await STREAM_ROUTES[targetKind].mintTicket(targetId)).ticket;
      } catch (err) {
        if (cancelled) return;
        setStreamDown(true);
        if (err instanceof ApiError && err.status === 401) {
          setError(err);
          return;
        }
        if (mintAttempt >= _MAX_MINT_RETRIES) {
          setError(err);
          return;
        }
        retryTimeout = setTimeout(() => void openStream(mintAttempt + 1), 1000 * 2 ** mintAttempt);
        return;
      }
      if (cancelled) return;

      void refetch("connecting");

      // Plan item 27: resolved against the page, so a relative base URL
      // (/api, the production build's same-origin proxy) works as well as an
      // absolute one; new URL() with no base throws on a relative URL.
      const url = new URL(
        `${BASE_URL}${STREAM_ROUTES[targetKind].path(targetId)}`,
        window.location.href,
      );
      url.searchParams.set("ticket", ticket);
      openedAt = null;
      source = new EventSource(url.toString());

      source.onopen = () => {
        openedAt = performance.now();
        setStreamDown(false);
        // Plan item 54: read again once the stream is open. The server fixes
        // the stream's starting set of events before it answers, and from
        // then on sends every event that is not in it; this read comes after
        // that answer, so it sees everything the starting set holds. The read
        // above, sent before the stream opened, can land before a change the
        // starting set already holds, and that change would never be sent.
        void refetch("open");
      };
      source.onmessage = () => {
        void refetch("message");
      };
      source.onerror = () => {
        if (cancelled || source === null) return;
        source.close();
        setStreamDown(true);
        if (openedAt !== null && performance.now() - openedAt >= _STOOD_MS) streamFailures = 0;
        const delay = Math.min(1000 * 2 ** streamFailures, _MAX_STREAM_BACKOFF_MS);
        streamFailures += 1;
        retryTimeout = setTimeout(() => void openStream(0), delay);
      };
    }

    void openStream(0);

    return () => {
      cancelled = true;
      if (retryTimeout !== null) clearTimeout(retryTimeout);
      source?.close();
    };
  }, [targetKind, targetId, enabled]);

  return { data, error, streamDown };
}
