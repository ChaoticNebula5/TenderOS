import type {
  BidListItemResponse,
  DocumentResponse,
  RunStep,
  SubmissionItemResponse,
  WorkflowRunResponse,
} from "../../api/client";
import { isCurrent } from "./versions";

// Whether a run has taken requirements from this bid's files at least once.
// Nearly every word on the Documents page turns on it: before it a file says
// "Read", after it "In the bid" or "Not in the bid yet".
//
// The api has no field for it, so it is asked in an order, and the first yes
// ends it. A bid whose every file was replaced after its run has no file that
// is read, and is still a bid that has been read: the run's own step says so.

// A run that has got no further than this has read nothing yet.
const BEFORE_THE_READING: ReadonlySet<RunStep> = new Set(["planning", "extracting_requirements"]);

interface AnyRun {
  step?: RunStep | null;
  send_back_count?: number;
}

// An ended run keeps the step it reached. Only a review can be sent back, and
// the first review comes after the reading.
function runHasRead(run: AnyRun): boolean {
  const step = run.step ?? null;
  return (step !== null && !BEFORE_THE_READING.has(step)) || (run.send_back_count ?? 0) > 0;
}

// Null: this page's own reads cannot tell. The latest run ended before it had
// read, and an earlier one may have read files that have all been replaced
// since. The bid's runs then say (anyHasRead).
export function tenderRead(
  bid: BidListItemResponse,
  docs: readonly DocumentResponse[],
  items: readonly SubmissionItemResponse[] | null,
): boolean | null {
  if (bid.run === null) return false;
  const fileRead = docs.some(
    (doc) =>
      // An older version's state counts nothing, whatever was read from it.
      isCurrent(doc) && (doc.extraction_state === "read" || doc.extraction_state === "partly_read"),
  );
  if (fileRead || runHasRead(bid.run) || (items !== null && items.length > 0)) return true;
  return null;
}

export const anyHasRead = (runs: readonly WorkflowRunResponse[]) => runs.some(runHasRead);
