import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useBoundedPoll } from "../hooks/useBoundedPoll";
import { useEventStream } from "../hooks/useEventStream";
import { QUIET_READ_FLOOR_MS } from "../home/useBidList";
import { isActiveRunStatus } from "../status/runStatuses";
import { BidReader, isWorking } from "./bidReader";
import type { BidReadsNow } from "./bidReader";

// The Bid page's reads, wired to what asks for them. bidReader.ts decides
// what a round reads and keeps rounds 5 seconds apart; this hook only says
// when to ask:
//
// - the run's event stream, while the run is going or waiting for a person
//   (one stream; the page used to open two). The stream hook says why it
//   asks, and the reader treats an opening and a message differently;
// - a bounded poll, while TenderOS is working or files are being read.
//   Progress writes no event, and files being read have no stream at all;
// - the window coming back, at most once in 10 seconds, as Home does.
//
// The stream's own failure is not shown: while it is down the poll still
// reads, so the page is up to date. A read that fails is shown (stale).

export interface BidReads extends BidReadsNow {
  // The poll stopped after 15 minutes with no change.
  stopped: boolean;
  // Reads everything again now: a person's press, or the page's own action.
  readNow: () => Promise<void>;
  // Reads the bid again at the next round the 5 second gap allows, and its
  // documents if their counts moved: for one of this tab's files arriving
  // while others still go.
  readSoon: () => Promise<void>;
}

// Files are being read and no run is going: none has started, or the last one
// has ended. Either way no stream says when a file has been read, and a start
// is held until every one is.
function filesBeingRead(now: BidReadsNow): boolean {
  const bid = now.bid;
  if (bid === null || bid.status !== "created") return false;
  if (bid.run !== null && isActiveRunStatus(bid.run.status)) return false;
  const { total, parsed, failed } = bid.documents;
  return total > 0 && parsed + failed < total;
}

export function useBidReads(tenderId: string): BidReads {
  const reader = useMemo(() => new BidReader(tenderId), [tenderId]);
  useEffect(() => {
    reader.start();
    return reader.stop;
  }, [reader]);
  const now = useSyncExternalStore(reader.subscribe, reader.getSnapshot);

  const run = now.bid?.run ?? null;
  const runId = run?.id ?? "";
  const following = run !== null && isActiveRunStatus(run.status);
  useEventStream(
    (why) => {
      // Before it connects the hook asks for a read. The page has just read
      // the bid itself, to learn there is a run to follow, so that one adds
      // nothing and is not made.
      if (why === "connecting") return Promise.resolve();
      // An opening and a message are different rounds to the reader: the
      // first opening's runs at once, and only a message's reads the tasks at
      // a review.
      return why === "open" ? reader.opened(runId) : reader.ask("message");
    },
    runId,
    following,
  );

  const working = now.bid !== null && isWorking(now.bid);
  const watching = working || filesBeingRead(now);
  // What the poll watches: a change in any of these is progress, and puts it
  // back to its first delay.
  const fingerprint = JSON.stringify([
    run?.status ?? null,
    run?.step ?? null,
    run?.extraction?.done ?? null,
    run?.extraction?.total ?? null,
    now.bid?.documents.parsed ?? null,
    now.bid?.documents.failed ?? null,
    now.bid?.documents.total ?? null,
  ]);
  const poll = useBoundedPoll(() => reader.ask("poll"), watching, fingerprint);

  const lastQuiet = useRef(0);
  useEffect(() => {
    function quietly() {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastQuiet.current < QUIET_READ_FLOOR_MS) return;
      lastQuiet.current = Date.now();
      void reader.ask("focus");
    }
    window.addEventListener("focus", quietly);
    document.addEventListener("visibilitychange", quietly);
    return () => {
      window.removeEventListener("focus", quietly);
      document.removeEventListener("visibilitychange", quietly);
    };
  }, [reader]);

  const { checkAgain } = poll;
  const readNow = useCallback(() => {
    // Puts the poll back to its first delay; its own read joins this round.
    checkAgain();
    return reader.ask("now");
  }, [reader, checkAgain]);

  // A poll's round: the bid alone, then only what its answer gives reason for.
  const readSoon = useCallback(() => reader.ask("poll"), [reader]);

  return { ...now, stopped: poll.stopped, readNow, readSoon };
}
