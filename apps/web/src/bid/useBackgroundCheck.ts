import { useCallback, useEffect, useRef, useState } from "react";
import { listReanalysisClaims } from "../api/client";
import type { ReanalysisClaim } from "../api/client";
import { useBoundedPoll } from "../hooks/useBoundedPoll";

// The background check after a change to the bid's knowledge: when an item is
// left out or put back, TenderOS works out what that means for the answers.
// The Bid page says so in one line while it runs, and says when one failed
// and blocks the sign-off.
//
// One read of the five newest checks once the page asks for it, then a
// bounded poll (2 seconds doubling to 30) only while one is running. The line
// is news the page can do without: a read that fails shows nothing, and the
// sign-off page still lists the blocker.
//
// The poll gives up after 15 minutes in which nothing changed, as every
// bounded poll does. The line would then say "working out" for as long as
// the tab stays open, so the hook says it stopped, and the page puts that
// with its own "stopped checking" notice and its "Check again".

export type BackgroundCheck = "running" | "failed" | null;

export interface BackgroundCheckNow {
  check: BackgroundCheck;
  // A check was still running when the poll gave up.
  stopped: boolean;
  // Reads the checks now, and watches again.
  checkAgain: () => void;
}

const NEWEST = 5;

// Running by itself, or being applied again after a person asked.
const isRunning = (claim: ReanalysisClaim) =>
  claim.status === "running" || claim.rerun_operation_id !== null;

export function checkOf(claims: readonly ReanalysisClaim[] | null): BackgroundCheck {
  if (claims === null) return null;
  if (claims.some(isRunning)) return "running";
  return claims.some((claim) => claim.blocks_readiness) ? "failed" : null;
}

// `wanted`: the bid has reached compliance and is neither signed off nor
// closed. Before that no answer exists for a change to bear on.
export function useBackgroundCheck(bidId: string, wanted: boolean): BackgroundCheckNow {
  const [claims, setClaims] = useState<readonly ReanalysisClaim[] | null>(null);
  // Reads are numbered, so an older answer never replaces a newer one.
  const sent = useRef(0);
  const shown = useRef(0);

  const read = useCallback(async () => {
    const number = ++sent.current;
    try {
      const page = await listReanalysisClaims(bidId, undefined, NEWEST);
      if (number < shown.current) return;
      shown.current = number;
      setClaims(page.claims);
    } catch {
      // Nothing is shown, and what was shown stays.
    }
  }, [bidId]);

  useEffect(() => {
    if (wanted) void read();
  }, [wanted, read]);

  const check = wanted ? checkOf(claims) : null;
  const fingerprint = JSON.stringify(
    (claims ?? []).map((claim) => [claim.id, claim.status, claim.rerun_operation_id]),
  );
  const { stopped, checkAgain } = useBoundedPoll(read, check === "running", fingerprint);
  return { check, stopped, checkAgain };
}
