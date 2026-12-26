import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, getReadiness } from "../api/client";
import type { SignOffRead } from "./signOffNow";

// The readiness report of a bid whose sign-off is open, for the Bid page.
// signOffNow.ts says what the page may say from it.
//
// It is read when the page opens on an open sign-off, when a sign-off opens
// while the page is there, when the bid's version changes, on "Check again",
// and when the person comes back to the window: a report made on the sign-off
// page in another tab moves nothing in the bid's own read. Never in a round of
// the page's own reads, and never without an open sign-off.
//
// Reading it again takes nothing away: the last report stays until an answer
// comes, and stays when none does (`failed`).

export interface SignOffReport {
  // One object for one state of the read, so the page can hold on to it.
  read: SignOffRead;
  readAgain: () => Promise<void>;
}

const WAITING: SignOffRead = { report: null, failed: false, endedFor: null };

// A window coming back can fire both "focus" and "visibilitychange".
const ONE_RETURN_MS = 1000;

// `shows`: signOffShows of the bid as last read; null reads nothing.
export function useSignOffReport(bidId: string, shows: string | null): SignOffReport {
  const [read, setRead] = useState(WAITING);
  // The bid as the page last had it, for a read that starts now.
  const showsNow = useRef(shows);
  useEffect(() => {
    showsNow.current = shows;
  }, [shows]);
  // Reads are numbered: an answer older than the last read that ended, however
  // that one ended, changes nothing.
  const sent = useRef(0);
  const ended = useRef(0);

  const readAgain = useCallback(async () => {
    const endedFor = showsNow.current;
    if (endedFor === null) return;
    const number = ++sent.current;
    try {
      const report = await getReadiness(bidId);
      if (number < ended.current) return;
      ended.current = number;
      setRead({ report, failed: false, endedFor });
    } catch (err) {
      ended.current = Math.max(ended.current, number);
      if (number < sent.current) return;
      // 404 is an answer: no report has been made for this bid.
      if (err instanceof ApiError && err.status === 404) {
        setRead({ report: null, failed: false, endedFor });
      } else setRead((before) => ({ ...before, failed: true, endedFor }));
    }
  }, [bidId]);

  useEffect(() => {
    if (shows !== null) void readAgain();
  }, [shows, readAgain]);

  const lastReturn = useRef(0);
  const open = shows !== null;
  useEffect(() => {
    if (!open) return;
    function back() {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastReturn.current < ONE_RETURN_MS) return;
      lastReturn.current = Date.now();
      void readAgain();
    }
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [open, readAgain]);

  return { read, readAgain };
}
