import type { BidDocumentKind, DocumentResponse } from "../../api/client";
import type { FileList } from "../../uploads/uploadStore";

// The Documents page reads every version of every file in one answer. This file
// turns that into what the page shows: one row for each file, in one of two
// lists, in an order that keeps still.

// The kinds a run takes requirements from. Every other kind is ours, one this
// page does not know included.
const CLIENT_KINDS: ReadonlySet<string> = new Set<BidDocumentKind>([
  "rfp",
  "amendment",
  "clarification",
  "annexure",
  "unclassified",
]);

// Which list a file is in follows its kind, never where it was dropped.
export const listOfKind = (kind: string): FileList => (CLIENT_KINDS.has(kind) ? "client" : "ours");

// The kinds not everybody may open (apps/api, redaction.py).
const CLOSED_KINDS: ReadonlySet<string> = new Set<BidDocumentKind>([
  "pricing_workbook",
  "resume",
  "employee_master",
]);
export const everyoneOpens = (kind: string) => !CLOSED_KINDS.has(kind);

// Whether an older version got its closed kind with its file, and not while it
// was the current one (apps/api, _closed_with_its_file). Nobody can say what an
// older version is, so a kind set once it was replaced came with the file. The
// api keeps the two times a millisecond apart or more when it did not.
export const closedWithItsFile = (older: DocumentResponse) =>
  !everyoneOpens(older.doc_type) &&
  older.kind_set_at != null &&
  older.superseded_at != null &&
  Date.parse(older.kind_set_at) >= Date.parse(older.superseded_at);

export const isCurrent = (doc: DocumentResponse) => doc.is_current !== false;

export interface PageFile {
  // The current version.
  doc: DocumentResponse;
  // The versions before it, the newest first.
  older: DocumentResponse[];
  // The first version's id: the same through every replacement and removal, so
  // it is what the row is known by.
  firstId: string;
  list: FileList;
}

// The bid's files, in the order they first came. A newer version stands where
// its first version stood, though its own row is new.
export function pageFiles(docs: readonly DocumentResponse[]): PageFile[] {
  const byId = new Map(docs.map((doc) => [doc.id, doc]));
  const cameAt = new Map<string, string>();
  const files = docs.filter(isCurrent).map((doc): PageFile => {
    const older: DocumentResponse[] = [];
    // `seen`: an answer that pointed in a circle would never end.
    const seen = new Set([doc.id]);
    let before = doc.supersedes_document_id ?? null;
    while (before !== null && !seen.has(before)) {
      const version = byId.get(before);
      if (version === undefined) break;
      seen.add(before);
      older.push(version);
      before = version.supersedes_document_id ?? null;
    }
    const first = older.at(-1) ?? doc;
    cameAt.set(first.id, first.created_at);
    return { doc, older, firstId: first.id, list: listOfKind(doc.doc_type) };
  });
  const at = (file: PageFile) => Date.parse(cameAt.get(file.firstId)!);
  return files.sort((a, b) => at(a) - at(b));
}

// The current version of the file a document belongs to: itself, or the newest
// one that came after it. Null when it is not on the bid.
export function currentOf(files: readonly PageFile[], documentId: string): DocumentResponse | null {
  const file = files.find(
    ({ doc, older }) => doc.id === documentId || older.some((one) => one.id === documentId),
  );
  return file?.doc ?? null;
}

// ------------------------------------------------------------ an order that keeps still

// The order of a list: what was there keeps its place, what has gone leaves,
// and what is new joins at the end. The first time, `first` puts them in order.
export function keepOrder<T>(
  before: readonly string[] | null,
  now: readonly T[],
  idOf: (one: T) => string,
  first: (one: T) => number,
): string[] {
  if (before === null) {
    // A stable sort: within one rank the api's own order stays.
    return [...now].sort((a, b) => first(a) - first(b)).map(idOf);
  }
  const ids = now.map(idOf);
  const here = new Set(ids);
  const kept = before.filter((id) => here.has(id));
  const known = new Set(kept);
  return [...kept, ...ids.filter((id) => !known.has(id))];
}

// The things of a list, in an order kept beside them.
export function inOrder<T>(
  order: readonly string[],
  now: readonly T[],
  idOf: (one: T) => string,
): T[] {
  const byId = new Map(now.map((one) => [idOf(one), one]));
  return order.flatMap((id) => {
    const one = byId.get(id);
    return one === undefined ? [] : [one];
  });
}
