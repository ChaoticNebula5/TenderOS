import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  fetchSubmissionPackFile,
  getSubmissionPack,
  presentDocumentFile,
  requestSubmissionPack,
} from "../api/client";
import type { BidListItemResponse, OperationResponse, SubmissionPackResponse } from "../api/client";
import { QUIET_READ_FLOOR_MS } from "../home/useBidList";
import { useTenderOperation } from "../hooks/useTenderOperation";
import { NOT_MADE, notDownloaded, notStarted } from "./packWords";

// The bid's submission pack on the Bid page: reading what it is, making it,
// and downloading it. Only for a person whose role may see it (`wanted`): the
// api refuses everybody else, so nothing is asked for them.
//
// It is read when the page opens on a signed-off bid, when the bid's version,
// its number or its sign-off changes, when a build ends, and when the person
// comes back to the window, at most once in ten seconds: a workbook replaced
// meanwhile moves nothing in the bid's own read, and people come back here
// from the buyer's portal. Never in a round of the page's own reads.
//
// Reading it again takes nothing away: what is shown stays until an answer
// comes, and stays when none does (`failed`, with a pack still there).

export interface BidPack {
  // Undefined until the first answer; null when the bid has no pack.
  pack: SubmissionPackResponse | null | undefined;
  failed: boolean;
  // A build is going: from the press, or found going as the page opened.
  making: boolean;
  downloading: boolean;
  // Why the last press did nothing, or the build ended without a pack.
  trouble: string | null;
  // How many builds have ended with a pack while the page was open. It moves
  // in the same step as `pack`, so the page can say one thing for both.
  made: number;
  readAgain: () => Promise<void>;
  make: () => Promise<void>;
  download: () => Promise<void>;
}

// What a pack is compared with, as far as the bid's own read says it: another
// value may have made it out of date.
export function packShows(bid: BidListItemResponse): string {
  return JSON.stringify([bid.state_version, bid.tender_number, bid.outcome?.decided_at ?? null]);
}

interface Now {
  pack: SubmissionPackResponse | null | undefined;
  failed: boolean;
  made: number;
}

const WAITING: Now = { pack: undefined, failed: false, made: 0 };

const statusOf = (err: unknown) => (err instanceof ApiError ? err.status : null);
const waitOf = (err: unknown) => (err instanceof ApiError ? err.retryAfterSeconds : null);

interface Wanted {
  // The pack is asked for: this role may see it, and the page shows it.
  read: boolean;
  // A build can be followed and started: the bid is signed off and open.
  make: boolean;
  shows: string;
  // A build ended, however it ended: the history has a new row.
  onEnded: () => void;
}

export function useBidPack(bidId: string, { read, make, shows, onEnded }: Wanted): BidPack {
  const [now, setNow] = useState(WAITING);
  // With the bid it was said about: once that has moved on, it goes.
  const [said, setSaid] = useState<{ words: string; under: string } | null>(null);
  const setTrouble = (words: string | null) =>
    setSaid(words === null ? null : { words, under: shows });
  const trouble = said !== null && said.under === shows ? said.words : null;
  const [downloading, setDownloading] = useState(false);
  // Reads are numbered, so an older answer never replaces a newer one.
  const sent = useRef(0);
  const answered = useRef(0);

  const readPack = useCallback(
    async (built: boolean) => {
      const number = ++sent.current;
      const more = built ? 1 : 0;
      try {
        const answer = await getSubmissionPack(bidId);
        const newest = number >= answered.current;
        if (newest) answered.current = number;
        // A later read has answered already: its pack stays, and the build
        // that ended still counts.
        setNow((before) => ({
          pack: newest ? answer : before.pack,
          failed: newest ? false : before.failed,
          made: before.made + more,
        }));
      } catch {
        if (number < sent.current) return;
        setNow((before) => ({ ...before, failed: true }));
      }
    },
    [bidId],
  );
  const readAgain = useCallback(() => readPack(false), [readPack]);

  const readFor = useRef<string | null>(null);
  useEffect(() => {
    if (!read || readFor.current === shows) return;
    readFor.current = shows;
    void readAgain();
  }, [read, shows, readAgain]);

  const { busy: making, start } = useTenderOperation(
    make ? bidId : undefined,
    "submission_pack",
    async (operation: OperationResponse) => {
      if (operation.status === "failed") {
        const why = operation.error_message?.trim() ?? "";
        setTrouble(why === "" ? NOT_MADE : `${NOT_MADE} ${why}`);
      } else {
        await readPack(true);
      }
      onEnded();
    },
  );

  // Coming back to the window. Not while a build is going: its end reads.
  const lastQuiet = useRef(0);
  const quiet = read && make && !making;
  useEffect(() => {
    if (!quiet) return;
    function quietly() {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastQuiet.current < QUIET_READ_FLOOR_MS) return;
      lastQuiet.current = Date.now();
      void readAgain();
    }
    window.addEventListener("focus", quietly);
    document.addEventListener("visibilitychange", quietly);
    return () => {
      window.removeEventListener("focus", quietly);
      document.removeEventListener("visibilitychange", quietly);
    };
  }, [quiet, readAgain]);

  async function makePack() {
    setTrouble(null);
    try {
      await start(() => requestSubmissionPack(bidId));
    } catch (err) {
      setTrouble(notStarted(statusOf(err), waitOf(err)));
    }
  }

  async function download() {
    setTrouble(null);
    setDownloading(true);
    try {
      presentDocumentFile(await fetchSubmissionPackFile(bidId));
    } catch (err) {
      setTrouble(notDownloaded(statusOf(err), waitOf(err)));
    } finally {
      setDownloading(false);
    }
  }

  return { ...now, making, downloading, trouble, readAgain, make: makePack, download };
}
