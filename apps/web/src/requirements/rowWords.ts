import type {
  RequirementLastReview,
  RequirementNeedsLook,
  RequirementResponse,
  SourceLocation,
  SourceMarkReason,
} from "../api/client";
import { placeInFile } from "../documents/sourceWords";
import type { PillTone } from "../components/ui/Pill";
import type { Rich } from "../bid/wordParts";
import { formatWhen } from "../format/date";
import type { DateView } from "../format/date";
import { countWord } from "../home/homeWords";

// One requirement in the list, in words: its group, where it came from, how it
// stands and what can be done with it. RequirementRow.tsx draws what is said
// here and works nothing out.
//
// What needs a look is the api's answer (needs_look), in one place for every
// screen. Nothing here goes back to the fields behind it.

// ------------------------------------------------------------ which rows

export const isLive = (one: RequirementResponse) => one.rejected_at === null;

export const needsLook = (one: RequirementResponse) => isLive(one) && one.needs_look != null;

// It needs a look because of what became of its file, not because of what
// TenderOS found on its page.
export const isMarked = (one: RequirementResponse) =>
  isLive(one) && one.needs_look === "source_changed";

// ------------------------------------------------------------ groups

// In this order. "other" is last, with any the page does not know.
const GROUPS = [
  ["eligibility", "Who may bid"],
  ["experience", "What you have done before"],
  ["technical", "The work itself"],
  ["staffing", "Your people"],
  ["commercial", "Money"],
  ["legal", "Legal"],
  ["security", "Security"],
  ["submission", "How to send it"],
  ["other", "Everything else"],
] as const;

export const CATEGORIES: readonly { value: string; words: string }[] = GROUPS.map(
  ([value, words]) => ({ value, words }),
);

export const groupOf = (category: string): string =>
  GROUPS.some(([value]) => value === category) ? category : "other";

export const groupName = (category: string): string =>
  GROUPS.find(([value]) => value === groupOf(category))![1];

export const groupRank = (category: string): number =>
  GROUPS.findIndex(([value]) => value === groupOf(category));

// ------------------------------------------------------------ places

const LONGEST_SHORT_NAME = 24;

// "Annexure_A_technical.pdf" is "Annexure A", "Corrigendum_1.pdf" is
// "Corrigendum 1". The api has the file's name only. A name that does not start
// this way is said whole: a guess at it could be of another file.
export function shortName(filename: string): string {
  const words = filename.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[\s_-]+/g, " ");
  const found =
    /^(annexure|appendix|corrigendum|addendum|amendment|schedule|volume|part)( no\.?)? ([a-z]|\d{1,3}|[ivx]{1,4})\b/i.exec(
      words,
    );
  if (found === null || found[0].length > LONGEST_SHORT_NAME) return filename;
  const [, kind, , which] = found;
  return `${kind[0].toUpperCase()}${kind.slice(1).toLowerCase()} ${which.toUpperCase()}`;
}

// The tender itself is not named: nearly every row is from it.
const isTheTender = (place: SourceLocation) => place.document_kind === "rfp";

// "p. 17", "Annexure A, p. 4", "Annexure B, Form 2 › Declaration".
export function placeWords(place: SourceLocation): string {
  const where =
    place.page_num !== null ? `p. ${place.page_num}` : placeInFile({ ...place, page_count: null });
  if (isTheTender(place) && where !== null) return where;
  return [shortName(place.document_filename), where].filter(Boolean).join(", ");
}

export function whereWords(one: RequirementResponse): string | null {
  const [first, ...others] = one.citations ?? [];
  if (first === undefined) return null;
  const more = others.length === 0 ? "" : ` and ${countWord(others.length)} more`;
  return `${placeWords(first)}${more}`;
}

// ------------------------------------------------------------ the row

// What the page is to this person now. "reading": a run is reading the tender,
// and until it has, nothing of a requirement's state is known. "kept": the bid
// is signed off or closed, and its list can only be read.
export type RowMode = "change" | "look" | "reading" | "kept";

export type CheckNow = "queued" | "running";

export interface RowState {
  words: string;
  // Null: said in plain words, with no pill.
  tone: PillTone | null;
  // Its dot says TenderOS is at work.
  working?: true;
  // Lighter than "Mandatory" is.
  light?: true;
  // It says what somebody did ("Confirmed by you"), and the open row says it
  // again with the day.
  did?: true;
}

const kindState = (mandatory: boolean): RowState => ({
  words: kindWord(mandatory),
  tone: null,
  ...(!mandatory && { light: true }),
});

const NEEDS: Readonly<Record<RequirementNeedsLook, RowState>> = {
  not_on_page: { words: "Does not match", tone: "alarm" },
  did_not_match: { words: "Does not match", tone: "alarm" },
  not_mandatory_on_page: { words: "May be optional", tone: "slate" },
  not_checked: { words: "Not checked", tone: "slate" },
  source_changed: { words: "Look again", tone: "slate" },
};

export const kindWord = (mandatory: boolean) => (mandatory ? "Mandatory" : "Optional");

const DONE: Readonly<Record<RequirementLastReview["what"], string>> = {
  confirmed: "Confirmed",
  changed: "Changed",
  joined: "Joined",
  split: "Split",
  set_aside: "Set aside",
  brought_back: "Brought back",
};

// "Confirmed by you", "Changed by Vikram Menon", "Confirmed" when that person
// has no account any more.
export function doneWords(review: RequirementLastReview, myId: string | null): string {
  const did = DONE[review.what];
  if (review.user_id === myId) return `${did} by you`;
  return review.display_name === null ? did : `${did} by ${review.display_name}`;
}

const NO_ANSWER: RowState = { words: "No compliance answer", tone: "slate" };

export function rowState(
  one: RequirementResponse,
  mode: RowMode,
  myId: string | null,
  // `checking`: its check against its page. `unanswered`: compliance was checked
  // without it (hasNoAnswer), which cannot be found in a long list otherwise.
  {
    checking = null,
    unanswered = false,
  }: { checking?: CheckNow | null; unanswered?: boolean } = {},
): RowState {
  if (!isLive(one)) return { words: "Set aside", tone: null };
  if (mode === "reading") return kindState(one.mandatory);
  if (checking !== null) return { words: "Checking", tone: "slate", working: true };
  // On a bid that is signed off or closed nobody can look any more, so no pill
  // asks for it. The open row still says what is so.
  if (one.needs_look != null && mode !== "kept") return NEEDS[one.needs_look];
  if (unanswered) return NO_ANSWER;
  if (one.last_review != null) {
    return {
      words: doneWords(one.last_review, myId),
      tone: null,
      ...(one.needs_look == null && { did: true }),
    };
  }
  return kindState(one.mandatory);
}

export interface RowMeta {
  // "p. 17 · EXP-002", and "Mandatory" when the state says something else.
  words: string;
  // The state, where the row is too narrow to have it at its end.
  narrow: string | null;
}

export function rowMeta(one: RequirementResponse, state: RowState): RowMeta {
  const kind = kindWord(one.mandatory);
  const parts = [whereWords(one), one.display_code];
  const plainKind = state.tone === null && (state.words === kind || !isLive(one));
  // What was done stands in the state's place, or that it has no answer, so the
  // kind moves here. A row that needs a look says why, and its kind is in the
  // form.
  if (!plainKind && (state.tone === null || state === NO_ANSWER)) parts.push(kind);
  return {
    words: parts.filter(Boolean).join(" · "),
    narrow: plainKind ? state.words : null,
  };
}

// ------------------------------------------------------------ the open row

const MARKED: Readonly<Record<SourceMarkReason, { fact: string; ask: string }>> = {
  replaced: { fact: "Its file was replaced.", ask: "Does it still hold in the new version?" },
  not_a_source: {
    fact: "Its file is not read for requirements any more.",
    ask: "Does it still hold?",
  },
  text_gone: { fact: "The text it came from is gone from its file.", ask: "Does it still hold?" },
};
const CHANGED = { fact: "What it came from has changed.", ask: "Does it still hold?" };

// What being set aside means, for one and for several.
export const nothingChecked = (count: number) =>
  `TenderOS checks nothing against ${count === 1 ? "this" : "these"}.`;

// The sentence under the open row, or null when there is nothing to say. To a
// person who may not change it, the facts and no request.
export function openWords(
  one: RequirementResponse,
  mode: RowMode,
  myId: string | null,
  // The model's own words about its last check; it may quote the page, so it is
  // null for a role that does not read the page as written, and for older rows.
  reasoning: string | null,
  // `underAside`: it stands under the heading that says it already
  // (RequirementList.tsx).
  { underAside = false, view = {} }: { underAside?: boolean; view?: DateView } = {},
): Rich | null {
  if (!isLive(one)) {
    const { last_review: last } = one;
    const by =
      last?.what === "set_aside"
        ? `${doneWords(last, myId)} ${formatWhen(last.at, "day", view)}.`
        : "";
    const says = [by, underAside ? "" : nothingChecked(1)].filter(Boolean).join(" ");
    return says === "" ? null : [says];
  }
  if (mode === "reading") return null;
  const asked = mode === "change";
  const because = reasoning?.trim() ? [` ${reasoning.trim()}`] : [];
  switch (one.needs_look ?? null) {
    case "not_on_page":
      return [{ b: "The page says something else." }, ...because];
    case "not_mandatory_on_page":
      return [{ b: "The page does not say you must." }, ...because];
    case "did_not_match":
      return [
        { b: "TenderOS could not match it to its page." },
        ...(asked ? [" Read it against the page, or have TenderOS check it again."] : []),
      ];
    case "not_checked":
      return [
        { b: "TenderOS could not check this one." },
        ...(asked ? [" Read it against the page yourself, or have TenderOS try again."] : []),
      ];
    case "source_changed": {
      const { fact, ask } = one.source_mark_reason ? MARKED[one.source_mark_reason] : CHANGED;
      return [{ b: fact }, ...(asked ? [` ${ask}`] : [])];
    }
  }
  if (one.last_review == null) return null;
  return [`${doneWords(one.last_review, myId)} ${formatWhen(one.last_review.at, "day", view)}.`];
}

// In place of that sentence, while a check a person asked for is going.
export function checkingWords(now: CheckNow, of: "page" | "compliance"): Rich {
  if (now === "queued") return [{ b: "This check is waiting its turn." }];
  return [
    {
      b:
        of === "page"
          ? "TenderOS is checking it against its page."
          : "TenderOS is checking its compliance.",
    },
  ];
}

// Set aside while the run checked compliance and brought back since, so nothing
// checks it by itself. Asked only once that step has been, and will not come
// again by itself (pageMoment.ts, complianceIsChecked): before it the run checks
// every requirement, and while it works half of the rows have no answer yet.
export const hasNoAnswer = (one: RequirementResponse) =>
  isLive(one) && one.compliance_checked === false;

// `who`: those who may ask for the check, from the role table, for a person who
// may not.
export const noAnswerWords = (who: string | null): Rich => [
  { b: "It has no compliance answer yet." },
  who === null ? "" : ` ${who} can have it checked.`,
];

// ------------------------------------------------------------ its buttons

export type RowAct =
  // Both open the form.
  | "correct"
  | "change"
  // It is right, it is mandatory, it still holds: one answer to the api.
  | "confirm"
  | "optional"
  | "check"
  | "aside"
  | "restore"
  // Each opens a form of its own.
  | "split"
  | "join"
  // TenderOS checks it against the company's own library.
  | "compliance";

export interface RowButton {
  act: RowAct;
  words: string;
  look: "primary" | "secondary" | "text";
}

const button = (act: RowAct, words: string, look: RowButton["look"] = "text"): RowButton => ({
  act,
  words,
  look,
});

const RIGHT = "It is right as it is";
const ASIDE = button("aside", "Set it aside");
const CHECK = button("check", "Check it again");
const COMPLIANCE = button("compliance", "Check its compliance", "secondary");
const SHAPES = { split: button("split", "Split it"), join: button("join", "Join it") } as const;

// All of a row's buttons, the first the one it is most likely about. One list,
// so another action is added in one place.
export function rowButtons(
  one: RequirementResponse,
  mode: RowMode,
  {
    checking = null,
    shapes = [],
    asksCompliance = false,
  }: {
    checking?: CheckNow | null;
    // What can be made of it now: "join" only where there is another to join it
    // with. Nothing of one that needs a look: that is settled first.
    shapes?: readonly (keyof typeof SHAPES)[];
    // It has no compliance answer, and this person may ask for one: an approver
    // too, who can change nothing here.
    asksCompliance?: boolean;
  } = {},
): RowButton[] {
  const buttons = changeButtons(
    one,
    mode,
    checking,
    shapes.map((shape) => SHAPES[shape]),
  );
  if (!asksCompliance) return buttons;
  // Before "Change it", or before the last where there is none.
  const change = buttons.findIndex(({ act }) => act === "change");
  const at = change === -1 ? Math.max(buttons.length - 1, 0) : change;
  return [...buttons.slice(0, at), COMPLIANCE, ...buttons.slice(at)];
}

function changeButtons(
  one: RequirementResponse,
  mode: RowMode,
  checking: CheckNow | null,
  shapes: readonly RowButton[],
): RowButton[] {
  if (mode !== "change" || checking !== null) return [];
  if (!isLive(one)) return [button("restore", "Bring it back", "secondary")];
  switch (one.needs_look ?? null) {
    case "not_on_page":
      return [
        button("correct", "Correct it", "primary"),
        button("confirm", RIGHT, "secondary"),
        ASIDE,
      ];
    case "did_not_match":
      return [
        button("correct", "Correct it", "primary"),
        button("confirm", RIGHT, "secondary"),
        CHECK,
        ASIDE,
      ];
    case "not_mandatory_on_page":
      return [
        button("optional", "Make it optional", "primary"),
        button("confirm", "It is mandatory", "secondary"),
        button("change", "Change it"),
      ];
    case "not_checked":
      return [
        button("confirm", RIGHT, "primary"),
        { ...CHECK, look: "secondary" },
        button("change", "Change it"),
        ASIDE,
      ];
    case "source_changed":
      return [
        button("confirm", "It still holds", "primary"),
        button("change", "Change it", "secondary"),
        ASIDE,
      ];
  }
  // Somebody has looked already, and a second person's yes is not recorded: the
  // page would say that it was.
  return one.last_review == null
    ? [button("change", "Change it", "secondary"), button("confirm", RIGHT), ...shapes, ASIDE]
    : [button("change", "Change it", "secondary"), ...shapes, ASIDE];
}
