import { describe, expect, it } from "vitest";

import type { DocumentResponse, ExtractionState } from "../../api/client";
import {
  detailWords,
  fileRank,
  fileState,
  heldText,
  isUnread,
  maybeNotTheTender,
  sheetsBehind,
  sizeWords,
} from "./fileWords";
import type { StateFacts } from "./fileWords";
import {
  ADDS,
  EVERYTHING,
  LOOKS,
  STARTS,
  VIEW,
  doc,
  failed,
  filesOf,
  inHand,
  item,
  ours,
} from "./testDocs";

const FACTS: StateFacts = { actions: EVERYTHING, read: true, closed: false, items: [] };
const words = (file: DocumentResponse, facts: Partial<StateFacts> = {}) =>
  fileState(file, { ...FACTS, ...facts }).words;

const CLIENT = ["rfp", "amendment", "clarification", "annexure", "unclassified"];
const OURS = [
  "bidder_document",
  "certification_documents",
  "resume",
  "employee_master",
  "pricing_workbook",
  "capability_statement",
];

describe("what a file's row says of it", () => {
  it("is what it is, its size, who brought it and when", () => {
    const said = (overrides: Partial<DocumentResponse>, name = "a.pdf") =>
      heldText(detailWords(doc(name, overrides), VIEW));
    expect(said({ page_count: 212 })).toBe("The tender · 212 pages · Asha Rao, 14 Dec");
    expect(said({ doc_type: "amendment", page_count: 1, version: 2 })).toBe(
      "Corrigendum · 1 page · version 2, Asha Rao, 14 Dec",
    );
    expect(said({ uploaded_by_name: "Rahul Sen", created_at: "2026-12-18T05:10:00Z" })).toBe(
      "The tender · 12 pages · Rahul Sen, today at 10:40",
    );
    // That account is gone: the time alone.
    expect(said({ uploaded_by_name: null })).toBe("The tender · 12 pages · 14 Dec");
    expect(said({ doc_type: "capability_statement" })).toBe(
      "Our own document · 12 pages · Asha Rao, 14 Dec",
    );
  });

  it("holds a person's name and a time each in one piece", () => {
    const held = (overrides: Partial<DocumentResponse>) =>
      detailWords(doc("a.pdf", overrides), VIEW).flatMap((part) =>
        typeof part === "string" ? [] : [part.whole],
      );
    expect(held({ created_at: "2026-12-18T05:10:00Z" })).toEqual(["Asha Rao,", "today at 10:40"]);
    expect(held({ uploaded_by_name: null })).toEqual(["14 Dec"]);
  });

  it("takes today from India's calendar, on both sides of midnight", () => {
    // 18 December ends in India at 18:30 UTC.
    const at = (created_at: string, now: string) =>
      heldText(
        detailWords(doc("a.pdf", { created_at, uploaded_by_name: null }), {
          now: new Date(now),
          viewerZone: "Asia/Kolkata",
        }),
      );
    expect(at("2026-12-18T18:29:00Z", "2026-12-18T18:29:30Z")).toMatch(/today at 23:59$/);
    expect(at("2026-12-18T18:29:00Z", "2026-12-18T18:30:00Z")).toMatch(/· 18 Dec$/);
    expect(at("2026-12-18T18:30:00Z", "2026-12-18T18:31:00Z")).toMatch(/today at 00:00$/);
  });

  it("has a size without a count too", () => {
    const bare = { page_count: null, sheet_count: null };
    expect(sizeWords(doc("a.pdf", bare))).toBe("PDF");
    expect(sizeWords(doc("a.DOCX", bare))).toBe("Word file");
    expect(sizeWords(doc("a.xlsx", bare))).toBe("Excel file");
    expect(sizeWords(doc("a.xlsx", { page_count: null, sheet_count: 1 }))).toBe("1 sheet");
    expect(sizeWords(doc("a.xlsx", { page_count: null, sheet_count: 3 }))).toBe("3 sheets");
  });
});

describe("where a file stands", () => {
  it("says a failed parse and one going on before anything else", () => {
    for (const kind of [...CLIENT, ...OURS]) {
      for (const read of [true, false, null]) {
        const facts = { ...FACTS, read, actions: LOOKS };
        expect(fileState(failed("a.pdf", { doc_type: kind }), facts)).toEqual({
          words: "Could not be read",
          tone: "alarm",
        });
        for (const parse_status of ["uploaded", "queued", "parsing"]) {
          expect(words(doc("a.pdf", { doc_type: kind, parse_status }), facts)).toBe("Being read");
        }
      }
    }
  });

  it("says who can open a file this person cannot", () => {
    const state = (kind: string, actions = LOOKS) =>
      fileState(ours("a.xlsx", { doc_type: kind }), { ...FACTS, actions });
    expect(state("pricing_workbook")).toEqual({
      words: "Only pricing roles can open it",
      tone: "plain",
      locked: true,
    });
    expect(state("resume", STARTS).words).toBe("Only roles that read personal details can open it");
    expect(state("employee_master", ADDS).locked).toBe(true);
    expect(state("resume", LOOKS).locked).toBeUndefined();
    expect(state("bidder_document").locked).toBeUndefined();
  });

  it("says no text, and a run that is reading it", () => {
    const empty = doc("scan.pdf", { extraction_state: "no_text" });
    for (const read of [true, false]) {
      expect(fileState(empty, { ...FACTS, read })).toEqual({
        words: "No text in it",
        tone: "alarm",
      });
    }
    const now = doc("a.pdf", { extraction_state: "not_read", being_read: true });
    expect(fileState(now, { ...FACTS, read: false })).toEqual({
      words: "A run is reading it now",
      tone: "ink",
    });
  });

  // Every kind against every state a parsed file can have.
  const STATES: ExtractionState[] = [
    "not_parsed",
    "not_read",
    "partly_read",
    "read",
    "not_a_requirement_source",
  ];
  it.each([false, null])("is Read for every kind while a run has read nothing (%s)", (read) => {
    for (const doc_type of [...CLIENT, ...OURS]) {
      for (const extraction_state of STATES) {
        expect(words(doc("a.xlsx", { doc_type, extraction_state }), { read })).toBe("Read");
      }
    }
  });

  it.each(CLIENT)("once a run has read, a client's file is by its own state (%s)", (doc_type) => {
    const state = (extraction_state: ExtractionState, closed = false) =>
      fileState(doc("a.pdf", { doc_type, extraction_state, parts_unread: 3, parts_total: 40 }), {
        ...FACTS,
        closed,
      });
    expect(state("read")).toEqual({ words: "In the bid", tone: "plain" });
    expect(state("partly_read")).toEqual({
      words: "Partly in the bid",
      tone: "slate",
      under: "3 of 40 parts not read",
    });
    expect(state("not_read")).toEqual({ words: "Not in the bid yet", tone: "slate" });
    // A closed bid asks for nothing: no "yet", and no pill.
    expect(state("not_read", true)).toEqual({ words: "Not in the bid", tone: "plain" });
  });

  it("says partly without the counts when the api has none", () => {
    const file = doc("a.pdf", {
      extraction_state: "partly_read",
      parts_unread: null,
      parts_total: null,
    });
    expect(fileState(file, FACTS)).toEqual({ words: "Partly in the bid", tone: "slate" });
  });

  describe("a file of ours, by the pack", () => {
    const form = ours("form.pdf");
    it("goes in when a paper has it, whatever that paper says of itself", () => {
      const matched = { matched_document_id: form.id };
      for (const status of ["present", "needs_review", "missing"] as const) {
        expect(words(form, { items: [item("Form A", { status, ...matched })] })).toBe(
          "Goes in the pack",
        );
      }
      // In hand on paper: no file of the bid's goes with it.
      expect(words(form, { items: [inHand("Form A", null)] })).toBe("Not in the pack yet");
      expect(words(form)).toBe("Not in the pack yet");
      expect(words(form, { closed: true })).toBe("Not in the pack");
    });

    it("goes in by itself when it is the price workbook", () => {
      const prices = ours("prices.xlsx", { doc_type: "pricing_workbook" });
      expect(words(prices)).toBe("Goes in the pack");
      expect(words(prices, { items: null })).toBe("Goes in the pack");
    });

    it.each(["resume", "employee_master"])("invites nobody to put a %s in", (doc_type) => {
      const file = ours("people.pdf", { doc_type });
      expect(words(file)).toBe("Not in the pack");
      expect(words(file, { items: [inHand("Team", file.id)] })).toBe("Goes in the pack");
    });

    it("is only Read when the list could not be", () => {
      expect(words(form, { items: null })).toBe("Read");
    });
  });
});

describe("a price workbook no check can read", () => {
  it("is one that is not .xlsx", () => {
    expect(isUnread(ours("prices.pdf", { doc_type: "pricing_workbook" }))).toBe(true);
    expect(isUnread(ours("prices.XLSX", { doc_type: "pricing_workbook" }))).toBe(false);
    expect(isUnread(ours("prices.pdf"))).toBe(false);
  });
});

describe("Not the tender?", () => {
  const files = (second: Partial<DocumentResponse>) =>
    filesOf(
      doc("rfp.pdf"),
      doc("scope.pdf", { created_at: "2026-12-15T05:00:00Z", ...second }),
      doc("note.pdf", { doc_type: "annexure", created_at: "2026-12-16T05:00:00Z" }),
    );
  const asks = (second: Partial<DocumentResponse> = {}) => {
    const all = files(second);
    return all.filter((file) => maybeNotTheTender(file, all)).map((file) => file.doc.filename);
  };

  it("is asked of a second tender that is only a guess", () => {
    expect(asks()).toEqual(["scope.pdf"]);
  });
  it("is not asked once somebody has said it, or before it is read", () => {
    expect(asks({ kind_set_at: "2026-12-15T06:00:00Z" })).toEqual([]);
    expect(asks({ parse_status: "parsing" })).toEqual([]);
    expect(asks({ parse_status: "failed" })).toEqual([]);
    expect(asks({ doc_type: "annexure" })).toEqual([]);
  });
});

describe("the order as the page opens", () => {
  it("has what needs somebody first, and what no run has read after it", () => {
    const late = doc("late.pdf", { extraction_state: "not_read" });
    expect(fileRank(failed("a.pdf"), true)).toBe(0);
    expect(fileRank(doc("scan.pdf", { extraction_state: "no_text" }), false)).toBe(0);
    expect(fileRank(late, true)).toBe(1);
    // Before a run has read, no file is late.
    expect(fileRank(late, false)).toBe(2);
    expect(fileRank(doc("a.pdf"), true)).toBe(2);
  });
});

describe("the block of paper", () => {
  it.each([
    [null, 0],
    [4, 0],
    [24, 0],
    [25, 1],
    [58, 2],
    [199, 7],
    [212, 8],
    [400, 8],
  ])("of %s pages has %i sheets behind", (page_count, sheets) => {
    expect(sheetsBehind(doc("a.pdf", { page_count }))).toBe(sheets);
  });
});
