import { ACCEPTED_EXTENSIONS, MAX_FILE_BYTES } from "./uploadLimit";
import { NOT_SENT_EMPTY, NOT_SENT_TYPE, notSentSize } from "./uploadWords";

// What the browser can say about a file before sending it, so none of these
// spends a request: its type by its name, whether it has any bytes, and its
// size against the limit with the form's room (uploadLimit.ts). The api checks
// again, and reads the bytes too (a .pdf that is not a PDF is its 415).
//
// The reason it was not sent, or null when it can go.
export function checkFile(file: File): string | null {
  const dot = file.name.lastIndexOf(".");
  const extension = dot < 0 ? "" : file.name.slice(dot).toLowerCase();
  if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(extension)) return NOT_SENT_TYPE;
  if (file.size === 0) return NOT_SENT_EMPTY;
  if (file.size > MAX_FILE_BYTES) return notSentSize(file.size);
  return null;
}
