import type { Page } from "@playwright/test";

import { BID_ID, BID_PAGES, showBid } from "./madeUpBid.js";
import type { MadeUpBidPage, Seen } from "./madeUpBid.js";
import type { Role } from "./people.js";

// One bid's Documents page, made up in this browser: its files with every
// version, the papers its tender asks for, and how many requirements came from
// a file. The bid itself, its run and its reviews are madeUpBid.ts's, so a
// state here is one of those bids with files of its own.
//
// Dates are the look's own, in December 2026, whatever day the bid's clock is
// held at. A file is known by its name: no two here share one.

type Kind =
  | "amendment"
  | "annexure"
  | "bidder_document"
  | "certification_documents"
  | "clarification"
  | "pricing_workbook"
  | "resume"
  | "rfp";

export type MadeUpDocument = {
  name: string;
  kind: Kind;
  // Left out for a Word file, which has no count.
  pages?: number;
  sheets?: number;
  by: string;
  on: string;
  // What a run has taken from it. Left out: all of a client's file, and nothing
  // of ours, which no run reads.
  taken?: "nothing yet" | "part" | "no text in it";
  parsing?: true;
  failure?: "FILE_PROTECTED";
  beingRead?: true;
  // The name of the version it took the place of.
  replaces?: string;
};

export type MadeUpPaper = {
  name: string;
  optional?: true;
  status?: "present" | "not_applicable" | "needs_review";
  // The file it is sent with.
  file?: string;
  // Where the tender asks for it: a file and its page.
  asked: [string, number];
};

export type DocumentsPage = {
  bid: MadeUpBidPage;
  files: MadeUpDocument[];
  papers: MadeUpPaper[];
  // How many requirements came from a file, by its name.
  requirements?: Record<string, number>;
  // Why the api keeps a file it is asked to remove.
  usedBy?: Record<string, number>;
};

const CLIENT: ReadonlySet<Kind> = new Set(["rfp", "amendment", "clarification", "annexure"]);
export const isClients = (file: MadeUpDocument) => CLIENT.has(file.kind);
export const idOf = (name: string) => `${BID_ID}-doc-${name}`;
export const on = (day: number, time: string) => `2026-12-${day}T${time}:00+05:30`;

export function documentOf(file: MadeUpDocument, files: readonly MadeUpDocument[], seen: Seen) {
  const newer = files.find((one) => one.replaces === file.name);
  const versionOf = (one: MadeUpDocument): number => {
    const before = files.find((other) => other.name === one.replaces);
    return before === undefined ? 1 : versionOf(before) + 1;
  };
  const parsed = !file.parsing && file.failure === undefined;
  const states = { "nothing yet": "not_read", part: "partly_read", "no text in it": "no_text" };
  // The count of what is unread covers current files only, so the api says
  // "no_text" of every older version.
  const state = !parsed
    ? "not_parsed"
    : newer !== undefined
      ? "no_text"
      : !isClients(file)
        ? "not_a_requirement_source"
        : file.taken === undefined
          ? "read"
          : states[file.taken];
  const counted = state === "read" || state === "partly_read" || state === "not_read";
  return {
    id: idOf(file.name),
    tender_id: BID_ID,
    organization_id: seen.organisation,
    side: "client",
    doc_type: file.kind,
    filename: file.name,
    sha256: `made-up-${file.name}`,
    mime_type: null,
    file_size_bytes: 4096,
    page_count: parsed ? (file.pages ?? null) : null,
    parse_status: file.failure ? "failed" : file.parsing ? "parsing" : "parsed",
    version: versionOf(file),
    created_at: file.on,
    sheet_count: file.sheets ?? null,
    uploaded_by: `made-up-${file.by}`,
    uploaded_by_name: file.by,
    kind_set_by: null,
    kind_set_by_name: null,
    kind_set_at: null,
    extraction_state: state,
    parts_total: counted ? 40 : null,
    parts_unread: counted ? { read: 0, partly_read: 3, not_read: 40 }[state] : null,
    being_read: file.beingRead ?? false,
    failure_code: file.failure ?? null,
    failure_message: file.failure ? "The file is password-protected." : null,
    is_current: newer === undefined,
    superseded_at: newer?.on ?? null,
    supersedes_document_id: file.replaces === undefined ? null : idOf(file.replaces),
    superseded_by_document_id: newer === undefined ? null : idOf(newer.name),
  };
}

function paperOf(paper: MadeUpPaper, n: number, files: readonly MadeUpDocument[]) {
  const [name, page] = paper.asked;
  const file = files.find((one) => one.name === name);
  return {
    id: `${BID_ID}-paper-${n}`,
    tender_id: BID_ID,
    name: paper.name,
    mandatory: !paper.optional,
    status: paper.status ?? "missing",
    source_chunk_id: `${BID_ID}-chunk-${n}`,
    matched_document_id: paper.file === undefined ? null : idOf(paper.file),
    location: {
      chunk_id: `${BID_ID}-chunk-${n}`,
      document_id: idOf(name),
      document_filename: name,
      document_kind: file?.kind ?? "rfp",
      page_num: page,
      page_count: file?.pages ?? null,
      sheet_name: null,
      heading_path: [],
      text_withheld: false,
      text_restricted_to: null,
      document_superseded: files.some((one) => one.replaces === name),
    },
  };
}

const requirementsOf = (counts: Record<string, number>) =>
  Object.entries(counts).flatMap(([name, count]) =>
    Array.from({ length: count }, (_, n) => ({
      id: `${BID_ID}-${name}-${n}`,
      tender_id: BID_ID,
      rejected_at: null,
      citations: [{ chunk_id: `${BID_ID}-chunk`, document_id: idOf(name) }],
    })),
  );

const at = (rest: string) => (url: URL) => url.pathname === `/api/tenders/${BID_ID}${rest}`;

// Opens the page again on this bid's documents.
//
// `role`: as in showBid.
// `list`: the read of what the tender asks for fails, and the rest loads.
// `sends`: what the api answers a file sent to the bid. By the name of a file
// that is there: "already on this bid", with that file. Left out: a send goes to
// the real api, which knows no such bid; slowUploads (madeUpUploads.ts) keeps it
// on its way for as long as a state is checked.
export async function showDocuments(
  page: Page,
  made: DocumentsPage,
  { role, list = "all", sends }: { role?: Role; list?: "all" | "fails"; sends?: string } = {},
): Promise<void> {
  const { files, papers } = made;
  const also = async (seen: Seen) => {
    const served = () => files.map((file) => documentOf(file, files, seen));
    await page.route(at("/documents"), (route) => {
      if (route.request().method() === "GET") return route.fulfill({ json: served() });
      const there = served().find((one) => one.filename === sends);
      return there === undefined ? route.continue() : route.fulfill({ status: 200, json: there });
    });
    await page.route(at("/submission-items"), (route) =>
      list === "fails"
        ? route.fulfill({ status: 500, json: {} })
        : route.fulfill({ json: papers.map((paper, n) => paperOf(paper, n, files)) }),
    );
    await page.route(at("/requirements"), (route) =>
      route.fulfill({ json: requirementsOf(made.requirements ?? {}) }),
    );
    await page.route(
      (url) => decodeURIComponent(url.pathname).startsWith(`/api/documents/${idOf("")}`),
      (route) => {
        if (route.request().method() !== "DELETE" || made.usedBy === undefined) {
          return route.fallback();
        }
        const error = {
          code: "DOCUMENT_IN_USE",
          message: "The bid uses this document.",
          details: { used_by: made.usedBy },
        };
        return route.fulfill({ status: 409, json: { error } });
      },
    );
  };
  await showBid(page, made.bid, { role, also });
  await page.locator(".docs-now").waitFor();
}

// ---------------------------------------------------------------- the look's bid

const TENDER: MadeUpDocument = {
  name: "Tender_KMRC_ST_2026_14.pdf",
  kind: "rfp",
  pages: 212,
  by: "Asha Rao",
  on: on(14, "11:20"),
};
const CORRIGENDUM_2: MadeUpDocument = {
  name: "Corrigendum_2.pdf",
  kind: "amendment",
  pages: 6,
  by: "Rahul Sen",
  on: on(23, "10:40"),
};
export const THEIRS: MadeUpDocument[] = [
  TENDER,
  { name: "Annexure_A.pdf", kind: "annexure", pages: 56, by: "Asha Rao", on: on(14, "11:21") },
  {
    name: "Annexure_A_technical.pdf",
    kind: "annexure",
    pages: 58,
    by: "Asha Rao",
    on: on(18, "09:30"),
    replaces: "Annexure_A.pdf",
  },
  { name: "Annexure_B_forms.docx", kind: "annexure", by: "Asha Rao", on: on(14, "11:22") },
  { name: "Corrigendum_1.pdf", kind: "amendment", pages: 4, by: "Rahul Sen", on: on(19, "16:05") },
];
const FORMS: MadeUpDocument = {
  name: "Bid_forms_signed.pdf",
  kind: "bidder_document",
  pages: 9,
  by: "Asha Rao",
  on: on(21, "12:10"),
};
const POWER: MadeUpDocument = {
  name: "Power_of_attorney.pdf",
  kind: "bidder_document",
  pages: 3,
  by: "Asha Rao",
  on: on(21, "12:14"),
};
const PRICES: MadeUpDocument = {
  name: "Price_schedule.xlsx",
  kind: "pricing_workbook",
  sheets: 3,
  by: "Vikram Menon",
  on: on(17, "15:45"),
};
const OURS = [FORMS, POWER, PRICES];

const GUARANTEE: MadeUpPaper = {
  name: "Bank guarantee for the bid security",
  asked: [TENDER.name, 14],
};
const SIGNED_FORMS: MadeUpPaper = {
  name: "Signed tender forms, Annexure B",
  asked: [TENDER.name, 31],
};
const INCORPORATION: MadeUpPaper = {
  name: "Certificate of incorporation",
  asked: [TENDER.name, 12],
};
const ATTORNEY: MadeUpPaper = {
  name: "Power of attorney for whoever signs",
  status: "present",
  file: POWER.name,
  asked: [TENDER.name, 15],
};
const ACCOUNTS: MadeUpPaper = {
  name: "Audited accounts for three years",
  status: "present",
  asked: [TENDER.name, 16],
};
const MSME: MadeUpPaper = {
  name: "MSME certificate, for the fee exemption",
  optional: true,
  status: "not_applicable",
  asked: [TENDER.name, 18],
};
const PAPERS = [GUARANTEE, SIGNED_FORMS, INCORPORATION, ATTORNEY, ACCOUNTS, MSME];
// The three that were missing, in hand.
const ALL_IN_HAND: MadeUpPaper[] = [
  { ...GUARANTEE, status: "present" },
  { ...SIGNED_FORMS, status: "present", file: FORMS.name },
  { ...INCORPORATION, status: "present" },
  ATTORNEY,
  ACCOUNTS,
  MSME,
];

// The run waits at the compliance review, so the tender has been read.
const LOOK: DocumentsPage = {
  bid: BID_PAGES.yours,
  files: [...THEIRS, ...OURS],
  papers: PAPERS,
  requirements: { [TENDER.name]: 23, "Annexure_A_technical.pdf": 9 },
};

// Its run was cancelled after it had read the tender, so a new one can start.
const RUN_OVER: DocumentsPage = { ...LOOK, bid: BID_PAGES.cancelled };
const LATE: MadeUpDocument = { ...CORRIGENDUM_2, taken: "nothing yet" };

const notRead = (files: MadeUpDocument[]): MadeUpDocument[] =>
  files.map((file) => (isClients(file) ? { ...file, taken: "nothing yet" } : file));

// 60 files and 40 papers, and names as long as people give them.
// The page may break a name after "_", so this one has a stretch without any.
const LONG_NAME = `${"Drawing_of_the_signalling_layout_".repeat(4)}${"FinalCopy".repeat(9)}.pdf`;
const MANY: MadeUpDocument[] = Array.from({ length: 60 }, (_, n) => {
  const number = String(n + 1).padStart(2, "0");
  const theirs = n < 38;
  return {
    name: n === 3 ? LONG_NAME : `${theirs ? "Annexure" : "Certificate"}_${number}.pdf`,
    kind: theirs ? "annexure" : "certification_documents",
    pages: 1 + n * 7,
    by: n === 5 ? "Venkatanarasimharajuvaripeta Subrahmanyam Krishnaswamy" : "Asha Rao",
    on: on(14, `11:${String(n).padStart(2, "0")}`),
  };
});
const MANY_PAPERS: MadeUpPaper[] = Array.from({ length: 40 }, (_, n) => ({
  name: `Certificate ${n + 1} of the bidder's standing and past work`,
  asked: ["Annexure_01.pdf", n + 1],
  ...(n < 12 ? {} : { status: "present", file: `Certificate_${39 + (n % 21)}.pdf` }),
}));

// One bid for each state of the page that screens.ts checks.
export const DOCUMENTS_PAGES = {
  missing: LOOK,
  // 01 in the look, and 02.
  unreadable: {
    ...LOOK,
    files: [...LOOK.files, { ...CORRIGENDUM_2, failure: "FILE_PROTECTED" }],
  },
  // 03: a new run can start.
  late: { ...RUN_OVER, files: [...LOOK.files, LATE] },
  // The same file while the run waits at a review, and two of them.
  lateAtReview: { ...LOOK, files: [...LOOK.files, LATE] },
  twoLate: {
    ...RUN_OVER,
    files: [
      ...LOOK.files,
      LATE,
      { ...LATE, name: "Integrity_pact.pdf", kind: "annexure", on: on(23, "11:05") },
    ],
  },
  noText: {
    ...LOOK,
    files: [...LOOK.files, { ...CORRIGENDUM_2, taken: "no text in it" }],
  },
  partlyRead: { ...RUN_OVER, files: [...LOOK.files, { ...CORRIGENDUM_2, taken: "part" }] },
  // 06: the tender itself.
  inUse: {
    ...LOOK,
    usedBy: { requirement_source: 23, requirement_citation: 23, submission_item_source: 6 },
  },
  // 10.
  allInHand: { ...LOOK, papers: ALL_IN_HAND },
  optionalMissing: {
    ...LOOK,
    papers: [...ALL_IN_HAND.slice(0, 5), { ...MSME, status: undefined }],
  },
  // The power of attorney has a new version, so its paper needs another look.
  replaced: {
    ...LOOK,
    files: [
      ...LOOK.files,
      {
        ...POWER,
        name: "Power_of_attorney_stamped.pdf",
        pages: 4,
        by: "Rahul Sen",
        on: on(23, "10:40"),
        replaces: POWER.name,
      },
    ],
    papers: [...ALL_IN_HAND.slice(0, 3), { ...ATTORNEY, status: "needs_review" }, ACCOUNTS, MSME],
  },
  // An Excel file of ours that everybody can open.
  openWorkbook: {
    ...LOOK,
    files: [
      ...LOOK.files,
      { ...PRICES, name: "Rates_2026.xlsx", kind: "bidder_document", by: "Rahul Sen" },
    ],
  },
  // 11, and 12 from it.
  empty: { bid: BID_PAGES.empty, files: [], papers: [] },
  // 13.
  beforeRun: { bid: BID_PAGES.ready, files: notRead(LOOK.files), papers: [] },
  // The run is reading the client's files now.
  runReading: {
    bid: BID_PAGES.working,
    files: notRead(LOOK.files).map((file) =>
      isClients(file) && file.name !== "Annexure_A.pdf" ? { ...file, beingRead: true } : file,
    ),
    papers: [],
  },
  signedOff: { ...LOOK, bid: BID_PAGES.signedOff, files: [...LOOK.files, LATE] },
  closed: { ...LOOK, bid: BID_PAGES.closed, files: [...LOOK.files, LATE] },
  many: { ...LOOK, files: MANY, papers: MANY_PAPERS, requirements: {} },
  // The same files with eight of the papers, for a walk through it with Tab.
  sixtyFiles: { ...LOOK, files: MANY, papers: MANY_PAPERS.slice(8, 16), requirements: {} },
} satisfies Record<string, DocumentsPage>;
