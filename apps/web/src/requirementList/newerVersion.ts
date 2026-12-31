import type { DocumentResponse } from "../api/client";

// What took the place of a file a requirement was read from. `next` is the
// version right after it: its day is the day the file was replaced. `current`
// is the bid's version now, which can be a later one still.
//
// Its own file because the title says the day and the paper opens the file, and
// neither is the other's.
export function newerOf(
  docs: readonly DocumentResponse[],
  documentId: string,
): { next: DocumentResponse; current: DocumentResponse } | null {
  const after = (id: string) => docs.find((doc) => doc.supersedes_document_id === id);
  const next = after(documentId);
  if (next === undefined) return null;
  let current = next;
  // `seen`: an answer that pointed in a circle would never end.
  const seen = new Set([documentId]);
  while (!seen.has(current.id)) {
    seen.add(current.id);
    const later = after(current.id);
    if (later === undefined) break;
    current = later;
  }
  return { next, current };
}
