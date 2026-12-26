import { ApiError, getTender, updateTender } from "../api/client";
import type { BidListItemResponse } from "../api/client";
import type { BidForm } from "../bidform/bidForm";
import { bodyOf, settle, warningFor } from "./bidChanges";
import type { Settled, Typed, Warning } from "./bidChanges";
import { isGone } from "./bidReader";

// Saving a bid's details, step by step (routes/BidEdit.tsx):
//
// 1. read the bid again, because the api has no version check: the last write
//    wins, and a colleague's change would be lost without a word;
// 2. stop when somebody else changed a detail this person is changing, or when
//    the save would now do something the form did not say. The form then shows
//    both values, or the warning, or all of it, and a second press saves;
// 3. send only what changed.
//
// Someone saving between 1 and 3, a fraction of a second, is still written
// over (KNOWN_LIMITATIONS.md). The words for each ending are in editWords.ts.

export type SaveTrouble =
  // The first read failed: nothing was sent.
  | { at: "read"; status: number | null; retryAfter: number | null }
  // The save itself was refused.
  | { at: "save"; status: number; retryAfter: number | null; error: ApiError }
  // The save had no answer, and the bid does not show it: it may still arrive.
  | { at: "unknown" }
  | { at: "gone" };

export type SaveEnd =
  // `warning`: what the save did, for the bid as it was read just before.
  | { kind: "saved"; warning: Warning | null }
  // Somebody else changed the same detail, or the save would do something the
  // form did not say (`warns`), or both. Nothing was sent.
  | { kind: "moved"; latest: BidListItemResponse; settled: Settled; warns: boolean }
  // `latest` is null when the bid could not be read.
  | {
      kind: "failed";
      trouble: SaveTrouble;
      latest: BidListItemResponse | null;
      settled: Settled | null;
    };

// What the form was showing when Save was pressed.
export interface Shown {
  warning: Warning | null;
  myId: string | null;
  // The warning of a save that had no answer. When the bid turns out to hold
  // that save, it is what the save did.
  unanswered: Warning | null;
}

export interface SaveParts {
  getTender: typeof getTender;
  updateTender: typeof updateTender;
}

const REAL_PARTS: SaveParts = { getTender, updateTender };

// Whether a warning says something the one on screen did not. "May have to run
// again" covers "has to run again": the check only finished meanwhile.
function isNews(warning: Warning | null, shown: Warning | null): boolean {
  if (warning === null || warning.kind === shown?.kind) return false;
  return !(warning.kind === "check_again" && shown?.kind === "check_running");
}

export async function saveDetails(
  opened: BidListItemResponse,
  form: BidForm,
  typed: Typed,
  shown: Shown,
  parts: SaveParts = REAL_PARTS,
): Promise<SaveEnd> {
  let latest: BidListItemResponse;
  try {
    latest = await parts.getTender(opened.id);
  } catch (err) {
    const trouble: SaveTrouble = isGone(err)
      ? { at: "gone" }
      : {
          at: "read",
          status: err instanceof ApiError ? err.status : null,
          retryAfter: err instanceof ApiError ? err.retryAfterSeconds : null,
        };
    return { kind: "failed", trouble, latest: null, settled: null };
  }

  const settled = settle(opened, form, typed, latest);
  // The bid holds the same changes already: somebody else made them, or an
  // earlier save arrived after all.
  if (settled.changes.length === 0) return { kind: "saved", warning: shown.unanswered };
  const warning = warningFor(latest, settled.changes, shown.myId);
  const warns = isNews(warning, shown.warning);
  if (settled.conflicts.length > 0 || warns) return { kind: "moved", latest, settled, warns };

  try {
    await parts.updateTender(opened.id, bodyOf(settled.changes));
    return { kind: "saved", warning };
  } catch (err) {
    if (err instanceof ApiError) {
      const trouble: SaveTrouble = isGone(err)
        ? { at: "gone" }
        : { at: "save", status: err.status, retryAfter: err.retryAfterSeconds, error: err };
      return { kind: "failed", trouble, latest, settled };
    }
  }

  // No answer: it may have been saved. The bid itself says, when it can be read.
  try {
    const now = await parts.getTender(opened.id);
    if (settle(latest, form, typed, now).changes.length === 0) return { kind: "saved", warning };
  } catch {
    // Still not known, which is what is said.
  }
  return { kind: "failed", trouble: { at: "unknown" }, latest, settled };
}
