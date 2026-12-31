import { ApiError, MERGE_COMPLIANCE_CONFLICT, apiErrorCode } from "../api/client";
import type { RequirementResponse, SourceMarkReason } from "../api/client";
import { listed } from "../bid/wordParts";
import type { Rich } from "../bid/wordParts";
import { capital, countWord } from "../home/homeWords";
import { groupName, groupOf } from "../requirementList/groups";
import { STATUS_MAP } from "../status/statusMap";
import { goneWords, saysTheSame } from "./followWords";
import type { WhyNot } from "./joinWith";

// The words of "Split it" and "Join it": what each form asks and what it will
// do, why it cannot be sent yet, what the api refused, and what is said after.
// followWords.ts has the same for a change of one requirement, and what all
// three share.

// ------------------------------------------------------------ splitting

export const MOST_PARTS = 5;

const ORDINAL = ["first", "second", "third", "fourth", "fifth"] as const;

// "Second part"
export const partName = (at: number) => `${capital(ORDINAL[at])} part`;
// The button says "Take it away", so its name has to begin with that: a person
// who speaks to their computer says what they see.
export const takeAwayName = (at: number) => `Take it away, the ${ORDINAL[at]} part`;

// "Make two of it?"
export const splitTitle = (parts: number) => `Make ${countWord(parts)} of it?`;

// "the page it came from", or its place for a Word or an Excel file.
function whereFrom({ citations = [] }: RequirementResponse): string {
  const pages = new Set(citations.map((place) => `${place.document_id} ${place.page_num}`));
  const hasPages = citations.length > 0 && citations.every((place) => place.page_num !== null);
  if (!hasPages) return citations.length > 1 ? "places" : "place";
  return pages.size > 1 ? "pages" : "page";
}

export const splitSays = (one: RequirementResponse) =>
  `Each part becomes a requirement of its own, and keeps the ${whereFrom(one)} it came from. ` +
  "Cut each down to its own part.";

// `isChecked`: compliance has been checked on this run, so a requirement with no
// answer stands out from then on.
export function splitFollows(one: RequirementResponse, parts: number, isChecked: boolean): Rich[] {
  const follows: Rich[] = [];
  if (one.compliance_checked === true) {
    follows.push([
      { b: "The first part's compliance answer is asked again." },
      " It was given for the old wording, so somebody confirms it once more.",
    ]);
  }
  if (isChecked) {
    follows.push(
      parts === 2
        ? [
            { b: "The other part has no compliance answer yet." },
            " It can be checked once this is split.",
          ]
        : [
            { b: "The other parts have no compliance answer yet." },
            " They can be checked once this is split.",
          ],
    );
  }
  return follows;
}

// What is wrong with each part, or null. A split goes only when all are null:
// the first part must not keep the old words, or a second request for the same
// split would fit again (KNOWN_LIMITATIONS.md).
export function partProblems(
  { requirement_text: whole }: RequirementResponse,
  parts: readonly string[],
): (string | null)[] {
  return parts.map((part, at) => {
    if (part.trim() === "") return "Write what this part asks for.";
    if (saysTheSame(whole, part)) {
      return "This part still says all of it. Cut it down to its own part.";
    }
    const same = parts.slice(0, at).findIndex((before) => saysTheSame(before, part));
    return same === -1 ? null : `This says the same as the ${ORDINAL[same]} part.`;
  });
}

// ------------------------------------------------------------ joining

export const JOIN_TITLE = "Join it with which one?";
export const CHOOSE_ONE = "Choose the one to join it with.";
export const WRITE_ONE = "Write what the one requirement says.";
export const STILL_YOURS = "The words are still the ones you wrote.";

// Both sentences, for the person to make into one. When they say the same, the
// first's own, once: there is nothing left to make.
export function bothWords(one: RequirementResponse, other: RequirementResponse): string {
  const [first, second] = [one, other].map((each) => each.requirement_text.trim());
  return saysTheSame(first, second) ? first : `${first} ${second}`;
}

const ASKED_AGAIN: Rich = [
  { b: "Its compliance answer is asked again." },
  " It was given for the old wording, so somebody confirms it once more.",
];

// The api keeps one of the two answers, and does not say beforehand which. That
// one is asked again when the words are not those it was given for.
function answerFollows(
  one: RequirementResponse,
  other: RequirementResponse,
  words: string,
): Rich[] {
  const answered = [one, other].filter(({ compliance_checked: is }) => is === true);
  const differing = answered.filter((each) => !saysTheSame(each.requirement_text, words));
  if (differing.length === 0) return [];
  return differing.length === answered.length
    ? [ASKED_AGAIN]
    : [[{ b: "Its compliance answer may be asked again." }]];
}

export function joinFollows(
  one: RequirementResponse,
  other: RequirementResponse,
  words: string,
): Rich[] {
  const stays: string[] = [];
  if (one.mandatory !== other.mandatory) {
    stays.push(`It is mandatory, because ${(one.mandatory ? one : other).display_code} is.`);
  }
  if (groupOf(one.category) !== groupOf(other.category)) {
    stays.push(`It stays in ${groupName(one.category)}.`);
  }
  return [
    ...(stays.length === 0 ? [] : [[stays.join(" ")]]),
    ...answerFollows(one, other, words),
    [
      { b: "This cannot be undone." },
      ` ${other.display_code} is deleted. ${one.display_code} stays, and shows where both came from.`,
    ],
  ];
}

// "Find another": how many more fit than are shown.
export const moreMatch = (more: number) =>
  more === 1
    ? "One more matches. Type more to see it."
    : `${more} more match. Type more to see them.`;

export const NONE_MATCH = "None that can be joined matches.";

// The one that was chosen cannot be joined any more, or not yet.
export function otherWords(code: string, why: WhyNot | "gone"): string {
  switch (why) {
    case "gone":
      return `${goneWords(code)} Choose another.`;
    case "aside":
      return `${code} is set aside now. Choose another.`;
    case "look":
      return `${code} needs a look now. Settle that first, or choose another.`;
    case "checking":
      return `${code} is being checked now. Wait until that is done, or choose another.`;
    case "unsaved":
      return `${code} has words that are not saved. Save them first, or choose another.`;
  }
}

// The open one itself, once it is the reason.
export const lookFirst = (code: string) => `${code} needs a look now. Settle that first.`;

export const readBoth = (whoDidWhat: string) => `${whoDidWhat} Read it again before you join them.`;

// ------------------------------------------------------------ not saved

export const SPLIT_LOST = {
  none: "TenderOS did not answer, and nothing was split. Try again.",
  unknown: "It is not known whether it was split.",
} as const;

export const JOIN_LOST = {
  none: "TenderOS did not answer, and they are still two. Try again.",
  unknown: "It is not known whether they were joined.",
} as const;

export const crossedWords = (code: string, other: string) =>
  `${goneWords(other).slice(0, -1)}, and ${code} says something else now.`;

export const WAITS = {
  split: "TenderOS has started reading the tender. You can split this when it is done.",
  join: "TenderOS has started reading the tender. You can join them when it is done.",
} as const;

// "fully_compliant, decided by reviewer, approved". The api writes the sentence
// (routes/requirements.py), and tests/integration/test_requirements_api.py holds
// its shape.
const DECISION = /^([a-z_]+), decided by [a-z_]+, (approved|not approved)$/;

function answersIn(err: unknown): string | null {
  const details = ((err as ApiError).body as { error?: { details?: unknown } } | null)?.error
    ?.details;
  if (typeof details !== "object" || details === null) return null;
  const answers = Object.entries(details).map(([code, says]) => {
    const match = typeof says === "string" ? DECISION.exec(says) : null;
    if (match === null || !Object.hasOwn(STATUS_MAP.compliance, match[1])) return null;
    const { label } = STATUS_MAP.compliance[match[1]];
    return `${code}: ${label}, ${match[2] === "approved" ? "confirmed" : "not confirmed yet"}.`;
  });
  return answers.length < 2 || answers.includes(null) ? null : answers.join(" ");
}

// Two answers that differ, in the Compliance page's words. The api's own are
// never shown: with one that cannot be read, both are left out.
export function conflictWords(err: unknown): { words: string; more: string } | null {
  if (apiErrorCode(err) !== MERGE_COMPLIANCE_CONFLICT) return null;
  const answers = answersIn(err);
  return {
    words: "Their compliance answers differ, so they cannot be joined yet.",
    more: `${answers === null ? "" : `${answers} `}Make them the same on the Compliance page first.`,
  };
}

// ------------------------------------------------------------ after it

const LOOKS: Readonly<Record<SourceMarkReason, string>> = {
  replaced: "file was replaced",
  not_a_source: "file is not read for requirements any more",
  text_gone: "text is gone from the file",
};

const codesOf = (all: readonly RequirementResponse[]) => listed(all.map((one) => one.display_code));

// "The new part is EXP-009"
const newParts = (parts: readonly RequirementResponse[]) =>
  `The new ${parts.length === 1 ? "part is" : "parts are"} ${codesOf(parts)}`;

// In the open row, until the page is opened again. `isUnder`: the next rows on
// the page are these.
export function partsWords(parts: readonly RequirementResponse[], isUnder: boolean): string | null {
  if (parts.length === 0) return null;
  return `${newParts(parts)}${isUnder ? ", right under it" : ""}.`;
}

export const joinedInWords = (codes: readonly string[]): string | null =>
  codes.length === 0
    ? null
    : `${listed(codes)} ${codes.length === 1 ? "is" : "are"} part of it now.`;

// Read out once. `parts` are the new ones. One of them needs a look when what it
// came from has changed since.
export function splitSaid(parts: readonly RequirementResponse[]): string {
  const looks = parts.filter((one) => one.needs_look != null);
  const reason = looks[0]?.source_mark_reason ?? null;
  const why = reason === null ? "" : `: ${looks.length === 1 ? "its" : "their"} ${LOOKS[reason]}`;
  const needs =
    looks.length === 0
      ? ""
      : ` ${codesOf(looks)} ${looks.length === 1 ? "needs" : "need"} a look${why}.`;
  return `Split in ${countWord(parts.length + 1)}. ${newParts(parts)}.${needs}`;
}

export const joinSaid = (code: string, other: string) => `Joined. ${other} is part of ${code} now.`;
