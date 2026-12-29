import { describe, expect, it } from "vitest";
import type { DocumentResponse } from "../api/client";
import { plain } from "../bid/wordParts";
import { doc, failed, ours, replacedBy } from "../documents/page/testDocs";
import { fileSays, inOrder, missedLead, tenderSays } from "./missedWords";
import type { Reader } from "./missedWords";
import { givenFiles, longRuns, longestRun, markedPages } from "./pagesGiven";
import { ASHA, VIKRAM, place, requirement, setAside } from "./testRequirements";

// Which pages gave a requirement, and every sentence that is said of it
// (pagesGiven.ts and missedWords.ts). Every file is made up.

const at = (filename: string, page_num: number | null = 3) =>
  place({ document_id: `id-${filename}`, document_filename: filename, page_num });

// One requirement from each of these pages.
const from = (filename: string, ...pages: (number | null)[]) =>
  pages.map((page, n) =>
    requirement(`TECH-${filename.length}${n}`, { citations: [at(filename, page)] }),
  );

const says = (file: DocumentResponse, all = from(file.filename, 1, 2)) => {
  const { gave, words, opens, strip, isNews } = fileSays(givenFiles([file], all)[0]);
  return { gave, words: plain(words), opens: opens.map((one) => one.words), strip, isNews };
};

describe("a run of pages that gave none", () => {
  it.each([
    ["nine pages, though a quarter", 36, [10, 19, 28], []],
    ["ten, and a quarter", 40, [11, 12, 21, 31], [{ from: 1, to: 10 }]],
    ["ten, just under a quarter", 41, [11, 12, 21, 31, 32], []],
    ["eleven at the end", 22, [2, 5, 8, 11], [{ from: 12, to: 22 }]],
    ["every page marked", 3, [1, 2, 3], []],
  ])("%s", (_what, count, marked, runs) => {
    expect(longRuns(count, marked)).toEqual(runs);
  });

  it("names two in the look's tender, and the longest is the first", () => {
    const marked = [9, 11, 24, 128, 140];
    const runs = longRuns(212, marked);
    expect(runs).toEqual([
      { from: 25, to: 127 },
      { from: 141, to: 212 },
    ]);
    expect(longestRun(runs)).toEqual({ from: 25, to: 127 });
    expect(longestRun([])).toBeNull();
  });

  it("the first of two as long", () => {
    expect(
      longestRun([
        { from: 1, to: 10 },
        { from: 12, to: 21 },
      ]),
    ).toEqual({ from: 1, to: 10 });
  });

  it("each marked page once, in order, those of ones set aside too", () => {
    const all = [
      requirement("A-1", { citations: [at("t.pdf", 9), at("t.pdf", 2), at("other.pdf", 5)] }),
      setAside("A-2", { citations: [at("t.pdf", 4), at("t.pdf", 9)] }),
    ];
    expect(markedPages(all, "id-t.pdf")).toEqual([2, 4, 9]);
  });
});

describe("what is said of a file", () => {
  const tender = (overrides: Partial<DocumentResponse> = {}) =>
    doc("t.pdf", { page_count: 212, ...overrides });

  it("one that was set aside came from it too", () => {
    const all = [...from("t.pdf", 9), setAside("TECH-9", { citations: [at("t.pdf", 11)] })];
    expect(says(tender(), all).gave).toBe("2 requirements");
  });

  it("read whole, with two long runs", () => {
    expect(says(tender(), from("t.pdf", 9, 24, 128, 140))).toEqual({
      gave: "4 requirements",
      words: "No requirement came from p. 25 to 127, or from p. 141 to 212.",
      opens: ["Open p. 25", "Open p. 141"],
      strip: {
        count: 212,
        marked: [9, 24, 128, 140],
        runs: [
          { from: 25, to: 127 },
          { from: 141, to: 212 },
        ],
      },
      isNews: true,
    });
  });

  it("read whole, with no long run", () => {
    expect(says(doc("t.pdf", { page_count: 4 }))).toMatchObject({
      gave: "2 requirements",
      words: "",
      strip: { count: 4, marked: [1, 2], runs: [] },
      isNews: false,
    });
  });

  it("no run is named where a place has no page: it could be on any", () => {
    expect(says(tender(), from("t.pdf", 9, null))).toMatchObject({ words: "", opens: [] });
  });

  it("nothing came from it", () => {
    expect(says(tender(), [])).toMatchObject({
      gave: null,
      words: "No requirement came from this file.",
      opens: ["Open the file"],
      strip: { marked: [], runs: [] },
      isNews: true,
    });
    // Of one page there is nothing to draw, and a browser shows no Word file.
    expect(says(tender({ page_count: 1 }), []).strip).toBeNull();
    expect(says(doc("Forms.docx", { page_count: null }), []).opens).toEqual(["Download the file"]);
  });

  it.each([
    ["Forms.docx", "A Word file has no page numbers to show."],
    ["Rates.xlsx", "An Excel file has sheets and no pages."],
  ])("%s", (name, words) => {
    const file = doc(name, { page_count: null });
    expect(says(file, from(name, null))).toEqual({
      gave: "1 requirement",
      words,
      opens: [],
      strip: null,
      isNews: false,
    });
  });

  it.each<[string, Partial<DocumentResponse>, string]>([
    [
      "in part",
      { extraction_state: "partly_read", parts_total: 14, parts_unread: 2 },
      "TenderOS has not read all of this file. 2 of 14 parts are left, and a new run reads them once this one has ended.",
    ],
    [
      "in part, one left",
      { extraction_state: "partly_read", parts_total: 14, parts_unread: 1 },
      "TenderOS has not read all of this file. 1 of 14 parts is left, and a new run reads it once this one has ended.",
    ],
    [
      "not yet",
      { extraction_state: "not_read" },
      "TenderOS has not read this file yet. Sending the review back does not read it. A new run does, once this one has ended.",
    ],
    [
      "no text in it",
      { extraction_state: "no_text" },
      "TenderOS found no text in this file, so nothing could come from it. Read it yourself.",
    ],
    [
      "still being opened",
      { parse_status: "parsing", extraction_state: "not_parsed" },
      "TenderOS is still opening this file.",
    ],
    ["nobody knows", { extraction_state: null }, ""],
  ])("read: %s", (_how, overrides, words) => {
    // Of none of them is it said that no requirement came from a page.
    const said = says(tender(overrides), from("t.pdf", 9));
    expect(said.words).toBe(words);
    expect(said.strip?.runs ?? []).toEqual([]);
  });

  it("could not be opened: its kind says whose it is", () => {
    const [file] = givenFiles([failed("t.pdf")], []);
    expect(fileSays(file)).toMatchObject({ toDocuments: true, isNews: true });
    expect(plain(fileSays(file).words)).toBe(
      "TenderOS could not open this file, so nothing came from it.",
    );
  });

  it("replaced: the new version's own state, and how many came from the one before", () => {
    const docs = replacedBy(doc("old.pdf"), "new.pdf", { extraction_state: "not_read" });
    const all = [
      ...from("old.pdf", 1, 2),
      requirement("A-9", { citations: [at("new.pdf", 1), at("old.pdf", 1)] }),
    ];
    const [file, ...none] = givenFiles(docs, all);
    expect(none).toEqual([]);
    expect(file).toMatchObject({ gave: 1, gaveBefore: 2, read: "not_read" });
    expect(plain(fileSays(file).words)).toMatch(
      / 2 requirements came from the version before it\.$/,
    );
  });

  it("leaves out what is ours, though a requirement points at it", () => {
    expect(givenFiles([ours("Profile.pdf")], from("Profile.pdf", 1))).toEqual([]);
  });

  it("puts the news first, and else keeps the order they came in", () => {
    const docs = ["a.pdf", "b.pdf", "c.pdf"].map((name, n) =>
      doc(name, { page_count: 4, created_at: `2026-12-1${n}T05:00:00Z` }),
    );
    const files = givenFiles(docs, [...from("a.pdf", 1), ...from("c.pdf", 1)]);
    expect(inOrder(files).map(({ file }) => file.doc.filename)).toEqual([
      "b.pdf",
      "a.pdf",
      "c.pdf",
    ]);
  });
});

describe("the sentence under the heading", () => {
  const people = [ASHA, VIKRAM].map(({ id, name }) => ({
    user_id: id,
    display_name: name,
    role: "bid_manager",
  }));
  const read = givenFiles([doc("t.pdf")], from("t.pdf", 1));
  const unread = givenFiles([doc("t.pdf", { extraction_state: "not_read" })], []);
  const lead = (reader: Reader, files = read) => missedLead(files, reader);

  it("to a person who may send it back", () => {
    expect(lead({ can: "send", deciders: people })).toBe(
      "Each mark is a page a requirement came from. If a page that matters has none, send the review back with a note, and TenderOS reads the documents again.",
    );
  });

  it("and promises nothing of a file that was not read", () => {
    expect(lead({ can: "send", deciders: people }, unread)).toBe(
      "If a page that matters has none, send the review back with a note, and TenderOS reads again what it has read.",
    );
  });

  it.each([
    ["was read in part", doc("a.pdf", { extraction_state: "partly_read" })],
    ["could not be opened", failed("a.pdf")],
    ["has no text", doc("a.pdf", { extraction_state: "no_text" })],
    [
      "is still being opened",
      doc("a.pdf", { parse_status: "parsing", extraction_state: "not_parsed" }),
    ],
    ["the api says nothing of", doc("a.pdf", { extraction_state: null })],
  ])("nor of one that %s, beside one that was read whole", (_how, other) => {
    expect(lead({ can: "send", deciders: people }, [...read, ...givenFiles([other], [])])).toBe(
      "Each mark is a page a requirement came from. If a page that matters has none, send the review back with a note, and TenderOS reads again what it has read.",
    );
  });

  it("explains the marks only where there is one", () => {
    // Its strip is there, and empty.
    const none = givenFiles([doc("t.pdf", { page_count: 9 })], []);
    expect(fileSays(none[0]).strip).toMatchObject({ count: 9, marked: [] });
    for (const can of ["send", "decide", "tell"] as const) {
      expect(lead({ can, deciders: people }, none)).not.toContain("Each mark");
      expect(lead({ can, deciders: people }, [...none, ...read])).toContain("Each mark");
    }
  });

  it("with no send-back left", () => {
    expect(lead({ can: "decide", deciders: people })).toMatch(
      /read it yourself before you finish\. This run has no send-back left\.$/,
    );
  });

  it("to a person who may not decide", () => {
    expect(lead({ can: "tell", deciders: people })).toMatch(
      /Where a page that matters has none, tell Asha Rao or Vikram Menon\.$/,
    );
    const many = [...people, ...people];
    for (const deciders of [[], many]) {
      expect(lead({ can: "tell", deciders })).toMatch(
        /tell somebody who can finish this review\.$/,
      );
    }
  });
});

describe("the line under the paper", () => {
  const under = (file: DocumentResponse, all = from("t.pdf", 9, 24, 128, 140)) => {
    const words = tenderSays(givenFiles([doc("An.pdf", { doc_type: "annexure" }), file], all));
    return words && plain(words);
  };
  const tender = (overrides: Partial<DocumentResponse> = {}) =>
    doc("t.pdf", { page_count: 212, ...overrides });

  it("is the longest run of the tender itself", () => {
    expect(under(tender())).toBe(
      "No requirement came from p. 25 to 127 of the tender. If one is there, TenderOS missed it.",
    );
  });

  it("or that nothing came from it at all", () => {
    expect(under(tender(), [])).toBe("No requirement came from the tender itself.");
  });

  it.each([
    ["it has no long run", tender({ page_count: 12 })],
    ["it was not read whole", tender({ extraction_state: "partly_read" })],
    ["it is another kind of file", tender({ doc_type: "annexure" })],
  ])("is not there when %s", (_why, file) => {
    expect(under(file, from("t.pdf", 3, 6, 9))).toBeNull();
  });
});
