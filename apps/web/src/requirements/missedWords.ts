import type { GateDecider } from "../api/client";
import type { Rich } from "../bid/wordParts";
import { isWorkbook } from "../documents/page/fileWords";
import { isPdf } from "../documents/sourceWords";
import { nameDeciders } from "../gates/people";
import { longestRun } from "./pagesGiven";
import type { GivenFile, PageRun } from "./pagesGiven";

// Every sentence of "Did TenderOS miss anything?" (Missed.tsx), and the line
// about it under the paper. Each says what the data proves and no more: that no
// requirement came from a page, never that nothing is on it.

export const MISSED = "Did TenderOS miss anything?";
export const FILES_FAILED = "The bid's files could not be read.";
export const WHERE_FROM = "See where they all came from";

// ------------------------------------------------------------ one file

export interface FileSays {
  // "46 requirements". Null when none came from it: that is said in bold.
  gave: string | null;
  words: Rich;
  strip: { count: number; marked: readonly number[]; runs: readonly PageRun[] } | null;
  opens: readonly { words: string; page: number | null }[];
  toDocuments: boolean;
  // Something here is for a person to look at. Those files come first.
  isNews: boolean;
}

const requirements = (count: number) => `${count} ${count === 1 ? "requirement" : "requirements"}`;

const span = ({ from, to }: PageRun) => `from p. ${from} to ${to}`;

// "from p. 25 to 127, or from p. 141 to 212"
function spans(runs: readonly PageRun[]): string {
  const words = runs.map(span);
  if (words.length < 2) return words.join("");
  return `${words.slice(0, -1).join(", ")}, or ${words[words.length - 1]}`;
}

function leftWords({ doc: { parts_unread: left, parts_total: all } }: GivenFile): string {
  if (left == null || all == null) return " A new run reads the rest once this one has ended.";
  return left === 1
    ? ` 1 of ${all} parts is left, and a new run reads it once this one has ended.`
    : ` ${left} of ${all} parts are left, and a new run reads them once this one has ended.`;
}

export function fileSays(file: GivenFile): FileSays {
  const { doc, read, gave, gaveBefore, pages, runs } = file;
  const canCount = pages !== null && pages.count > 1;
  const openIt = {
    words: isPdf({ document_id: doc.id, document_filename: doc.filename })
      ? "Open the file"
      : "Download the file",
    page: null,
  };
  const before =
    gaveBefore === 0
      ? ""
      : `${requirements(gaveBefore)} came from the ${file.isOlderTwice ? "versions" : "version"} before it.`;
  const says = (
    words: Rich,
    more: Partial<Pick<FileSays, "strip" | "opens" | "toDocuments">> = {},
  ): FileSays => ({
    gave: gave === 0 ? null : requirements(gave),
    words: before === "" ? words : words.length === 0 ? [before] : [...words, ` ${before}`],
    strip: null,
    opens: [],
    toDocuments: false,
    isNews: words.some((part) => typeof part !== "string"),
    ...more,
  });
  const strip = canCount ? { ...pages, runs } : null;

  switch (read) {
    case "read":
      if (gave === 0) {
        return says([{ b: "No requirement came from this file." }], { strip, opens: [openIt] });
      }
      if (runs.length > 0) {
        return says([{ b: `No requirement came ${spans(runs)}.` }], {
          strip,
          opens: runs.map(({ from }) => ({ words: `Open p. ${from}`, page: from })),
        });
      }
      if (pages !== null) return says([], { strip });
      if (isWorkbook(doc.filename)) return says(["An Excel file has sheets and no pages."]);
      return says(
        /\.docx?$/i.test(doc.filename) ? ["A Word file has no page numbers to show."] : [],
      );
    case "partly":
      return says([{ b: "TenderOS has not read all of this file." }, leftWords(file)], { strip });
    case "not_read":
      return says([
        { b: "TenderOS has not read this file yet." },
        " Sending the review back does not read it. A new run does, once this one has ended.",
      ]);
    case "no_text":
      return says(
        [
          { b: "TenderOS found no text in this file," },
          " so nothing could come from it. Read it yourself.",
        ],
        { opens: [openIt] },
      );
    case "failed":
      return says([{ b: "TenderOS could not open this file," }, " so nothing came from it."], {
        toDocuments: true,
      });
    case "opening":
      return says(["TenderOS is still opening this file."]);
    case "unknown":
      return says([], { strip });
  }
}

// Those with something for a person to look at first, each in the order it came.
export const inOrder = (files: readonly GivenFile[]) => {
  const said = files.map((file) => ({ file, says: fileSays(file) }));
  return [...said.filter(({ says }) => says.isNews), ...said.filter(({ says }) => !says.isNews)];
};

// ------------------------------------------------------------ under the heading

export interface Reader {
  // "send": may send the review back. "decide": may decide it, and this run has
  // no send-back left. "tell": somebody else decides.
  can: "send" | "decide" | "tell";
  deciders: readonly GateDecider[];
}

const MOST_NAMED = 3;

export function missedLead(files: readonly GivenFile[], { can, deciders }: Reader): string {
  const marks = files.map(fileSays).some(({ strip }) => strip !== null && strip.marked.length > 0)
    ? "Each mark is a page a requirement came from. "
    : "";
  if (can === "tell") {
    const who =
      deciders.length > 0 && deciders.length <= MOST_NAMED
        ? nameDeciders(deciders, null)
        : "somebody who can finish this review";
    return `${marks}Where a page that matters has none, tell ${who}.`;
  }
  if (can === "decide") {
    return `${marks}If a page that matters has none, read it yourself before you finish. This run has no send-back left.`;
  }
  // A send-back reads again what was read, and no file that came later or could
  // not be opened.
  const isAllRead = files.every(({ read }) => read === "read");
  return `${marks}If a page that matters has none, send the review back with a note, and TenderOS reads ${
    isAllRead ? "the documents again" : "again what it has read"
  }.`;
}

// ------------------------------------------------------------ under the paper

// The tender itself: the first file of that kind.
export function tenderSays(files: readonly GivenFile[]): Rich | null {
  const tender = files.find(({ doc }) => doc.doc_type === "rfp");
  if (tender === undefined || tender.read !== "read") return null;
  const run = longestRun(tender.runs);
  if (run !== null) {
    return [
      { b: `No requirement came ${span(run)} of the tender.` },
      " If one is there, TenderOS missed it.",
    ];
  }
  return tender.gave === 0 && tender.gaveBefore === 0
    ? [{ b: "No requirement came from the tender itself." }]
    : null;
}
