import type {
  BidDocumentKind,
  DocumentResponse,
  RequirementResponse,
  RolePermissionsResponse,
  SubmissionItemResponse,
} from "../../api/client";
import { notRemovedFor, restrictedBy, whoMay } from "../../bid/bidWords";
import { listed } from "../../bid/wordParts";
import { formatWhen } from "../../format/date";
import type { DateView } from "../../format/date";
import type { Actions } from "../../home/bidState";
import { capital, countWord } from "../../home/homeWords";
import { hasFailed, hasNoText, isWorkbook } from "./fileWords";
import type { Held } from "./fileWords";
import { closedWithItsFile, everyoneOpens, listOfKind } from "./versions";
import type { PageFile } from "./versions";

// The words of what a file's row asks: replace it, remove it, say what it is;
// what the change does to the bid, and what the api answers when it says no.
// Each sentence is said only when it is so for this file.

const Word = (count: number) => capital(countWord(count));
const counted = (count: number, one: string, many: string) =>
  `${countWord(count)} ${count === 1 ? one : many}`;

// How many requirements TenderOS took from the file that are not set aside:
// those a new version, or a kind that is not read, puts in question. Null when
// they are not known. The first citation is the one a requirement rests on.
export function takenFrom(
  requirements: readonly RequirementResponse[] | null,
  documentId: string,
): number | null {
  if (requirements === null) return null;
  return requirements.filter(
    (one) => one.rejected_at === null && one.citations?.[0]?.document_id === documentId,
  ).length;
}

// Whether nothing on the bid came from the file, as far as the page can see. A
// requirement can point to it second, or have been set aside, and a thing to
// send can have been asked for in it: "nothing came from it" is false for each.
export function nothingFrom(
  requirements: readonly RequirementResponse[] | null,
  items: readonly SubmissionItemResponse[] | null,
  documentId: string,
): boolean {
  if (requirements === null || items === null) return false;
  return (
    !requirements.some((one) => one.citations?.some((at) => at.document_id === documentId)) &&
    !items.some((item) => item.location?.document_id === documentId)
  );
}

export interface QuestionFacts {
  file: PageFile;
  // takenFrom, for a client's file once the tender has been read. Null when it
  // could not be read, and undefined when it was not asked.
  taken: number | null | undefined;
  // nothingFrom, for the same file.
  untouched: boolean;
  read: boolean | null;
  signedOff: boolean;
  closed: boolean;
  // Null when the list could not be read.
  items: readonly SubmissionItemResponse[] | null;
}

const PACK_IS_OLD = "The sign-off stands. A pack made before this is out of date.";

const itemsWith = (items: readonly SubmissionItemResponse[] | null, documentId: string) =>
  (items ?? []).filter((item) => item.matched_document_id === documentId);

// ------------------------------------------------------------ a file being read by a run

export const BEING_READ = "A run is reading this file now. You can change it when that is done.";

// ------------------------------------------------------------ replace

export const NOT_EXCEL = "A price workbook can only be replaced by an Excel (.xlsx) file.";
export const replaceQuestion = (filename: string) => `Put ${filename} in its place?`;
export const REPLACE = { keep: "Keep the old file", go: "Replace it", busy: "Replacing" } as const;

// `asPrices`: the new file is sent as the price workbook. The api then closes
// every version of the file that everyone could open.
export function replaceSentence(facts: QuestionFacts, asPrices = false): string {
  const { file, taken, untouched, read, signedOff, closed, items } = facts;
  const { doc, older } = file;
  const said = [`The old file is kept as version ${doc.version}.`];
  if (asPrices) {
    const others = older.some((one) => everyoneOpens(one.doc_type));
    if (others) said.push("The older versions close too: only pricing roles can open them.");
    else if (everyoneOpens(doc.doc_type)) {
      said.push("It closes too: only pricing roles can open it.");
    }
  }

  // How many things this puts in question, for "Until then": null when not known.
  let marked: number | null = 0;
  if (file.list === "client" && read === true) {
    marked = taken ?? null;
    if (marked === null) {
      said.push(
        "Any requirements TenderOS took from it need another look, or a new run that reads the new file.",
      );
    } else if (marked === 0) {
      if (untouched) said.push("No requirement came from it.");
      said.push("A new run takes what the new file asks for.");
    } else {
      const which = marked === 1 ? "The one requirement" : `The ${countWord(marked)} requirements`;
      said.push(
        `${which} TenderOS took from it ${marked === 1 ? "needs" : "need"} another look, or a new run that reads the new file.`,
      );
    }
  }

  const chosenFor = itemsWith(items, doc.id);
  if (chosenFor.length === 1) {
    said.push(`${chosenFor[0].name} was to be sent with it, and needs another look.`);
  } else if (chosenFor.length > 1) {
    said.push(
      `${Word(chosenFor.length)} things on the list were to be sent with it, and need another look.`,
    );
  }

  const required = chosenFor.filter((item) => item.mandatory).length;
  if (!signedOff && !closed && (marked === null || marked + required > 0)) {
    const one = marked !== null && marked + required === 1;
    said.push(one ? "Until then it blocks the sign-off." : "Until then they block the sign-off.");
  }
  if (doc.doc_type === "pricing_workbook") {
    said.push("If somebody has set the unit its figures are in, it has to be set again.");
  }
  if (signedOff) said.push(PACK_IS_OLD);
  if (closed) said.push("This bid is closed. While it is, no run can read the new file.");
  return said.join(" ");
}

// ------------------------------------------------------------ remove

export const removeTitle = (filename: string) => `Remove ${filename}?`;
export const REMOVE = { keep: "Keep it", go: "Remove it", busy: "Removing" } as const;
export const removedWords = (filename: string) => `${filename} is removed from this bid.`;

const BID_WILL_NOT_KNOW = "If it changes the tender, the bid will not know.";
const COMES_BACK = "It leaves this bid. You can add it again later.";

export function removeSentence(facts: QuestionFacts): string {
  const { file, untouched, read, signedOff } = facts;
  const { doc, older, list } = file;
  const said: string[] = [];
  const state = doc.extraction_state;
  if (list === "ours" || read !== true) {
    said.push(COMES_BACK);
  } else if (state === "read" || state === "partly_read") {
    said.push("If anything on the bid came from it, TenderOS keeps it and says what.");
  } else if (older.length === 0) {
    // What was read once and then failed can still have requirements on the
    // bid, so "nothing" is said only when the bid says so.
    if (hasFailed(doc) || hasNoText(doc)) {
      said.push(
        untouched ? `Nothing on the bid came from it. ${BID_WILL_NOT_KNOW}` : BID_WILL_NOT_KNOW,
      );
    } else {
      said.push(`No run has read it. ${BID_WILL_NOT_KNOW}`);
    }
  }
  const before = older[0];
  if (before !== undefined) {
    said.push(`Version ${before.version} comes back in its place${closedTo(before.doc_type)}.`);
  }
  if (signedOff) said.push(PACK_IS_OLD);
  return said.join(" ");
}

// An older version can be closed to people who could open it once.
function closedTo(kind: string): string {
  if (everyoneOpens(kind)) return "";
  return kind === "pricing_workbook"
    ? ", and only pricing roles can open it"
    : ", and only roles that read personal details can open it";
}

// The api's refusals that leave the question where it is: pressed again later,
// it may be taken.
export const REMOVE_LATER: ReadonlySet<string> = new Set([
  "DOCUMENT_BEING_READ",
  "PRICING_CHECK_RUNNING",
  "SUBMISSION_PACK_BUILDING",
]);

export function notRemoved(status: number | null, code: string | null): string {
  if (code === "DOCUMENT_DUPLICATE") {
    return "The version before this one is already back on the bid as another file, so this one cannot be removed. Replace it instead.";
  }
  if (status === 429) return "TenderOS is busy. Try again in a minute.";
  return notRemovedFor(status, code);
}

// With no answer nobody knows whether it went, so the page looks again first.
export const notAnswered = (gone: boolean) =>
  `TenderOS could not be reached. The page has looked again: ${gone ? "the file is gone" : "the file is still there"}.`;
export const NOT_ANSWERED_AT_ALL =
  "TenderOS could not be reached, and nobody can tell yet whether the file was removed.";

// ------------------------------------------------------------ in use

// What the bid has from the file, one name for each pointer of
// document_usage.py. tests/unit/test_document_client_types.py holds the names
// here to the api's, so a pointer added there needs its words here.
type Rests = (count: number) => string;
const one = (words: string, many: string): Rests => {
  return (count) => counted(count, words, many);
};
const LIBRARY: Rests = () => "something in your library rests on it";

export const USED_BY: Readonly<Record<string, Rests>> = {
  requirement_source: one("requirement came from it", "requirements came from it"),
  // Said only without the one above: one requirement can point to it twice.
  requirement_citation: () => "requirements on this bid point to it",
  submission_item_source: one(
    "thing on the list of what to send came from it",
    "things on the list of what to send came from it",
  ),
  submission_item_match: one(
    "thing on the list is to be sent with it",
    "things on the list are to be sent with it",
  ),
  role_source: one(
    "role the tender asks for came from it",
    "roles the tender asks for came from it",
  ),
  evidence: () => "proof for this bid's answers comes from it",
  pricing_finding: one("pricing finding is about it", "pricing findings are about it"),
  knowledge_item_document: LIBRARY,
  knowledge_item_source: LIBRARY,
  knowledge_item_chunk: LIBRARY,
  knowledge_relationship: LIBRARY,
  employee_resume: LIBRARY,
  knowledge_import_batch: LIBRARY,
  knowledge_import_item: LIBRARY,
  company_document: LIBRARY,
  compliance_paper: LIBRARY,
};

export const IN_USE = { title: "This file has to stay.", leave: "Leave it" } as const;

// `usedBy` is the refusal's own count by pointer.
export function inUseSentence(usedBy: Readonly<Record<string, number>>, file: PageFile): string {
  const names = Object.keys(usedBy).filter(
    (name) =>
      usedBy[name] > 0 && !(name === "requirement_citation" && usedBy.requirement_source > 0),
  );
  const parts = [...new Set(names.map((name) => (USED_BY[name] ?? LIBRARY)(usedBy[name])))];
  const onlyChosen = names.length > 0 && names.every((name) => name === "submission_item_match");
  const built = onlyChosen || names.length === 0 ? "" : "The bid is built on it. ";
  const what = parts.length === 0 ? "" : `${capital(listed(parts))}. `;
  if (onlyChosen) {
    return `${what}Choose another file for ${usedBy.submission_item_match === 1 ? "it" : "them"} first, or put a new version in its place.`;
  }
  const then =
    file.list === "client"
      ? "If the client sent a new version, put that in its place."
      : "If you have a newer version, put that in its place.";
  return `${built}${what}${then}`;
}

// The counts a 409 DOCUMENT_IN_USE carries. Empty when it has none.
export function usedByOf(body: unknown): Record<string, number> {
  const details = (body as { error?: { details?: { used_by?: unknown } } } | null)?.error?.details;
  const usedBy = details?.used_by;
  if (typeof usedBy !== "object" || usedBy === null) return {};
  return Object.fromEntries(
    Object.entries(usedBy).filter((pair): pair is [string, number] => typeof pair[1] === "number"),
  );
}

// ------------------------------------------------------------ read it again

export function notReadAgain(status: number | null, code: string | null): string {
  if (code === "DOCUMENT_BEING_READ") return BEING_READ;
  if (code === "DOCUMENT_SUPERSEDED") {
    return "This file has already been replaced. The page shows the newer one.";
  }
  if (code === "DOCUMENT_RESTRICTED" || status === 403) return "Your role cannot do that.";
  if (status === 404) return "This file is no longer on the bid.";
  if (status === 429) return "TenderOS is busy. Try again in a minute.";
  if (status === null) return "TenderOS could not be reached. Try again.";
  return `TenderOS could not read it again (${status}).`;
}

// ------------------------------------------------------------ say what it is

export const KIND_TITLE = "What is this file?";
export const KIND = { save: "Save", busy: "Saving", leave: "Leave it as it was" } as const;

export const KIND_GROUPS: readonly {
  title: string;
  note: string;
  kinds: readonly { kind: BidDocumentKind; words: string }[];
}[] = [
  {
    title: "From the client",
    note: "Its requirements go on the bid.",
    kinds: [
      { kind: "rfp", words: "The tender" },
      { kind: "amendment", words: "Corrigendum" },
      { kind: "clarification", words: "Answers to bidders' questions" },
      { kind: "annexure", words: "Annexure" },
      { kind: "unclassified", words: "Not sure" },
    ],
  },
  {
    title: "Ours",
    note: "No requirements are taken from it.",
    kinds: [
      { kind: "bidder_document", words: "Another document of ours" },
      { kind: "certification_documents", words: "Certificates" },
      { kind: "resume", words: "A CV" },
      { kind: "employee_master", words: "The employee list" },
      { kind: "pricing_workbook", words: "Price workbook (Excel only)" },
    ],
  },
];

// "it is an annexure", "took it for the tender".
const A_KIND: Readonly<Record<BidDocumentKind, string>> = {
  rfp: "the tender",
  amendment: "a corrigendum",
  clarification: "answers to bidders' questions",
  annexure: "an annexure",
  unclassified: "a file nobody is sure about",
  bidder_document: "a document of ours",
  certification_documents: "one of our certificates",
  resume: "a CV",
  employee_master: "the employee list",
  pricing_workbook: "the price workbook",
};
const aKind = (kind: string) => A_KIND[kind as BidDocumentKind] ?? "a document of ours";

// Who said what it is, or that nobody has.
export function whoSaidKind(doc: DocumentResponse, view: DateView = {}): string {
  if (doc.kind_set_at == null) {
    return doc.doc_type === "unclassified"
      ? "TenderOS went by its name, and could not tell what it is."
      : `TenderOS went by its name and took it for ${aKind(doc.doc_type)}.`;
  }
  const who = doc.kind_set_by_name ?? "Somebody";
  const when = formatWhen(doc.kind_set_at, "day", view);
  return doc.doc_type === "unclassified"
    ? `${who} said ${when} that they were not sure what it is.`
    : `${who} said ${when} that it is ${aKind(doc.doc_type)}.`;
}

// Only an Excel file can be the price workbook. One that is already stays so.
export const kindAllowed = (kind: BidDocumentKind, doc: DocumentResponse) =>
  kind !== "pricing_workbook" || isWorkbook(doc.filename) || doc.doc_type === kind;

export interface KindFacts {
  doc: DocumentResponse;
  chosen: BidDocumentKind;
  // takenFrom, as in QuestionFacts.
  taken: number | null | undefined;
  read: boolean | null;
  signedOff: boolean;
  closed: boolean;
  actions: Actions;
  roles: readonly RolePermissionsResponse[] | null;
  organisation: string | null;
}

// Who can open it, always, for it changes with the kind.
export function whoCanOpen(facts: KindFacts): string {
  const { doc, chosen, actions, roles, organisation } = facts;
  const everyone = `Everyone in ${organisation ?? "the organisation"} can open it`;
  const needs = restrictedBy({ ...doc, doc_type: chosen }, actions);
  const cannot = needs === null ? "" : " You will not be able to open it, or to change this back.";
  const only = (action: "view_pricing" | "view_personal_details", without: string) => {
    const who = whoMay(roles, action);
    return `${who === null ? `Only ${without}` : who} can open it${who === null ? "" : ", and nobody else"}.${cannot}`;
  };
  switch (chosen) {
    case "pricing_workbook":
      return only("view_pricing", "pricing roles");
    case "resume":
    case "employee_master":
      return only("view_personal_details", "roles that read personal details");
    default:
      // No kind closes a priced PDF or Word file of ours, so this line is the
      // only warning a person gets.
      return listOfKind(chosen) === "ours" && !isWorkbook(doc.filename)
        ? `${everyone}, prices and all. Only an Excel (.xlsx) price workbook is kept to the pricing roles.`
        : `${everyone}.`;
  }
}

// What the change does to the bid, when it does something.
export function whatKindDoes(facts: KindFacts): string | null {
  const { doc, chosen, taken, read, signedOff, closed } = facts;
  if (chosen === doc.doc_type) return null;
  const said: string[] = [];
  const from = listOfKind(doc.doc_type);
  const to = listOfKind(chosen);
  const blocks = (words: string) => (signedOff || closed ? "" : ` ${words}`);
  if (from === "client" && to === "ours" && read === true && taken !== 0) {
    if (taken == null) {
      said.push(
        `Any requirements TenderOS took from it need another look.${blocks("Until then they block the sign-off.")}`,
      );
    } else if (taken === 1) {
      said.push(
        `The one requirement TenderOS took from it needs another look.${blocks("Until then it blocks the sign-off.")}`,
      );
    } else {
      said.push(
        `The ${countWord(taken)} requirements TenderOS took from it need another look.${blocks("Until then they block the sign-off.")}`,
      );
    }
  }
  if (from === "ours" && to === "client" && read === true) {
    said.push(
      closed
        ? "This bid is closed. While it is, no run can take its requirements."
        : `A new run takes its requirements.${blocks("Until then it blocks the sign-off.")}`,
    );
  }
  if (doc.doc_type === "pricing_workbook") {
    said.push("It no longer goes in the pack by itself, and its figures are no longer checked.");
  }
  return said.length === 0 ? null : said.join(" ");
}

// What the change does to the older versions. A kind not everybody may open
// closes those that are open, and those that closed with the file before follow
// it to that kind, if this person may open them as they are. The others stay as
// they are, and a kind that opens the file leaves them all closed.
export function whatOlderDo(
  { doc, older }: PageFile,
  chosen: BidDocumentKind,
  actions: Actions,
): string | null {
  if (chosen === doc.doc_type) return null;
  const open = older.filter((one) => everyoneOpens(one.doc_type)).length;
  const shut = older.length - open;
  if (!everyoneOpens(chosen)) {
    if (open > 0) {
      return open === 1
        ? "Its older version closes with it, and stays closed."
        : "Its older versions close with it, and stay closed.";
    }
    const follow = older.filter(
      (one) =>
        one.doc_type !== chosen && closedWithItsFile(one) && restrictedBy(one, actions) === null,
    ).length;
    if (follow > 0) {
      return follow === 1
        ? "Its older version changes with it, and stays closed."
        : "Its older versions change with it, and stay closed.";
    }
  } else if (everyoneOpens(doc.doc_type)) return null;
  if (shut === 0) return null;
  return shut === 1 ? "Its older version stays closed." : "Its older versions stay closed.";
}

export const kindSaved = (filename: string, kind: BidDocumentKind) =>
  kind === "unclassified"
    ? `${filename} is now marked as not sure.`
    : `${filename} is now ${aKind(kind)}.`;

export function notSaidFor(status: number | null, code: string | null): string {
  switch (code) {
    case "DOCUMENT_KIND_INVALID":
      return "Only an Excel (.xlsx) file can be the price workbook.";
    case "DOCUMENT_BEING_READ":
      return "TenderOS is reading this file for requirements. Say what it is once that ends.";
    case "PRICING_CHECK_RUNNING":
      return "TenderOS is checking the pricing. Say what it is once that ends.";
    case "SUBMISSION_PACK_BUILDING":
      return "TenderOS is making the submission pack. Say what it is once that ends.";
    case "DOCUMENT_SUPERSEDED":
      return "This file has changed since the page read it. The page shows it as it is now.";
  }
  if (status === null || status >= 500) {
    return "TenderOS could not be reached. It may not be saved. Try again.";
  }
  if (status === 403) return "Your role cannot change what this file is.";
  if (status === 404) return "This file is no longer on the bid.";
  if (status === 429) return "TenderOS is busy. Try again in a minute.";
  return `TenderOS could not save this (${status}).`;
}

// ------------------------------------------------------------ the older versions

export const OLDER_AT_FIRST = 3;
export const SHOW_OLDER = "Show the older ones";

// "Version 1 came in on 14 Dec from Asha Rao."
export function olderWords(doc: DocumentResponse, view: DateView = {}): Held {
  const when = formatWhen(doc.created_at, "at", view);
  return doc.uploaded_by_name
    ? [
        `Version ${doc.version} came in `,
        { whole: when },
        " from ",
        { whole: `${doc.uploaded_by_name}.` },
      ]
    : [`Version ${doc.version} came in `, { whole: `${when}.` }];
}
export const openOlder = (doc: DocumentResponse) => `Open version ${doc.version}`;

export const goneWords = (filename: string) => `${filename} is no longer on the bid.`;
