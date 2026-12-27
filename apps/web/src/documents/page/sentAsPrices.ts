import type { DocumentResponse } from "../../api/client";
import type { UploadFile } from "../../uploads/uploadStore";
import { wasThereAs } from "./itemWords";

// The files this page sent as the price workbook, and whether the bid still has
// each open to everyone.
//
// The api keeps the kind of a file that is on the bid already. So a file sent
// as the price workbook can come back as open as it was: chosen in "Which file
// is it?", given again to "What is ours", or put in its own place. Its row then
// offers to keep it to the pricing roles, until that is done or the page is
// left. Nothing is stored: the page holds the list.

export interface SentAsPrices {
  // The upload, because one file can be sent twice.
  uploadId: string;
  documentId: string;
  // The bid has had it closed since. If somebody opens it after that, it is
  // open on purpose, and the page says nothing more.
  closed: boolean;
  // The paper whose question it was added in, while that question is open: it
  // has the same button (ItemQuestion.tsx).
  askedIn: string | null;
}

// The list as it is now: what has arrived since, and what has been closed.
// `before` itself when nothing changed, so that a page can hold it in state.
export function sentAsPrices(
  before: readonly SentAsPrices[],
  uploads: readonly UploadFile[],
  docs: readonly DocumentResponse[],
  openItem: string | null,
): readonly SentAsPrices[] {
  const known = new Set(before.map(({ uploadId }) => uploadId));
  const arrived = uploads.flatMap((file): SentAsPrices[] =>
    file.kind !== "pricing_workbook" || file.documentId === undefined || known.has(file.id)
      ? []
      : [
          {
            uploadId: file.id,
            documentId: file.documentId,
            closed: false,
            askedIn: file.forItem ?? null,
          },
        ],
  );
  let changed = arrived.length > 0;
  const now = [...before, ...arrived].map((one) => {
    const kind = docs.find((doc) => doc.id === one.documentId)?.doc_type;
    const closed = one.closed || (kind !== undefined && !isOpen(kind));
    const askedIn = one.askedIn === openItem ? one.askedIn : null;
    if (closed === one.closed && askedIn === one.askedIn) return one;
    changed = true;
    return { ...one, closed, askedIn };
  });
  return changed ? now : before;
}

const isOpen = (kind: string) => wasThereAs("pricing_workbook", kind) === "open";

// Whether the file's row offers to keep it to the pricing roles.
export const offersToClose = (sent: readonly SentAsPrices[], doc: DocumentResponse) =>
  isOpen(doc.doc_type) &&
  sent.some((one) => one.documentId === doc.id && !one.closed && one.askedIn === null);
