import type {
  BidListItemResponse,
  ReadinessBlocker,
  ReadinessCounts,
  ReadinessReportResponse,
} from "../api/client";

// What the Bid page knows about an open sign-off: whether anything blocks it.
//
// The review's own summary is from when it opened, and the bid may have
// changed since. The api's readiness report says which version of the bid it
// is about, so it counts only while that is the bid's version. Every place on
// the page that speaks of the sign-off's blockers or counts (the large line,
// the sentence, "Start with this one", the start-to-finish line, the rows
// beside a review that is somebody else's) takes this one answer, so no two
// can disagree. useSignOffReport.ts reads the report.

export type SignOffNow =
  // Not read yet: the page has its loading lines, and nothing is said.
  | { kind: "reading" }
  // A report about the bid as it is. `mayBeOld`: reading it again failed.
  | {
      kind: "current";
      blockers: readonly ReadinessBlocker[];
      counts: ReadinessCounts;
      mayBeOld: boolean;
    }
  // The bid has changed since the last report. What blocks it is not known.
  // `checked`: a complete final check has seen the bid as it is now, which the
  // report says at each answer, whatever version it is about itself.
  | { kind: "changed"; checked: boolean }
  // No report to go by: what blocked it when it opened, and said as that.
  // `failed`: the read failed; otherwise there is no report.
  | { kind: "opened"; blocked: number; failed: boolean };

export interface SignOffRead {
  // The newest report; null when there is none, and before one is read.
  report: ReadinessReportResponse | null;
  failed: boolean;
  // What the last read that ended was made for (signOffShows).
  endedFor: string | null;
}

// The open sign-off and the version of the bid it stands on: another value is
// a reason to read the report again. Null when no sign-off is open.
export function signOffShows({ open_gate, state_version }: BidListItemResponse): string | null {
  return open_gate?.gate_type === "final_readiness"
    ? `${open_gate.gate_id} ${state_version}`
    : null;
}

// The report is about a newer bid than the one the page has read: that read is
// behind, and "the bid has changed" would be the wrong way round.
export const isAhead = (bid: BidListItemResponse, { report }: SignOffRead) =>
  report !== null && report.tender_state_version > bid.state_version;

// Whether the page can show this bid: nothing is said of a sign-off before its
// report has been read, or that read has failed.
export function signOffRead(bid: BidListItemResponse, read: SignOffRead): boolean {
  const shows = signOffShows(bid);
  return shows === null || (read.endedFor === shows && !isAhead(bid, read));
}

export function signOffNow(bid: BidListItemResponse, read: SignOffRead): SignOffNow | null {
  const gate = bid.open_gate;
  if (gate?.gate_type !== "final_readiness") return null;
  const { report, failed } = read;
  if (report !== null && report.tender_state_version === bid.state_version) {
    return {
      kind: "current",
      blockers: report.ready ? [] : report.blockers,
      counts: report.counts,
      mayBeOld: failed,
    };
  }
  if (report !== null && !failed) return { kind: "changed", checked: report.final_check_current };
  return { kind: "opened", blocked: gate.summary.ready ? 0 : gate.summary.blocker_count, failed };
}

// The page says that no complete final check has seen the bid as it is. A
// colleague's check moves neither the review nor the bid's version, so nothing
// else would tell a page left open that one has ended.
export const waitsForCheck = (now: SignOffNow | null) => now?.kind === "changed" && !now.checked;
