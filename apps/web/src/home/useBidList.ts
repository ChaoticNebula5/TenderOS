import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, listTenders } from "../api/client";
import type { BidListItemResponse, BidListState } from "../api/client";
import { useBoundedPoll } from "../hooks/useBoundedPoll";
import { isUnfinished } from "./bidState";

// The organisation's bids for Home and Bids, kept fresh:
// - read when the page opens, and again with the skeleton when the
//   organisation or the chip changes;
// - read again by the bounded poll while a bid shows something unfinished
//   (useBoundedPoll: 2 s, doubling to 30 s, paused while the tab is hidden,
//   stopped after 15 idle minutes);
// - read again, quietly, when the window comes back into focus, at most once
//   every QUIET_READ_FLOOR_MS, so a review opened or decided elsewhere shows
//   without a press.
// Home also asks whether the organisation has any bid at all: an empty open
// list is read again as `all`, and both empty is First time.
//
// The list has no paging (routes/organizations.py): every bid comes back.

export const QUIET_READ_FLOOR_MS = 10_000;

export interface BidList {
  // Null until the first answer for this organisation and chip.
  bids: BidListItemResponse[] | null;
  // The organisation has no bid in any state (only asked for on Home).
  firstTime: boolean;
  // The first read failed: its status, or null when no answer came.
  failed: { status: number | null } | null;
  // A later read failed; the list on screen is the last one read.
  staleSince: Date | null;
  // The poll has stopped (nothing changed for 15 minutes).
  stopped: boolean;
  // Reads again now.
  checkAgain: () => void;
}

interface Read {
  key: string;
  bids: BidListItemResponse[];
  firstTime: boolean;
}

// What the poll watches: a change in any of these resets it to its first delay.
function fingerprintOf(bids: readonly BidListItemResponse[] | null): string {
  if (bids === null) return "";
  return JSON.stringify(
    bids.map((bid) => [
      bid.id,
      bid.status,
      bid.run?.status ?? null,
      bid.run?.step ?? null,
      bid.run?.extraction?.done ?? null,
      bid.open_gate?.gate_id ?? null,
      bid.outcome?.kind ?? null,
      bid.documents.total,
      bid.documents.parsed,
      bid.documents.failed,
    ]),
  );
}

export function useBidList(
  organizationId: string | null,
  state: BidListState,
  { askFirstTime = false }: { askFirstTime?: boolean } = {},
): BidList {
  const key = `${organizationId}|${state}|${askFirstTime}`;
  const [read, setRead] = useState<Read | null>(null);
  const [failure, setFailure] = useState<{ key: string; status: number | null } | null>(null);
  const [staleSince, setStaleSince] = useState<{ key: string; at: Date } | null>(null);
  // Each read is numbered; an answer older than one already shown is dropped,
  // so a slow poll cannot put back what a newer read replaced.
  const sent = useRef(0);
  const shown = useRef(0);
  const keyNow = useRef(key);
  keyNow.current = key;

  const readNow = useCallback(async () => {
    if (organizationId === null) return;
    const number = ++sent.current;
    const forKey = key;
    try {
      const bids = await listTenders(organizationId, state);
      const firstTime =
        askFirstTime && bids.length === 0
          ? (await listTenders(organizationId, "all")).length === 0
          : false;
      if (forKey !== keyNow.current || number < shown.current) return;
      shown.current = number;
      setRead({ key: forKey, bids, firstTime });
      setFailure(null);
      setStaleSince(null);
    } catch (err) {
      // A failure older than the list shown says nothing about that list.
      if (forKey !== keyNow.current || number < shown.current) return;
      const status = err instanceof ApiError ? err.status : null;
      setFailure({ key: forKey, status });
      setStaleSince({ key: forKey, at: new Date() });
    }
  }, [organizationId, state, askFirstTime, key]);

  // A new organisation or chip: what is on screen belongs to the old one.
  useEffect(() => {
    void readNow();
  }, [readNow]);

  const current = read?.key === key ? read : null;
  const bids = current?.bids ?? null;
  const active = bids?.some(isUnfinished) ?? false;
  const fingerprint = useMemo(() => fingerprintOf(bids), [bids]);
  const poll = useBoundedPoll(readNow, active, fingerprint);

  const lastQuiet = useRef(0);
  useEffect(() => {
    function quietly() {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastQuiet.current < QUIET_READ_FLOOR_MS) return;
      lastQuiet.current = Date.now();
      void readNow();
    }
    window.addEventListener("focus", quietly);
    document.addEventListener("visibilitychange", quietly);
    return () => {
      window.removeEventListener("focus", quietly);
      document.removeEventListener("visibilitychange", quietly);
    };
  }, [readNow]);

  const failedFirst = current === null && failure?.key === key ? { status: failure.status } : null;
  return {
    bids,
    firstTime: current?.firstTime ?? false,
    failed: failedFirst,
    staleSince: current !== null && staleSince?.key === key ? staleSince.at : null,
    stopped: poll.stopped,
    checkAgain: poll.checkAgain,
  };
}
