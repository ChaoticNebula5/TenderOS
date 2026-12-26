import type { BidDocumentKind, DocumentResponse, SubmissionItemResponse } from "../../api/client";
import { restrictedBy } from "../../bid/bidWords";
import { formatWhen } from "../../format/date";
import type { DateView } from "../../format/date";
import type { Actions } from "../../home/bidState";
import { listOfKind } from "./versions";
import type { PageFile } from "./versions";

// The words in one file's row on the Documents page: what it is, how long it
// is, who brought it and when, and where it stands. fileWords.test.ts holds
// every kind against every state.

export const KIND_WORDS: Readonly<Record<BidDocumentKind, string>> = {
  rfp: "The tender",
  amendment: "Corrigendum",
  clarification: "Answers to bidders' questions",
  annexure: "Annexure",
  unclassified: "Not sure what it is",
  bidder_document: "Our own document",
  certification_documents: "Certificates",
  resume: "A CV",
  employee_master: "The employee list",
  pricing_workbook: "Price workbook",
};

export const kindWords = (kind: string): string =>
  KIND_WORDS[kind as BidDocumentKind] ?? "Our own document";

export const isWorkbook = (filename: string) => /\.xlsx$/i.test(filename);

// "212 pages", "3 sheets", or the type of file when there is no count.
export function sizeWords(doc: DocumentResponse): string {
  const { page_count: pages, sheet_count: sheets } = doc;
  if (pages !== null) return `${pages} ${pages === 1 ? "page" : "pages"}`;
  if (sheets != null) return `${sheets} ${sheets === 1 ? "sheet" : "sheets"}`;
  if (isWorkbook(doc.filename)) return "Excel file";
  return /\.docx$/i.test(doc.filename) ? "Word file" : "PDF";
}

// Words of which some never break inside: a person's name, and a time ("today
// at" is nothing without its hour). Held.tsx draws them.
export type Held = readonly (string | { whole: string })[];
export const heldText = (words: Held): string =>
  words.map((part) => (typeof part === "string" ? part : part.whole)).join("");

// "Annexure · 58 pages · version 2, Asha Rao, 18 Dec". The time alone when that
// account is gone.
export function detailWords(doc: DocumentResponse, view: DateView = {}): Held {
  const version = doc.version > 1 ? `version ${doc.version}, ` : "";
  const who: Held = doc.uploaded_by_name ? [{ whole: `${doc.uploaded_by_name},` }, " "] : [];
  return [
    `${kindWords(doc.doc_type)} · ${sizeWords(doc)} · ${version}`,
    ...who,
    { whole: formatWhen(doc.created_at, "row", view) },
  ];
}

// Said under a price workbook that no check can read.
export const NOT_PRICED =
  "TenderOS reads prices from Excel (.xlsx) only. Nothing in this file is read or checked.";
export const isUnread = (doc: DocumentResponse) =>
  doc.doc_type === "pricing_workbook" && !isWorkbook(doc.filename);

// A .pdf whose name says nothing is taken for the tender. When the bid has one
// already, and nobody has said what this one is, its row asks.
export const NOT_THE_TENDER = "Not the tender? Say what it is";
export function maybeNotTheTender({ doc }: PageFile, files: readonly PageFile[]): boolean {
  if (doc.doc_type !== "rfp" || doc.kind_set_at != null || doc.parse_status !== "parsed") {
    return false;
  }
  return files.find((file) => file.doc.doc_type === "rfp")?.doc.id !== doc.id;
}

// ------------------------------------------------------------ where it stands

export interface FileState {
  words: string;
  // "ink" for work going on; "alarm" and "slate" are pills.
  tone: "plain" | "ink" | "alarm" | "slate";
  locked?: true;
  // A second line: "3 of 40 parts not read".
  under?: string;
}

export interface StateFacts {
  actions: Actions;
  // Whether a run has read the tender (tenderRead.ts); null when nothing says.
  read: boolean | null;
  closed: boolean;
  // Null when the list could not be read.
  items: readonly SubmissionItemResponse[] | null;
}

const PARSING: ReadonlySet<string> = new Set(["uploaded", "queued", "parsing"]);
export const isParsing = (doc: DocumentResponse) => PARSING.has(doc.parse_status);
export const hasFailed = (doc: DocumentResponse) => doc.parse_status === "failed";
export const hasNoText = (doc: DocumentResponse) =>
  !hasFailed(doc) && !isParsing(doc) && doc.extraction_state === "no_text";
// It holds the bid up, and a person has to put it right.
export const hasProblem = (doc: DocumentResponse) => hasFailed(doc) || hasNoText(doc);
export const isNotInBid = (doc: DocumentResponse) =>
  !hasFailed(doc) &&
  !isParsing(doc) &&
  (doc.extraction_state === "not_read" || doc.extraction_state === "partly_read");

const plain = (words: string): FileState => ({ words, tone: "plain" });

export function fileState(doc: DocumentResponse, facts: StateFacts): FileState {
  const { read, closed, items } = facts;
  if (hasFailed(doc)) return { words: "Could not be read", tone: "alarm" };
  if (isParsing(doc)) return plain("Being read");
  const needs = restrictedBy(doc, facts.actions);
  if (needs !== null) {
    const who = needs === "view_pricing" ? "pricing roles" : "roles that read personal details";
    return { words: `Only ${who} can open it`, tone: "plain", locked: true };
  }
  if (hasNoText(doc)) return { words: "No text in it", tone: "alarm" };
  if (doc.being_read === true) return { words: "A run is reading it now", tone: "ink" };
  // Before a run has read the tender there is no list of what to send, so
  // nothing is decided about the pack either.
  if (read !== true) return plain("Read");

  if (listOfKind(doc.doc_type) === "client") {
    switch (doc.extraction_state) {
      case "read":
        return plain("In the bid");
      case "partly_read": {
        const { parts_unread: left, parts_total: all } = doc;
        return {
          words: "Partly in the bid",
          tone: "slate",
          ...(left != null && all != null ? { under: `${left} of ${all} parts not read` } : {}),
        };
      }
      case "not_read":
        return closed ? plain("Not in the bid") : { words: "Not in the bid yet", tone: "slate" };
      default:
        return plain("Read");
    }
  }

  // The pack goes by the file an item has, whatever the item says of itself.
  const chosen = items?.some((item) => item.matched_document_id === doc.id) ?? false;
  if (doc.doc_type === "pricing_workbook" || chosen) return plain("Goes in the pack");
  // Without the list nobody can say what it is chosen for.
  if (items === null) return plain("Read");
  // No "yet": nothing invites a person to put a CV in the pack.
  const private_ = doc.doc_type === "resume" || doc.doc_type === "employee_master";
  return plain(private_ || closed ? "Not in the pack" : "Not in the pack yet");
}

// ------------------------------------------------------------ the order at opening

// A file with a problem first, then one that is not in the bid yet, then the
// rest in the order they came.
export function fileRank(doc: DocumentResponse, read: boolean | null): number {
  if (hasProblem(doc)) return 0;
  return read === true && isNotInBid(doc) ? 1 : 2;
}

// ------------------------------------------------------------ the block of paper

// One more sheet behind for every 25 pages; the drawing's box holds eight.
export const PAGES_TO_A_SHEET = 25;
export const MOST_SHEETS = 8;
export const sheetsBehind = (doc: DocumentResponse): number =>
  Math.min(MOST_SHEETS, Math.floor((doc.page_count ?? 0) / PAGES_TO_A_SHEET));
