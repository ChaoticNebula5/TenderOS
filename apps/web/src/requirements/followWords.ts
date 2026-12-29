import {
  ApiError,
  COMPLIANCE_STEP_RUNNING,
  COST_CHECK_PENDING,
  MANUAL_ANALYSIS_LIMIT_REACHED,
  REQUIREMENT_GONE,
  REQUIREMENT_SET_ASIDE,
  apiErrorCode,
} from "../api/client";
import type { OperationResponse, RequirementResponse } from "../api/client";
import type { Rich } from "../bid/wordParts";
import { stillNeed } from "./titleWords";

// What a change of one requirement leads to, in words: what it will do, said
// before it is saved; what came of it, said once afterwards; and why it did not
// go through. rowWords.ts says how a requirement stands, this file what happens
// to it.

// ------------------------------------------------------------ the wording

const CURLY: Readonly<Record<string, string>> = { "‘": "'", "’": "'", "“": '"', "”": '"' };

// A copy of the api's rule (requirement_service.py, _comparable): spaces,
// capitals, the shape of a quotation mark and one full stop at the very end do
// not count, and every other character does. followWords.test.ts holds the
// pairs of the api's own test. Upper case first: "ß" and "SS" are one word to
// the api, and lower case alone would keep them apart.
const comparable = (text: string): string =>
  text
    .normalize("NFKC")
    .toUpperCase()
    .toLowerCase()
    .replace(/[‘’“”]/g, (mark) => CURLY[mark])
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.$/, "")
    .trimEnd();

export const saysTheSame = (before: string, after: string): boolean =>
  comparable(before) === comparable(after);

// ------------------------------------------------------------ before saving

export const NO_LONGER_BLOCKS: Rich = [
  { b: "Having no answer, or a Not met one, no longer blocks the sign-off." },
];

// What saving this does to the compliance answer the requirement already has.
// Nothing is said of one that has none.
export function whatFollows(
  one: RequirementResponse,
  typed: { requirement_text: string; mandatory: boolean },
): Rich[] {
  if (one.compliance_checked !== true) return [];
  const follows: Rich[] = [];
  if (!saysTheSame(one.requirement_text, typed.requirement_text)) {
    follows.push([
      { b: "Its compliance answer is asked again." },
      " It was given for the old wording, so somebody confirms it once more.",
    ]);
  }
  if (one.mandatory && !typed.mandatory) follows.push(NO_LONGER_BLOCKS);
  if (!one.mandatory && typed.mandatory) {
    follows.push([
      { b: "It can block the sign-off from now on," },
      " if its answer is open or Not met.",
    ]);
  }
  return follows;
}

// ------------------------------------------------------------ after it

const left = (count: number | null) =>
  count === null ? "" : count === 0 ? " Nothing is left to look at." : ` ${stillNeed(count)}`;

export type Did = "confirmed" | "saved" | "optional" | "aside" | "restored";

// Read out once. `look` is how many still need one, this one included; null
// while a run reads the tender, when nobody knows.
export function didWords(did: Did, one: RequirementResponse, look: number | null): string {
  switch (did) {
    case "confirmed":
      return `Confirmed.${left(look)}`;
    case "saved":
      return `Saved.${left(look)}`;
    case "optional":
      return `${one.display_code} is optional now.${left(look)}`;
    case "aside":
      return `${one.display_code} is set aside.${left(look)}`;
    case "restored":
      return `${one.display_code} is back.${look !== null && one.needs_look != null ? " It needs a look." : ""}`;
  }
}

// ------------------------------------------------------------ a colleague's change

export const READ_AGAIN = "Read it again before you decide.";

// Who was here first, and what they did. `writing`: this person had the form
// open. A mark on the source is not a person's doing: its file was replaced, or
// is not read any more. Nor is a new answer from TenderOS's own check. `code`:
// what to call it where another requirement is the open one. It is built in and
// never put in afterwards, because a name can have any word in it.
export function changedMeanwhile(
  before: RequirementResponse,
  now: RequirementResponse,
  myId: string | null,
  writing: boolean,
  code?: string,
): string {
  const when = writing ? "while you were writing." : "just now.";
  const byHand =
    before.requirement_text !== now.requirement_text ||
    before.mandatory !== now.mandatory ||
    before.category !== now.category;
  const isAside = before.rejected_at === null && now.rejected_at !== null;
  const isBack = before.rejected_at !== null && now.rejected_at === null;
  if (!byHand && !isAside && !isBack) {
    const isMarked =
      (before.source_mark_reason ?? null) !== (now.source_mark_reason ?? null) ||
      (before.source_marked_at ?? null) !== (now.source_marked_at ?? null);
    return isMarked
      ? `What ${code ?? "it"} came from changed ${when}`
      : `TenderOS has checked ${code ?? "it"} since.`;
  }
  const { last_review: last } = now;
  const did = isAside
    ? `set ${code ?? "this one"} aside`
    : isBack
      ? `brought ${code ?? "this one"} back`
      : `changed ${code ?? "this"}`;
  if (last != null && last.user_id === myId) return `You ${did} in another window.`;
  return `${last?.display_name ?? "Somebody"} ${did} ${when}`;
}

export const goneWords = (code: string) => `${code} is not on the bid any more.`;

// ------------------------------------------------------------ why it did not go through

export const NOT_SAVED = {
  none: "TenderOS did not answer, and the change is not on the bid. Try again.",
  unknown: "It is not known whether it was saved.",
} as const;

// What the page has to read, because the refusal says it is behind.
export type Behind = "one" | "list" | "bid" | "roles" | null;

export interface Refusal {
  words: string;
  // "The bid's page has it."
  toBid?: true;
  behind: Behind;
}

// It could not be read before it was sent, so nothing was.
export const unreachable: Refusal = {
  words: "TenderOS could not be reached. Nothing was saved. Try again.",
  behind: null,
};

const BUSY = "TenderOS is busy. Try again in a minute.";

const messageOf = (err: ApiError): string | null => {
  const message = (err.body as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === "string" && message !== "" ? message : null;
};

// A change that the api refused. One with no answer is not here:
// changeRequirement.ts finds out what became of it.
export function changeRefused(err: ApiError): Refusal {
  if (err.status === 403) {
    return { words: "Your role cannot change requirements any more.", behind: "roles" };
  }
  if (err.status === 404) {
    return { words: "This requirement is not on the bid any more.", behind: "list" };
  }
  if (err.status === 429) return { words: `${BUSY} Nothing was saved.`, behind: null };
  if (err.status === 422 && messageOf(err) !== null) {
    return { words: messageOf(err)!, behind: null };
  }
  return {
    words: "TenderOS could not save it. What you wrote is still here. Try again.",
    behind: null,
  };
}

export type CheckKind = "requirement_check" | "compliance_check";

// A check that was asked for and not begun.
export function checkRefused(err: unknown, kind: CheckKind): Refusal {
  switch (apiErrorCode(err)) {
    case REQUIREMENT_SET_ASIDE:
      return { words: "Somebody set this one aside. Bring it back first.", behind: "one" };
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

// ------------------------------------------------------------ a check that ended

export function checkEnded(
  operation: OperationResponse,
  // As it is after the check; null when it has gone or could not be read.
  one: RequirementResponse | null,
): { words: string; failed: boolean } {
  if (operation.status === "failed") {
    if (operation.error_code === REQUIREMENT_GONE) {
      return { words: "This requirement is not on the bid any more.", failed: true };
    }
    return {
      // Written to be shown (schemas/operations.py).
      words: operation.error_message ?? "The check did not finish. Try again.",
      failed: true,
    };
  }
  if (operation.kind === "compliance_check") {
    return {
      words:
        "TenderOS has checked it. The answer is on the Compliance page, and somebody still confirms it there.",
      failed: false,
    };
  }
  return {
    words:
      one === null
        ? "TenderOS checked it again. How it stands now could not be read."
        : one.needs_look != null
          ? "TenderOS checked it again. It still needs a look."
          : "TenderOS checked it again, and it matches its page.",
    failed: false,
  };
}
