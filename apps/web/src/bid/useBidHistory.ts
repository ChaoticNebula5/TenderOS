import { useCallback, useEffect, useRef, useState } from "react";
import { getBidHistory } from "../api/client";
import type { BidHistoryEntry, BidListItemResponse, TenderStatus } from "../api/client";

// The bid's newest history, for the Bid page: "Who did what" shows four
// entries of it, and a closed bid's sentence says who marked it and when from
// the rest. One request, for the api's own page of 20.
//
// It is read when the page opens, and again only when something the page shows
// has changed (`shows`, below). It is no part of the page's rounds: those run
// every five seconds while TenderOS works, and most of them change nothing a
// history would show.
//
// Reading it again takes nothing away: what is shown stays until an answer
// comes, and stays when none does, marked as one that may be out of date.

export interface BidHistoryNow {
  // Newest first. Null until the first answer.
  entries: readonly BidHistoryEntry[] | null;
  // The last read failed. With entries, they may be out of date.
  failed: boolean;
  // The bid's status when these entries were asked for. Who marked a bid won
  // is taken only from entries read since it was won.
  entriesOf: TenderStatus | null;
  // The same for the last read that ended, whether it was answered or failed:
  // a closed bid's words wait for it.
  endedOf: TenderStatus | null;
  readAgain: () => Promise<void>;
}

// What of the bid has a row in its history when it changes, as far as the
// bid's own read says it. A run's step is left out: it moves many times in a
// run, and most of the moves write no row.
export function historyShows(bid: BidListItemResponse): string {
  return JSON.stringify([
    bid.status,
    bid.run?.id ?? null,
    bid.run?.status ?? null,
    bid.open_gate?.gate_id ?? null,
    bid.outcome?.kind ?? null,
    bid.name,
    bid.client_name,
    bid.tender_number,
    bid.estimated_value,
    bid.submission_due_at,
    bid.due_time_set,
    bid.documents.total,
  ]);
}

type Now = Omit<BidHistoryNow, "readAgain">;

const WAITING: Now = { entries: null, failed: false, entriesOf: null, endedOf: null };

// `held`: this tab's files are still going in. Each one that arrives changes
// the count of documents; the read waits for the last.
export function useBidHistory(
  bidId: string,
  shows: string,
  held: boolean,
  status: TenderStatus,
): BidHistoryNow {
  const [now, setNow] = useState(WAITING);
  // The status as the page last had it, for a read that starts now.
  const statusNow = useRef(status);
  useEffect(() => {
    statusNow.current = status;
  }, [status]);
  // Reads are numbered, so an older answer never replaces a newer one.
  const sent = useRef(0);
  const answered = useRef(0);

  const readAgain = useCallback(async () => {
    const number = ++sent.current;
    const of = statusNow.current;
    try {
      const { entries } = await getBidHistory(bidId);
      if (number < answered.current) return;
      answered.current = number;
      setNow({ entries, failed: false, entriesOf: of, endedOf: of });
    } catch {
      if (number < sent.current) return;
      setNow((before) => ({ ...before, failed: true, endedOf: of }));
    }
  }, [bidId]);

  const readFor = useRef<string | null>(null);
  useEffect(() => {
    if (readFor.current === shows) return;
    if (held && readFor.current !== null) return;
    readFor.current = shows;
    void readAgain();
  }, [shows, held, readAgain]);

  return { ...now, readAgain };
}
