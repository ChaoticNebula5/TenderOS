import {
  ApiError,
  REQUIREMENT_REJECTED,
  REQUIREMENT_TEXT_CHANGED,
  apiErrorCode,
  getRequirement,
  listRequirements,
  splitRequirement as sendSplit,
} from "../api/client";
import type { RequirementResponse } from "../api/client";
import type { Refusal } from "../requirementList/checkWords";
import { hasMoved } from "./changeRequirement";
import { changeRefused, unreachable } from "./followWords";
import { SPLIT_LOST } from "./shapeWords";

// One split, step by step, as changeRequirement.ts does one change:
//
// 1. read the requirement again, unless it was read a moment ago, and stop when
//    a colleague changed it meanwhile;
// 2. send the parts with the words they were cut from. The api compares those
//    with its own and refuses when they differ;
// 3. with no answer, read the list once to see what became of it. Nothing is
//    ever sent twice without a press.

export interface Split {
  shown: RequirementResponse;
  // What each part says. The first stays in the requirement's own place.
  parts: readonly string[];
  // It was read within the last seconds.
  fresh: boolean;
  // Every requirement the page knew as the split was sent. A part is one it did
  // not know.
  known: ReadonlySet<string>;
}

export type SplitEnd =
  // The first part, then the new ones.
  | { kind: "saved"; all: readonly RequirementResponse[] }
  // A colleague was here, and nothing was split.
  | { kind: "moved"; one: RequirementResponse }
  | { kind: "refused"; refusal: Refusal }
  // No answer, and it was not split.
  | { kind: "not_saved"; one: RequirementResponse; words: string }
  // No answer to either.
  | { kind: "unknown"; words: string };

export interface SplitParts {
  getRequirement: typeof getRequirement;
  listRequirements: typeof listRequirements;
  splitRequirement: typeof sendSplit;
}

const REAL_PARTS: SplitParts = {
  getRequirement,
  listRequirements,
  splitRequirement: sendSplit,
};

const refused = (err: unknown): SplitEnd => ({
  kind: "refused",
  refusal: err instanceof ApiError ? changeRefused(err) : unreachable,
});

export async function splitRequirement(
  split: Split,
  parts: SplitParts = REAL_PARTS,
): Promise<SplitEnd> {
  const { shown } = split;
  if (!split.fresh) {
    try {
      const now = await parts.getRequirement(shown.id);
      if (hasMoved(shown, now)) return await whoWasHere(split, now, parts);
    } catch (err) {
      return refused(err);
    }
  }

  try {
    const all = await parts.splitRequirement(shown.id, {
      // As it is stored, to the last space.
      expected_text: shown.requirement_text,
      // Each part takes the group of the original, and whether it is a must.
      new_items: split.parts.map((words) => ({ requirement_text: words.trim() })),
    });
    return { kind: "saved", all };
  } catch (err) {
    if (!(err instanceof ApiError)) return whatCameOfSplit(split, parts);
    const code = apiErrorCode(err);
    if (code !== REQUIREMENT_TEXT_CHANGED && code !== REQUIREMENT_REJECTED) return refused(err);
  }

  // Somebody was here since it was read.
  try {
    return await whoWasHere(split, await parts.getRequirement(shown.id), parts);
  } catch (err) {
    return refused(err);
  }
}

// A colleague, or this same split: one that had no answer can arrive after it
// was looked for. It says the first part's words then.
async function whoWasHere(
  split: Split,
  now: RequirementResponse,
  parts: SplitParts,
): Promise<SplitEnd> {
  if (now.requirement_text === split.parts[0].trim()) {
    const end = await whatCameOfSplit(split, parts);
    if (end.kind === "saved") return end;
  }
  return { kind: "moved", one: now };
}

// After no answer, and for "Check again". It only reads.
export async function whatCameOfSplit(
  { shown, parts: words, known }: Split,
  parts: Pick<SplitParts, "listRequirements"> = REAL_PARTS,
): Promise<SplitEnd> {
  let list: readonly RequirementResponse[];
  try {
    list = await parts.listRequirements(shown.tender_id, { includeSetAside: true });
  } catch {
    return { kind: "unknown", words: SPLIT_LOST.unknown };
  }
  const now = list.find((one) => one.id === shown.id);
  if (now === undefined) return refused(new ApiError(404, null));

  const [first, ...later] = words.map((part) => part.trim());
  const isNew = new Set(list.filter((one) => !known.has(one.id)));
  const made = later.flatMap((part) => {
    const found = [...isNew].find((one) => one.requirement_text === part);
    if (found === undefined) return [];
    isNew.delete(found);
    return [found];
  });
  if (now.requirement_text === first && made.length === later.length) {
    return { kind: "saved", all: [now, ...made] };
  }
  return hasMoved(shown, now)
    ? { kind: "moved", one: now }
    : { kind: "not_saved", one: now, words: SPLIT_LOST.none };
}
