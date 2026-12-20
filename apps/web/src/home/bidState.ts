import type { BidListItemResponse, PermissionAction } from "../api/client";
import type { Phase } from "../components/ui/PhaseBar";
import { isActiveRunStatus } from "../status/runStatuses";

// Where a bid is and whose move it is, for its row on Home and Bids and for
// its card under "Needs you". One function, so the two screens cannot
// disagree, and every case has a test (bidState.test.ts). The words are in
// homeWords.ts; this file decides only which case a bid is in.
//
// The first case that matches wins, in this order. A bid is a card exactly
// when the person can do the thing the card asks, and the row's "Needs you"
// pill is on exactly those bids.

export type Holder =
  // A person marked it submitted, won, lost or withdrawn.
  | "closed"
  | "signed_off"
  // A review is open. `card` says whether this person can decide it.
  | "review"
  // A run is queued or running, or waiting with no review open yet.
  | "working"
  | "failed"
  | "stopped"
  | "cancelled"
  // A review asked for changes and ended the run (runs before PR 60).
  | "sent_back"
  // No run yet: what the documents say.
  | "no_documents"
  | "file_failed"
  | "preparing"
  | "files_in"
  // A finished run with no outcome the list knows. Not expected; shown
  // plainly rather than guessed at.
  | "other";

export type CardKind = "review" | "add_documents" | "fix_file" | "start_run";

export interface BidState {
  holder: Holder;
  // The card this person sees, or null when the bid needs nothing of them.
  card: CardKind | null;
  // The three phases, for the phase bar.
  phases: Phase[];
}

// What the person may do in the organisation shown (useCan's list).
export type Actions = ReadonlySet<PermissionAction>;

function holderOf(bid: BidListItemResponse): Holder {
  if (bid.status !== "created") return "closed";
  if (bid.outcome?.kind === "signed_off") return "signed_off";
  if (bid.open_gate !== null) return "review";
  if (bid.run !== null && isActiveRunStatus(bid.run.status)) return "working";
  switch (bid.outcome?.kind) {
    case "failed":
      return "failed";
    case "stopped":
      return "stopped";
    case "cancelled":
      return "cancelled";
    case "changes_requested":
      return "sent_back";
  }
  if (bid.run !== null) return "other";
  const { total, parsed, failed } = bid.documents;
  if (total === 0) return "no_documents";
  if (failed > 0) return "file_failed";
  if (parsed < total) return "preparing";
  return "files_in";
}

function cardOf(bid: BidListItemResponse, holder: Holder, can: Actions): CardKind | null {
  switch (holder) {
    case "review":
      return bid.open_gate?.can_decide === true ? "review" : null;
    case "no_documents":
      return can.has("upload_client_docs") ? "add_documents" : null;
    case "file_failed":
      return can.has("upload_client_docs") ? "fix_file" : null;
    case "files_in":
      return can.has("create_bid") ? "start_run" : null;
    default:
      return null;
  }
}

// Done up to the bid's phase, then the phase itself as now, failed or later,
// then later. A closed bid shows how far its run got: all done only when it
// was signed off, and nothing as now, since nothing moves on a closed bid.
function phasesOf(bid: BidListItemResponse, holder: Holder): Phase[] {
  const signedOff = holder === "signed_off" || bid.outcome?.kind === "signed_off";
  if (signedOff) return ["done", "done", "done"];
  if (bid.run === null) return ["later", "later", "later"];
  const ended = holder === "closed" ? closedHow(bid) : holder;
  const here: Phase =
    ended === "failed" || ended === "stopped" || ended === "sent_back"
      ? "failed"
      : ended === "cancelled" || ended === "other" || holder === "closed"
        ? "later"
        : "now";
  return [1, 2, 3].map((n) =>
    n < bid.phase.number ? "done" : n === bid.phase.number ? here : "later",
  );
}

// How a closed bid's run ended, read the way an open bid's holder is.
function closedHow(bid: BidListItemResponse): Holder {
  switch (bid.outcome?.kind) {
    case "failed":
      return "failed";
    case "stopped":
      return "stopped";
    case "changes_requested":
      return "sent_back";
    default:
      return "other";
  }
}

export function bidState(bid: BidListItemResponse, can: Actions): BidState {
  const holder = holderOf(bid);
  return { holder, card: cardOf(bid, holder, can), phases: phasesOf(bid, holder) };
}

// Something on the bid is still moving, so the page reads the list again.
export function isUnfinished(bid: BidListItemResponse): boolean {
  const holder = holderOf(bid);
  return holder === "working" || holder === "review" || holder === "preparing";
}
