import { ACCEPTED_EXTENSIONS, MAX_FILE_BYTES } from "./uploadLimit";
import {
  NOT_SENT_EMPTY,
  NOT_SENT_TYPE,
  WILL_NOT_SEND_EMPTY,
  WILL_NOT_SEND_TYPE,
  notSentSize,
  willNotSendSize,
} from "./uploadWords";

// What the browser can say about a file before sending it, so none of these
// spends a request: its type by its name, whether it has any bytes, and its
// size against the limit with the form's room (uploadLimit.ts). The api checks
// again, and reads the bytes too (a .pdf that is not a PDF is its 415).

type Fault = "type" | "empty" | "size";

// The one place the three checks are made. Both sets of words below come from
// it, so a file New bid counts on its button is a file the store will send.
function faultOf(file: File): Fault | null {
  const dot = file.name.lastIndexOf(".");
  const extension = dot < 0 ? "" : file.name.slice(dot).toLowerCase();
  if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(extension)) return "type";
  if (file.size === 0) return "empty";
  if (file.size > MAX_FILE_BYTES) return "size";
  return null;
}

// The reason it was not sent, or null when it can go.
export function checkFile(file: File): string | null {
  switch (faultOf(file)) {
    case "type":
      return NOT_SENT_TYPE;
    case "empty":
      return NOT_SENT_EMPTY;
    case "size":
      return notSentSize(file.size);
    case null:
      return null;
  }
}

// The same checks for a file a page holds and has not given to the store yet
// (New bid, before its bid exists): the reason it will not be sent, or null.
export function checkHeldFile(file: File): string | null {
  switch (faultOf(file)) {
    case "type":
      return WILL_NOT_SEND_TYPE;
    case "empty":
      return WILL_NOT_SEND_EMPTY;
    case "size":
      return willNotSendSize(file.size);
    case null:
      return null;
  }
}
