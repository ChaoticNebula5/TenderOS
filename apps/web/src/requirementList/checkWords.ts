import {
  ApiError,
  COMPLIANCE_STEP_RUNNING,
  COST_CHECK_PENDING,
  MANUAL_ANALYSIS_LIMIT_REACHED,
  REQUIREMENT_SET_ASIDE,
  apiErrorCode,
} from "../api/client";

// A check that a person asked TenderOS for: which kinds there are, how one
// stands, and why one was not begun. useChecks.ts asks and follows. What a
// finished check found is each page's to say (requirements/followWords.ts),
// because each shows something else of it.

export type CheckKind = "requirement_check" | "compliance_check";

export type CheckNow = "queued" | "running";

// What came of one, once it has ended.
export interface CheckEnd {
  words: string;
  failed: boolean;
}

// What the page has to read, because the refusal says it is behind.
export type Behind = "one" | "list" | "bid" | "roles" | null;

export interface Refusal {
  words: string;
  // "The bid's page has it."
  toBid?: true;
  behind: Behind;
}

export const BUSY = "TenderOS is busy. Try again in a minute.";

const BRING_BACK: Refusal = {
  words: "Somebody set this one aside. Bring it back first.",
  behind: "one",
};

export function checkRefused(err: unknown, kind: CheckKind, setAside = BRING_BACK): Refusal {
  switch (apiErrorCode(err)) {
    case REQUIREMENT_SET_ASIDE:
      return setAside;
    case "BID_CLOSED":
      return { words: "This bid is closed now, so nothing can be checked.", behind: "bid" };
    case COST_CHECK_PENDING:
      return { words: "This bid is waiting for a cost check.", toBid: true, behind: null };
    case COMPLIANCE_STEP_RUNNING:
      return {
        words:
          "TenderOS is checking compliance for this bid now. Try again when that has finished.",
        behind: "bid",
      };
    // The limit is of any 24 hours, so no day is said.
    case MANUAL_ANALYSIS_LIMIT_REACHED:
      return {
        words:
          kind === "requirement_check"
            ? "This bid has had all the checks it may have in 24 hours. Try again later, or read it against the page yourself."
            : "This bid has had all the checks it may have in 24 hours. Try again later.",
        behind: null,
      };
  }
  const status = err instanceof ApiError ? err.status : null;
  if (status === null) {
    return { words: "TenderOS could not be reached. Try again.", behind: null };
  }
  if (status === 403) {
    return { words: "Your role cannot ask for this check any more.", behind: "roles" };
  }
  if (status === 404) {
    return { words: "This requirement is not on the bid any more.", behind: "list" };
  }
  if (status === 429) return { words: BUSY, behind: null };
  return { words: "TenderOS could not start the check. Try again.", behind: null };
}
