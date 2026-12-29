import { ApiError, getRequirement, patchRequirement } from "../api/client";
import type {
  PatchRequirementRequest,
  RequirementDetailResponse,
  RequirementResponse,
} from "../api/client";
import { NOT_SAVED, changeRefused } from "./followWords";
import type { Refusal } from "./followWords";

// One change to one requirement, step by step. Every change goes through here,
// a bare "It is right as it is" too: that puts a person's name on the words, so
// they have to be the words that person read.
//
// 1. read it again, unless it was read a moment ago (`fresh`). The api has no
//    version check, so the last save wins;
// 2. stop when a colleague changed it meanwhile. Nothing is sent, and the page
//    shows theirs;
// 3. send it;
// 4. with no answer, read it once more to see whether it arrived.
//
// Two saves within the same second can still cross (KNOWN_LIMITATIONS.md).

export interface Edit {
  requirement_text?: string;
  category?: string;
  mandatory?: boolean;
}

export type Change =
  | { act: "confirm" }
  | { act: "aside" }
  | { act: "restore" }
  // Only what this person touched, so that a colleague's change to the rest
  // stays theirs.
  | { act: "edit"; fields: Edit };

export type ChangeEnd =
  | { kind: "saved"; one: RequirementDetailResponse }
  // A colleague was here. Nothing was sent.
  | { kind: "moved"; one: RequirementDetailResponse }
  | { kind: "refused"; refusal: Refusal }
  // No answer, and the requirement does not have the change.
  | { kind: "not_saved"; one: RequirementDetailResponse; words: string }
  // No answer to either.
  | { kind: "unknown"; words: string };

export interface ChangeParts {
  getRequirement: typeof getRequirement;
  patchRequirement: typeof patchRequirement;
}

const REAL_PARTS: ChangeParts = { getRequirement, patchRequirement };

// There now, and not as the screen had it.
const isNews = <T>(was: T | null | undefined, is: T | null | undefined) => is != null && is !== was;

// What a person decides by, as it was on the screen. Why it needs a look is part
// of it, and the mark on its source: a change clears both, so a warning that came
// while the page was open would go before anybody saw it. One that has gone since
// stops nothing: there is only less to look at.
export function hasMoved(shown: RequirementResponse, now: RequirementResponse): boolean {
  return (
    shown.requirement_text !== now.requirement_text ||
    shown.mandatory !== now.mandatory ||
    shown.category !== now.category ||
    (shown.rejected_at === null) !== (now.rejected_at === null) ||
    isNews(shown.needs_look, now.needs_look) ||
    isNews(shown.source_mark_reason, now.source_mark_reason) ||
    isNews(shown.source_marked_at, now.source_marked_at)
  );
}

const ACTION = { confirm: "confirm", aside: "reject", restore: "restore" } as const;

const bodyOf = (change: Change): PatchRequirementRequest =>
  change.act === "edit" ? change.fields : { action: ACTION[change.act] };

// Whether it now stands as this change would have left it.
function holds(change: Change, before: RequirementResponse, now: RequirementResponse): boolean {
  switch (change.act) {
    case "aside":
      return now.rejected_at !== null;
    case "restore":
      return now.rejected_at === null;
    case "confirm":
      return (
        now.last_review != null &&
        now.last_review.at !== before.last_review?.at &&
        now.needs_look == null
      );
    case "edit": {
      const { requirement_text, category, mandatory } = change.fields;
      return (
        (requirement_text === undefined || requirement_text === now.requirement_text) &&
        (category === undefined || category === now.category) &&
        (mandatory === undefined || mandatory === now.mandatory)
      );
    }
  }
}

export async function changeRequirement(
  shown: RequirementResponse,
  change: Change,
  fresh: boolean,
  parts: ChangeParts = REAL_PARTS,
): Promise<ChangeEnd> {
  let before = shown;
  if (!fresh) {
    try {
      const now = await parts.getRequirement(shown.id);
      if (hasMoved(shown, now)) return { kind: "moved", one: now };
      before = now;
    } catch (err) {
      return {
        kind: "refused",
        refusal:
          err instanceof ApiError
            ? changeRefused(err)
            : {
                words: "TenderOS could not be reached. Nothing was saved. Try again.",
                behind: null,
              },
      };
    }
  }

  try {
    return { kind: "saved", one: await parts.patchRequirement(shown.id, bodyOf(change)) };
  } catch (err) {
    if (err instanceof ApiError) return { kind: "refused", refusal: changeRefused(err) };
  }

  // No answer: it may have arrived. The requirement itself says, when it can be
  // read.
  try {
    const now = await parts.getRequirement(shown.id);
    return holds(change, before, now)
      ? { kind: "saved", one: now }
      : { kind: "not_saved", one: now, words: NOT_SAVED.none };
  } catch {
    return { kind: "unknown", words: NOT_SAVED.unknown };
  }
}

// "Check again", after nobody could say.
export async function whatCameOf(
  shown: RequirementResponse,
  change: Change,
  parts: ChangeParts = REAL_PARTS,
): Promise<ChangeEnd> {
  try {
    const now = await parts.getRequirement(shown.id);
    return holds(change, shown, now)
      ? { kind: "saved", one: now }
      : { kind: "not_saved", one: now, words: NOT_SAVED.none };
  } catch (err) {
    return err instanceof ApiError && err.status === 404
      ? { kind: "refused", refusal: changeRefused(err) }
      : { kind: "unknown", words: NOT_SAVED.unknown };
  }
}
