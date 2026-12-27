import type {
  DocumentResponse,
  SubmissionItemAnswer,
  SubmissionItemResponse,
} from "../../api/client";
import { formatWhen } from "../../format/date";
import type { DateView } from "../../format/date";
import { capital, countWord } from "../../home/homeWords";
import type { DocumentPlace } from "../sourceWords";
import { currentOf, everyoneOpens, listOfKind } from "./versions";
import type { PageFile } from "./versions";

// What the tender asks for, in words: the line under the heading, each paper's
// own line, and the question "Which file is it?". Only what is required counts,
// blocks the sign-off or is in alarm; an optional paper never does.

export const LIST_TITLE = "What this tender asks you to send";

// ------------------------------------------------------------ where a paper stands

// Its file has a newer version, so somebody has to look at it again. The api
// blocks on this whether the item says "present" or "needs_review".
export function wasReplaced(item: SubmissionItemResponse, files: readonly PageFile[]): boolean {
  const matched = item.matched_document_id;
  if (matched === null) return false;
  const now = currentOf(files, matched);
  return now !== null && now.id !== matched;
}

export const looksAgain = (item: SubmissionItemResponse, files: readonly PageFile[]) =>
  item.status === "needs_review" || (item.status === "present" && wasReplaced(item, files));

export const isMissing = (item: SubmissionItemResponse) => item.status === "missing";

// These two, and nothing else on the list, block the sign-off.
export const requiredMissing = (items: readonly SubmissionItemResponse[]) =>
  items.filter((item) => item.mandatory && isMissing(item));
export const requiredToLookAt = (
  items: readonly SubmissionItemResponse[],
  files: readonly PageFile[],
) => items.filter((item) => item.mandatory && looksAgain(item, files));

// An optional paper that is neither in hand nor marked as not needed: with one
// of these, "everything" would not be so.
export const optionalOpen = (
  items: readonly SubmissionItemResponse[],
  files: readonly PageFile[],
) => items.filter((item) => !item.mandatory && (isMissing(item) || looksAgain(item, files)));

// As the page opens: what is missing first, then what to look at again.
export function itemRank(item: SubmissionItemResponse, files: readonly PageFile[]): number {
  if (!item.mandatory) return 2;
  return isMissing(item) ? 0 : looksAgain(item, files) ? 1 : 2;
}

export type Mark = "alarm" | "slate" | "done" | "plain" | "faint";

export interface ItemState {
  mark: Mark;
  // In the colour of its state; null when the whole line is plain words.
  strong: string | null;
  rest: string;
  // The file it is sent with, after the words.
  file: DocumentResponse | null;
  // Where the tender asks for it is said while it is not in hand.
  asks: boolean;
  button: string;
}

const CHANGE = "Change";
const HAVE_IT = "We have it";
const CHOOSE_ITS_FILE = "Choose its file";

export function itemState(
  item: SubmissionItemResponse,
  files: readonly PageFile[],
  closed: boolean,
): ItemState {
  const said = (
    mark: Mark,
    strong: string | null,
    rest: string,
    button: string,
    more: Partial<ItemState> = {},
  ): ItemState => ({ mark, strong, rest, file: null, asks: false, button, ...more });

  if (looksAgain(item, files)) {
    const why = wasReplaced(item, files) ? ", its file was replaced" : "";
    return said(
      item.mandatory && !closed ? "slate" : "plain",
      "Look at it again",
      why,
      CHOOSE_ITS_FILE,
    );
  }
  switch (item.status) {
    case "missing":
      // On a closed bid nothing is asked of anybody.
      if (closed) return said("plain", null, "Not ticked off", HAVE_IT, { asks: true });
      return item.mandatory
        ? said("alarm", "Missing", "", HAVE_IT, { asks: true })
        : said("plain", null, "Optional, not in hand", HAVE_IT, { asks: true });
    case "not_applicable":
      return item.mandatory
        ? said("faint", "Marked as not needed", "", CHANGE)
        : said("faint", "Not needed", ", it was optional", CHANGE);
    default: {
      if (item.matched_document_id === null) {
        return said("done", "In hand", ", goes in on paper", CHANGE);
      }
      const file = currentOf(files, item.matched_document_id);
      return said("done", "In hand", "", CHANGE, { file });
    }
  }
}

// "asked for on p. 14", which opens the file there. Null when the place is gone.
export function askedFor(place: DocumentPlace | null): string | null {
  if (place === null) return null;
  const older = place.document_superseded ? " of the older file" : "";
  if (place.page_num != null) return `asked for on p. ${place.page_num}${older}`;
  if (place.sheet_name) return `asked for on sheet ${place.sheet_name}${older}`;
  if (place.heading_path?.length) return `asked for under ${place.heading_path.at(-1)!}${older}`;
  return `asked for in ${place.document_filename}`;
}

// ------------------------------------------------------------ the line under the heading

export interface ListFacts {
  // Null when it could not be read.
  items: readonly SubmissionItemResponse[] | null;
  files: readonly PageFile[];
  read: boolean | null;
  // A run is reading the tender now, for the first time.
  reading: boolean;
  signedOff: boolean;
  closed: boolean;
}

export const LIST_NOT_READ = "This could not be read just now.";
const FOUND_NOTHING = "The run found nothing on this tender that it asks you to send.";

const is = (count: number) => (count === 1 ? "is" : "are");
const needs = (count: number) => (count === 1 ? "needs" : "need");

export function listLine({ items, files, read, reading, signedOff, closed }: ListFacts): string {
  if (items === null) return LIST_NOT_READ;
  if (items.length === 0) {
    if (read === true) return FOUND_NOTHING;
    return reading
      ? "TenderOS is writing this list."
      : "TenderOS writes this list when the run has read the tender.";
  }
  if (closed) return "This bid is closed, so the list can be read and not ticked.";
  const missing = requiredMissing(items).length;
  const look = requiredToLookAt(items, files).length;
  const blocks = signedOff
    ? ""
    : missing + look === 1
      ? " It blocks the sign-off."
      : " Each one blocks the sign-off.";
  if (missing > 0) {
    const first = `${capital(countWord(missing))} ${is(missing)} still missing`;
    const second = look === 0 ? "" : `, and ${countWord(look)} ${needs(look)} another look`;
    return `${first}${second}.${blocks}`;
  }
  if (look > 0) return `${capital(countWord(look))} ${needs(look)} another look.${blocks}`;
  return optionalOpen(items, files).length === 0
    ? "All of it is in hand."
    : "Nothing required is missing.";
}

// ------------------------------------------------------------ "Which file is it?"

export type Choice =
  // `documentId` alone is not enough to know the file by: a newer version has
  // another id, and the api takes the current one.
  | { kind: "file"; documentId: string }
  | { kind: "add" }
  | { kind: "paper" }
  | { kind: "not_needed" }
  | { kind: "missing" };

export const WHICH_FILE = "Which file is it?";
export const CHOICE_WORDS = {
  add: "Add a file",
  paper: "No file here: it goes in on paper",
  not_needed: "This bid does not need it",
  missing: "It is still missing",
} as const;
export const IN_PACK_ALREADY = "It goes in the pack already.";
export const PICK_FIRST = "Pick one first.";
export const NOT_IN_YET = "You can choose it once it is in.";
export const SHOWN_AT_FIRST = 8;
export const showAll = (count: number) => `Show all ${count} files`;

// What the page sends for a choice, in full: with "present" the file is always
// said, null for paper, so what the page shows and what is stored agree.
export function answerFor(choice: Choice): SubmissionItemAnswer | null {
  switch (choice.kind) {
    case "file":
      return { status: "present", matched_document_id: choice.documentId };
    case "paper":
      return { status: "present", matched_document_id: null };
    case "not_needed":
      return { status: "not_applicable" };
    case "missing":
      return { status: "missing" };
    // Adding a file sends the file. The answer waits for it.
    case "add":
      return null;
  }
}

// What is chosen as the question opens: today's answer. With a replaced file
// it is the newest version of it.
export function chosenAtFirst(
  item: SubmissionItemResponse,
  files: readonly PageFile[],
): Choice | null {
  switch (item.status) {
    case "missing":
      return null;
    case "not_applicable":
      return { kind: "not_needed" };
    default: {
      if (item.matched_document_id === null) {
        return item.status === "present" ? { kind: "paper" } : null;
      }
      const now = currentOf(files, item.matched_document_id);
      return now === null ? null : { kind: "file", documentId: now.id };
    }
  }
}

export interface FileChoice {
  doc: DocumentResponse;
  // Beside the name: "It goes in the pack already."
  note: string | null;
}

// Which files the question offers: our own, without a CV or the employee list.
// The one it has now is there whatever its kind, and so is `also`, one just
// added here. First the one it has, then those no other paper has, the newest
// first; the price workbook is last, because it goes in the pack by itself.
export function fileChoices(
  item: SubmissionItemResponse,
  items: readonly SubmissionItemResponse[],
  files: readonly PageFile[],
  also: string | null = null,
  view: DateView = {},
): FileChoice[] {
  const mine =
    item.matched_document_id === null
      ? null
      : (currentOf(files, item.matched_document_id)?.id ?? null);
  const extra = also === null ? null : (currentOf(files, also)?.id ?? null);
  const taken = new Set(
    items
      .filter((one) => one.id !== item.id)
      .flatMap((one) =>
        one.matched_document_id === null
          ? []
          : [currentOf(files, one.matched_document_id)?.id ?? one.matched_document_id],
      ),
  );
  const isNew = wasReplaced(item, files);
  const rank = (doc: DocumentResponse) => {
    if (doc.id === mine || doc.id === extra) return 0;
    if (doc.doc_type === "pricing_workbook") return 3;
    return taken.has(doc.id) ? 2 : 1;
  };
  return files
    .map(({ doc }) => doc)
    .filter(
      (doc) =>
        doc.id === mine ||
        doc.id === extra ||
        (listOfKind(doc.doc_type) === "ours" &&
          doc.doc_type !== "resume" &&
          doc.doc_type !== "employee_master"),
    )
    .sort((a, b) => rank(a) - rank(b) || Date.parse(b.created_at) - Date.parse(a.created_at))
    .map((doc) => {
      if (doc.id === mine && isNew) {
        // "added today", or "added on 19 Dec".
        return { doc, note: `The new version, added ${formatWhen(doc.created_at, "day", view)}` };
      }
      return { doc, note: doc.doc_type === "pricing_workbook" ? IN_PACK_ALREADY : null };
    });
}

// The one line under the choices.
export function choiceLine(
  choice: Choice | null,
  mandatory: boolean,
  signedOff: boolean,
): string | null {
  const stands = signedOff ? "The sign-off stands. A pack made before this is out of date." : null;
  const line = (words: string | null) => [words, stands].filter(Boolean).join(" ") || null;
  switch (choice?.kind) {
    case "paper":
      return line("The pack lists it, with no file.");
    case "not_needed":
      return line(mandatory && !signedOff ? "It stops blocking the sign-off." : null);
    case "missing":
      return line(mandatory && !signedOff ? "It blocks the sign-off again." : null);
    default:
      return line("The file you choose goes into the pack.");
  }
}

export const saveWords = (choice: Choice | null) =>
  choice?.kind === "not_needed" || choice?.kind === "missing" ? "Save" : "It is in hand";
export const leaveWords = (item: SubmissionItemResponse) =>
  isMissing(item) ? "Not yet" : "Leave it as it was";

// Read out once a choice is saved.
export function savedWords(item: SubmissionItemResponse): string {
  switch (item.status) {
    case "missing":
      return `${item.name} is marked as missing.`;
    case "not_applicable":
      return `${item.name} is marked as not needed.`;
    default:
      return `${item.name} is in hand.`;
  }
}

// A line inside a question whose paper somebody else has changed meanwhile.
export function changedMeanwhile(
  item: SubmissionItemResponse,
  files: readonly PageFile[],
  closed: boolean,
): string {
  const { strong, rest, file } = itemState(item, files, closed);
  const now = `${strong ?? ""}${rest}${file === null ? "" : `, ${file.filename}`}`;
  return `Somebody has changed this since you opened it. It now says: ${now}.`;
}

export const itemsSame = (a: SubmissionItemResponse, b: SubmissionItemResponse) =>
  a.status === b.status && a.matched_document_id === b.matched_document_id;

// Whether an item already says what was sent: a lost answer is then a save.
export function saysIt(item: SubmissionItemResponse, answer: SubmissionItemAnswer): boolean {
  if (item.status !== answer.status) return false;
  return answer.status !== "present" || item.matched_document_id === answer.matched_document_id;
}

// ------------------------------------------------------------ a save that failed

export const FILE_GONE =
  "That file has been replaced or removed since the page read it. Choose again.";
export const MAYBE_NOT_SAVED = "TenderOS could not be reached. It may not be saved.";

export function notSavedFor(status: number | null, code: string | null): string {
  if (code === "SUBMISSION_ITEM_DOCUMENT_NOT_ON_BID") return FILE_GONE;
  if (status === null || status >= 500) return MAYBE_NOT_SAVED;
  switch (status) {
    case 403:
      return "Your role cannot tick this list.";
    case 404:
      return "This is no longer on the list.";
    case 429:
      return "TenderOS is busy. Try again in a minute.";
    default:
      return `TenderOS could not save this (${status}).`;
  }
}

// ------------------------------------------------------------ an Excel file that is to be sent

// Asked once, before anything is sent: a priced sheet sent as an ordinary file
// would be open to every member and left out of the pricing check, and any
// other sheet sent as the price workbook would be closed to most of them.
export const holdsPrices = {
  question: (filename: string) => `Does ${filename} hold our prices?`,
  yes: "Yes. Only pricing roles can open it.",
  no: (organisation: string | null) =>
    `No. Everyone in ${organisation ?? "the organisation"} can open it.`,
  cannotOpen: "You will not be able to open it, or to change this back.",
  leave: "Do not add it",
  // Chosen to take the place of a file the client sent. Yes replaces nothing:
  // a price sheet of the client's that we have filled in is ours, and in its
  // place it would be as open as the client's.
  yesBesideClients: "Yes. Add it under What is ours. Only pricing roles can open it.",
  noClientsNewer: "No. It is the client's newer version.",
  besideClients: (filename: string, clients: string) =>
    `${filename} goes in under What is ours, as the price workbook. ${clients} stays as it is.`,
  // In the row of a file sent as the price workbook that the bid still has open
  // (sentAsPrices.ts).
  isOpen: (organisation: string | null) =>
    `Everyone in ${organisation ?? "the organisation"} can open this file.`,
  // The file was on the bid already. The api keeps the kind such a file has, so
  // the answer changed nothing: it is as open, or as closed, as it was.
  wasOpen: (filename: string, organisation: string | null) =>
    `${filename} was on this bid already, and everyone in ${organisation ?? "the organisation"} can open it.`,
  keep: "Keep it to the pricing roles",
  keeping: "Saving",
  kept: (filename: string) =>
    `${filename} is now the price workbook. Only pricing roles can open it.`,
  wasClosed: (filename: string) =>
    `${filename} was on this bid already, as the price workbook. Only pricing roles can open it.`,
} as const;

// How a file that was on the bid already differs from what was just said of it:
// "open" for "Yes, it holds our prices" when everyone can open it, "closed" for
// "No" when it is the price workbook. Null when the two agree, and for every
// file that is new, because it has the kind it was sent with.
export function wasThereAs(sentAs: string | undefined, kind: string): "open" | "closed" | null {
  if (sentAs === "pricing_workbook" && everyoneOpens(kind)) return "open";
  return sentAs === "bidder_document" && kind === "pricing_workbook" ? "closed" : null;
}
