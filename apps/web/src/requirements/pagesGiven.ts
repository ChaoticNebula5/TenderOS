import type { DocumentResponse, RequirementResponse } from "../api/client";
import { hasFailed, isParsing } from "../documents/page/fileWords";
import { pageFiles } from "../documents/page/versions";

// Which pages of the client's files gave a requirement, and which gave none:
// the facts behind "Did TenderOS miss anything?". missedWords.ts says them.
//
// Nothing is claimed of a page TenderOS has not read. So a run of pages is
// named only in a file that was read whole.

export interface PageRun {
  from: number;
  to: number;
}

// A shorter run is found in any tender: a cover, a list of contents.
export const RUN_FROM_PAGES = 10;
export const RUN_FROM_SHARE = 1 / 4;

// "unknown": the api did not say. Then no more is said than what came from it.
export type FileRead =
  "read" | "partly" | "not_read" | "no_text" | "failed" | "opening" | "unknown";

export interface GivenFile {
  // The current version.
  doc: DocumentResponse;
  read: FileRead;
  // Requirements with a place in it, those set aside too.
  gave: number;
  // Requirements from an older version of it, and nothing in this one.
  gaveBefore: number;
  // More than one older version.
  isOlderTwice: boolean;
  // The pages that gave one, in order. Null for a file with no pages to count.
  pages: { count: number; marked: readonly number[] } | null;
  // The long runs of pages that gave none, in order.
  runs: readonly PageRun[];
}

const placesIn = (one: RequirementResponse, documentId: string) =>
  (one.citations ?? []).filter((place) => place.document_id === documentId);

export function markedPages(
  all: readonly RequirementResponse[],
  documentId: string,
): readonly number[] {
  const pages = all.flatMap((one) =>
    placesIn(one, documentId).flatMap(({ page_num }) => (page_num == null ? [] : [page_num])),
  );
  return [...new Set(pages)].sort((a, b) => a - b);
}

export function longRuns(count: number, marked: readonly number[]): PageRun[] {
  const edges = [0, ...marked, count + 1];
  return edges.slice(1).flatMap((next, at) => {
    const run = { from: edges[at] + 1, to: next - 1 };
    const pages = run.to - run.from + 1;
    return pages >= RUN_FROM_PAGES && pages >= count * RUN_FROM_SHARE ? [run] : [];
  });
}

export const longestRun = (runs: readonly PageRun[]): PageRun | null =>
  runs.reduce<PageRun | null>(
    (longest, run) =>
      longest === null || run.to - run.from > longest.to - longest.from ? run : longest,
    null,
  );

function readOf(doc: DocumentResponse): FileRead {
  if (hasFailed(doc)) return "failed";
  if (isParsing(doc)) return "opening";
  switch (doc.extraction_state) {
    case "read":
      return "read";
    case "partly_read":
      return "partly";
    case "not_read":
      return "not_read";
    case "no_text":
      return "no_text";
    default:
      return "unknown";
  }
}

// Every file of the client's, in the order they came. Its kind decides, and not
// how far it was read: a file that could not be opened says nothing of that.
export function givenFiles(
  docs: readonly DocumentResponse[],
  all: readonly RequirementResponse[],
): GivenFile[] {
  return pageFiles(docs)
    .filter(({ list }) => list === "client")
    .map(({ doc, older }): GivenFile => {
      const from = all.filter((one) => placesIn(one, doc.id).length > 0);
      const before = all.filter(
        (one) =>
          placesIn(one, doc.id).length === 0 &&
          older.some((version) => placesIn(one, version.id).length > 0),
      );
      const read = readOf(doc);
      const count = doc.page_count;
      const pages =
        count === null
          ? null
          : { count, marked: markedPages(all, doc.id).filter((page) => page <= count) };
      // A place with no page could be on any of them.
      const isSure = from.every((one) =>
        placesIn(one, doc.id).every(({ page_num }) => page_num != null),
      );
      return {
        doc,
        read,
        gave: from.length,
        gaveBefore: before.length,
        isOlderTwice: older.length > 1,
        pages,
        // With no mark at all it is the whole file, and that is said instead.
        runs:
          read === "read" && pages !== null && isSure && pages.marked.length > 0
            ? longRuns(pages.count, pages.marked)
            : [],
      };
    });
}
