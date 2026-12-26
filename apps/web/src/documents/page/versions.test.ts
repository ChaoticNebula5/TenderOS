import { describe, expect, it } from "vitest";

import { doc, ours, replacedBy } from "./testDocs";
import { currentOf, inOrder, keepOrder, listOfKind, pageFiles } from "./versions";

describe("which list a file is in", () => {
  it.each(["rfp", "amendment", "clarification", "annexure", "unclassified"])(
    "%s is the client's",
    (kind) => expect(listOfKind(kind)).toBe("client"),
  );
  it.each([
    "bidder_document",
    "certification_documents",
    "resume",
    "employee_master",
    "pricing_workbook",
    // One the page does not know: never read as the client's words.
    "capability_statement",
  ])("%s is ours", (kind) => expect(listOfKind(kind)).toBe("ours"));
});

describe("pageFiles", () => {
  const [first, second] = replacedBy(doc("rfp.pdf"), "rfp v2.pdf");
  const [secondOld, third] = replacedBy(second, "rfp v3.pdf");
  const late = doc("late.pdf", { created_at: "2026-12-16T05:00:00Z" });

  it("is one row for each file, with its older versions, the newest first", () => {
    const [file, ...more] = pageFiles([first, secondOld, third]);
    expect(more).toEqual([]);
    expect(file.doc.filename).toBe("rfp v3.pdf");
    expect(file.older.map((one) => one.filename)).toEqual(["rfp v2.pdf", "rfp.pdf"]);
  });

  it("knows a file by its first version, through every replacement", () => {
    const before = pageFiles([doc("rfp.pdf")])[0].firstId;
    expect(pageFiles([first, second])[0].firstId).toBe(before);
    expect(pageFiles([first, secondOld, third])[0].firstId).toBe(before);
  });

  it("keeps a newer version where its first version stood", () => {
    // The api's own order has the new version's row last.
    expect(pageFiles([first, late, second]).map((file) => file.doc.filename)).toEqual([
      "rfp v2.pdf",
      "late.pdf",
    ]);
  });

  it("ends where a version is not in the answer, and never runs in a circle", () => {
    expect(pageFiles([second])[0].older).toEqual([]);
    const a = doc("a.pdf", { supersedes_document_id: "id-b.pdf" });
    const b = doc("b.pdf", { is_current: false, supersedes_document_id: "id-a.pdf" });
    expect(pageFiles([a, b])[0].older.map((one) => one.filename)).toEqual(["b.pdf"]);
  });

  it("takes an answer from before versions existed as current", () => {
    const old = { ...ours("form.pdf"), is_current: undefined };
    expect(pageFiles([old])).toHaveLength(1);
  });

  it("finds the current version from any of a file's ids", () => {
    const files = pageFiles([first, secondOld, third]);
    for (const id of [first.id, second.id, third.id]) {
      expect(currentOf(files, id)?.filename).toBe("rfp v3.pdf");
    }
    expect(currentOf(files, "gone")).toBeNull();
  });
});

describe("an order that keeps still", () => {
  interface One {
    id: string;
    rank: number;
  }
  const one = (id: string, rank = 2): One => ({ id, rank });
  const keep = (before: string[] | null, now: One[]) =>
    keepOrder(
      before,
      now,
      ({ id }) => id,
      ({ rank }) => rank,
    );

  it("is by rank the first time, the api's order inside each", () => {
    expect(keep(null, [one("a"), one("b", 0), one("c", 1), one("d", 0)])).toEqual([
      "b",
      "d",
      "c",
      "a",
    ]);
  });

  it("then moves nothing, whatever its rank becomes", () => {
    expect(keep(["b", "a"], [one("a", 0), one("b", 2)])).toEqual(["b", "a"]);
  });

  it("drops what has gone and puts what is new at the end", () => {
    expect(keep(["b", "a"], [one("new", 0), one("a")])).toEqual(["a", "new"]);
  });

  it("gives the things themselves, in that order", () => {
    const things = [one("a"), one("b")];
    expect(inOrder(["b", "gone", "a"], things, ({ id }) => id)).toEqual([things[1], things[0]]);
  });
});
