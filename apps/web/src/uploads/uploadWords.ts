import type { Batch, UploadFile } from "./uploadStore";
import { UPLOAD_LIMIT_MB } from "./uploadLimit";

// Every word the uploads show or say: the drop zone, each file's line on
// Home's card, the line under the header, the status region, and what a
// session's end leaves on the login page. None of them says that the
// requirements are taken when a file arrives: the run takes them, and only
// once it is started.

const MIB = 1024 * 1024;

// A file's size, in the api's units (uploadLimit.ts): megabytes to a tenth,
// with no ".0", then whole kilobytes, then bytes (uploadWords.test.ts).
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  if (bytes < MIB) return `${Math.round(bytes / 1024)} KB`;
  const tenths = Math.round((bytes / MIB) * 10) / 10;
  return `${Number.isInteger(tenths) ? tenths : tenths.toFixed(1)} MB`;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

// ------------------------------------------------------------ the drop zone

// Holds a word to what follows it, so "Word (.docx)", "Excel (.xlsx)" and the
// limit with its unit never break across two lines. Named, not written as an
// escape before the unit: uploadLimit.test.ts would read the escape's last
// digit as a size written into the code.
const NBSP = "\u00a0";

export const DROP_HERE = "Drop the tender documents here";
export const CHOOSE = "Choose the tender documents";
export const FORMATS = `PDF, Word${NBSP}(.docx) or Excel${NBSP}(.xlsx), up to ${UPLOAD_LIMIT_MB}${NBSP}MB each.`;
export const dropTo = (bid: string) => `Drop to add them to ${bid}`;
// Only when the browser says how many are being dragged.
export const draggedCount = (n: number) => plural(n, "file", "files");

// ------------------------------------------------------------ why a file was not added

// Checked in the browser, before anything is sent (checkFile.ts). Each reason
// is said two ways: "was not sent" for a file given to a bid that exists, and
// "will not be sent" for one New bid holds until its bid is created.
const WAS_NOT_SENT = "was not sent";
const WILL_NOT_BE_SENT = "will not be sent";

const typeWords = (how: string) =>
  `TenderOS takes PDF, Word (.docx) and Excel (.xlsx) files. This one ${how}.`;
const emptyWords = (how: string) => `This file is empty. It ${how}.`;
function sizeWords(bytes: number, how: string): string {
  const size = formatFileSize(bytes);
  // A size that rounds to the limit would say the file is the limit, and too
  // large for it. It is just over: the file, or the file with the form it is
  // sent in.
  if (size === `${UPLOAD_LIMIT_MB} MB`) {
    return `This file is just over the ${UPLOAD_LIMIT_MB} MB TenderOS takes. It ${how}.`;
  }
  return `This file is ${size}, and TenderOS takes up to ${UPLOAD_LIMIT_MB} MB. It ${how}.`;
}

export const NOT_SENT_TYPE = typeWords(WAS_NOT_SENT);
export const NOT_SENT_EMPTY = emptyWords(WAS_NOT_SENT);
export const notSentSize = (bytes: number) => sizeWords(bytes, WAS_NOT_SENT);

export const WILL_NOT_SEND_TYPE = typeWords(WILL_NOT_BE_SENT);
export const WILL_NOT_SEND_EMPTY = emptyWords(WILL_NOT_BE_SENT);
export const willNotSendSize = (bytes: number) => sizeWords(bytes, WILL_NOT_BE_SENT);

// The api's answer, by status. A 401 reaches here only when the sign-in could
// not be renewed and the session goes on (the refresh got no answer): when the
// refresh is refused, the session ends and the login page says which files
// did not arrive. A 5xx reaches here only when the bid's documents show the
// file is not on it (uploadStore.ts).
export function notAddedFor(status: number): string {
  if (status >= 500) return "TenderOS had a problem taking this file. It was not added.";
  switch (status) {
    case 400:
      return "This file is empty. It was not added.";
    case 401:
      return "TenderOS could not renew your sign-in just then. It was not added.";
    case 403:
      return "Your role cannot add documents to this bid.";
    case 404:
      return "This bid is no longer there.";
    case 408:
      return "The file took too long to reach TenderOS. It was not added.";
    case 413:
      return `This file is larger than ${UPLOAD_LIMIT_MB} MB. It was not added.`;
    case 415:
      return "This file's contents are not a PDF, Word or Excel file, or the file is damaged. It was not added.";
    case 429:
      return "TenderOS was busy and is still busy. Try again in a minute.";
    default:
      return `TenderOS could not add this file (${status}).`;
  }
}

// The api's answer to a replacement (the Bid page's "Replace the file"), by
// its code and then its status. What an upload is refused for by status is
// said the same way, with "replaced" for "added".
export function notReplacedFor(status: number, code: string | null): string {
  switch (code) {
    case "DOCUMENT_RESTRICTED":
      return "Your role cannot replace this file.";
    case "DOCUMENT_SUPERSEDED":
      return "This file has already been replaced. The page shows the newer one.";
    case "DOCUMENT_DUPLICATE":
      return "That file is already on this bid.";
    case "DOCUMENT_BEING_READ":
      return "TenderOS is reading this file for requirements. It can be replaced once that ends.";
    case "PRICING_CHECK_RUNNING":
      return "TenderOS is checking the pricing. The workbook can be replaced once that ends.";
    case "DOCUMENT_KIND_INVALID":
      return "A pricing workbook can only be replaced by an Excel (.xlsx) file.";
    case "SUBMISSION_PACK_BUILDING":
      return "TenderOS is making the submission pack. The file can be replaced once that ends.";
  }
  if (status >= 500) return "TenderOS had a problem taking this file. It was not replaced.";
  switch (status) {
    case 403:
      return "Your role cannot replace this file.";
    case 404:
      return "This file is no longer on the bid.";
    case 429:
      return notAddedFor(status);
    case 400:
    case 401:
    case 408:
    case 413:
    case 415:
      return notAddedFor(status).replace("It was not added.", "It was not replaced.");
    default:
      // Never the upload's own last words here: they say "add".
      return `TenderOS could not replace the file (${status}).`;
  }
}

// The refusals that waiting can change: the same file sent again later may
// be taken, so the line keeps its "Try again".
export const REPLACE_LATER: ReadonlySet<string> = new Set([
  "DOCUMENT_BEING_READ",
  "PRICING_CHECK_RUNNING",
  "SUBMISSION_PACK_BUILDING",
]);

export const DROPPED_WHILE_SENDING = "The connection dropped while the file was being sent.";
export const DROPPED_BEFORE_ANSWER = "The connection dropped before TenderOS answered.";
export const NOT_KNOWN =
  "The connection dropped before TenderOS answered, and the bid's documents could not be read to see whether it arrived.";

// ------------------------------------------------------------ each file's line

export function fileStatus(file: UploadFile): string {
  const { at } = file;
  switch (at.step) {
    case "waiting":
      return "Waiting";
    case "sending":
      return `${percentOf(at.sent, at.total)}% of ${formatFileSize(file.size)}`;
    case "checking":
      return "Checking the file";
    case "busy":
      return `TenderOS is busy. Sending again in ${plural(at.seconds, "second", "seconds")}`;
    case "settling":
      return "Checking whether it arrived";
    case "added":
      return file.replaces === undefined ? "Added" : "Replaced";
    case "already":
      return "Already on this bid";
    case "failed":
      return failedPill(file);
  }
}

// The pill of a file that did not arrive: a replacement was not replaced.
export const failedPill = (file: UploadFile) =>
  file.replaces === undefined ? "Not added" : "Not replaced";

// A bid's files going now are all replacements: the Bid page then says so in
// place of "Its documents are going in".
export const allReplacements = (batch: Batch) => {
  const going = thisRun(batch);
  return going.length > 0 && going.every((file) => file.replaces !== undefined);
};

// Whole numbers that never say 100 before the last byte has gone.
export function percentOf(sent: number, total: number): number {
  if (total <= 0) return 0;
  return sent >= total ? 100 : Math.min(99, Math.floor((sent / total) * 100));
}

// ------------------------------------------------------------ the card

// The files a batch sends, without those the browser refused.
export const sendable = (batch: Batch) => batch.files.filter((file) => !file.refusedHere);
// Those of the run going now (Batch.run): what "Adding 3", "Sending 2 of 3"
// and the bar count. Files that ended before it, such as the others while one
// is tried again, are not counted.
export const thisRun = (batch: Batch) => sendable(batch).filter((file) => file.run === batch.run);
export const isFinished = (file: UploadFile) =>
  file.at.step === "added" || file.at.step === "already" || file.at.step === "failed";
// New to the bid. A file already there is not counted as added: its line says
// "Already on this bid".
const newCount = (batch: Batch) => batch.files.filter((file) => file.at.step === "added").length;

// While files go, this run's alone; once all have ended, every line on the card.
export function cardTitle(batch: Batch): string {
  if (!batch.files.every(isFinished)) {
    return `Adding ${plural(thisRun(batch).length, "document", "documents")}`;
  }
  const added = newCount(batch);
  if (added > 0) return `${plural(added, "document", "documents")} added`;
  if (batch.files.every((file) => file.at.step === "already")) return "Already on this bid";
  return "No documents added";
}

// Under the title once every file is done, and only when one is new to the bid:
// the files already there are being read, or were read, already.
// starters: "A bid manager or an admin", for a person who cannot start the run.
export function doneSentence(batch: Batch, starters: string | null): string | null {
  const added = newCount(batch);
  if (added === 0 || !batch.files.every(isFinished)) return null;
  const them = added === 1 ? "it" : "them";
  const who = starters === null ? "" : ` ${starters} starts the run.`;
  return `TenderOS is reading ${them} now. Starting the run takes the requirements from ${them}.${who}`;
}

// ------------------------------------------------------------ the line under the header

// "Sending 2 of 3 to Port operations platform", with the share of the file
// being sent beside it, or "checking the file" once every byte of it has gone.
// Null when nothing of this batch is on its way. Counts this run's files.
export function lineWords(batch: Batch): { words: string; percent: number | null } | null {
  const files = thisRun(batch);
  const at = files.findIndex((file) => !isFinished(file) && file.at.step !== "waiting");
  if (at < 0) return null;
  const file = files[at];
  const which = `${at + 1} of ${files.length}`;
  switch (file.at.step) {
    case "sending":
      return {
        words: `Sending ${which} to ${batch.bidName}`,
        percent: percentOf(file.at.sent, file.at.total),
      };
    case "checking":
      return { words: `Sending ${which} to ${batch.bidName} · checking the file`, percent: null };
    case "busy":
      return {
        words: `TenderOS is busy. Sending ${which} to ${batch.bidName} again in ${plural(file.at.seconds, "second", "seconds")}`,
        percent: null,
      };
    default:
      return { words: `Checking whether ${which} reached ${batch.bidName}`, percent: null };
  }
}

// How much of a batch has gone, from 0 to 1, by bytes: a file done, being
// checked or settled counts whole. Counts this run's files.
export function batchShare(batch: Batch): number {
  const files = thisRun(batch);
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total === 0) return 0;
  const gone = files.reduce((sum, file) => {
    const { at } = file;
    if (at.step === "waiting" || at.step === "busy") return sum;
    if (at.step === "sending") return sum + file.size * (at.total > 0 ? at.sent / at.total : 0);
    return sum + file.size;
  }, 0);
  return Math.min(1, gone / total);
}

// ------------------------------------------------------------ the status region

export const saidAtStart = (name: string, bid: string) => `Sending ${name} to ${bid}.`;

export function saidAtEnd(file: UploadFile, bid: string): string | null {
  if (file.replaces !== undefined) {
    const old = file.replaces.name;
    switch (file.at.step) {
      case "added":
        return `${file.name} replaced ${old} on ${bid}.`;
      case "already":
        return `${file.name} is already on ${bid}.`;
      case "failed":
        return `${file.name} did not replace ${old} on ${bid}. ${file.at.reason}`;
      default:
        return null;
    }
  }
  switch (file.at.step) {
    case "added":
      return `${file.name} added to ${bid}.`;
    case "already":
      return `${file.name} is already on ${bid}.`;
    case "failed":
      return `${file.name} was not added to ${bid}. ${file.at.reason}`;
    default:
      return null;
  }
}

// ------------------------------------------------------------ the bid's own page

// On the bid's documents page, for this tab's files to that bid. The line
// under the header shows each file's progress, and why one was not added;
// these say what it means for the page's list and for starting a run.

// Where the list will be, while nothing has arrived and files are coming.
export function arrivingSoon(count: number): string {
  const coming =
    count === 1
      ? "1 file is on its way, and shows"
      : `${count} files are on their way, and each shows`;
  return `No documents have arrived yet. ${coming} here once it is added.`;
}

// On the Bid page, beside "Start the run", for files that were not added.
// They do not hold the run: it may be that the bid does not need them. (Why
// the start is held while files still go is the Bid page's own sentence,
// bid/bidWords.ts.)
export function startWithout(names: readonly string[]): string {
  return names.length === 1
    ? `${names[0]} was not added to this bid. A run started now will not read it.`
    : `${listOf(names)} were not added to this bid. A run started now will not read them.`;
}

// ------------------------------------------------------------ after the session ended

// On the login page, for the files the session's end left: those that never
// reached the bid (waiting, being sent, or not added), and those whose every
// byte had gone with no answer yet.
export function leftBehindWords({
  notSent,
  maybe,
}: {
  notSent: readonly string[];
  maybe: readonly string[];
}): string[] {
  const words: string[] = [];
  if (notSent.length > 0) {
    const them = notSent.length === 1 ? "it" : "them";
    words.push(`${listOf(notSent)} did not arrive. Add ${them} again once you are signed in.`);
  }
  if (maybe.length > 0) {
    const them = maybe.length === 1 ? "it" : "them";
    const did = maybe.length === 1 ? "it" : "they";
    words.push(
      `${listOf(maybe)} had been sent when the session ended, and TenderOS may have added ${them}. Check the bid's documents to see whether ${did} arrived.`,
    );
  }
  return words;
}

function listOf(names: readonly string[]): string {
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
