import { describe, expect, it } from "vitest";
import { checkFile, checkHeldFile } from "./checkFile";
import { MAX_FILE_BYTES } from "./uploadLimit";

// The checks made in the browser before a file is sent, in both wordings: for
// a file given to a bid that exists, and for one New bid still holds. The
// files are made up; a large one is a small file whose size is set, so no
// test builds megabytes.

function file(name: string, size: number): File {
  const made = new File(["x"], name);
  Object.defineProperty(made, "size", { value: size });
  return made;
}

const CASES: [string, File, RegExp | null][] = [
  ["a PDF", file("rfp.pdf", 1200), null],
  ["a Word file, its ending in capitals", file("Scope.DOCX", 1200), null],
  ["an Excel file", file("boq.xlsx", 1200), null],
  ["a file at the limit", file("rfp.pdf", MAX_FILE_BYTES), null],
  ["a picture", file("photo.png", 1200), /^TenderOS takes PDF, Word \(\.docx\) and Excel/],
  ["an old Word file", file("scope.doc", 1200), /^TenderOS takes PDF/],
  ["a file with no ending", file("rfp", 1200), /^TenderOS takes PDF/],
  ["an empty PDF", file("rfp.pdf", 0), /^This file is empty\./],
  ["a PDF one byte over", file("rfp.pdf", MAX_FILE_BYTES + 1), /^This file is just over/],
  ["a large PDF", file("rfp.pdf", 64 * 1024 * 1024), /^This file is 64 MB, and TenderOS takes/],
];

describe.each(CASES)("%s", (_what, made, reason) => {
  it("has the same answer held as given: sent or not", () => {
    expect(checkFile(made) === null).toBe(reason === null);
    expect(checkHeldFile(made) === null).toBe(reason === null);
  });

  if (reason !== null) {
    it("says why, in the past once given and in the future while held", () => {
      expect(checkFile(made)).toMatch(reason);
      expect(checkHeldFile(made)).toMatch(reason);
      expect(checkFile(made)).toMatch(/ was not sent\.$/);
      expect(checkHeldFile(made)).toMatch(/ will not be sent\.$/);
    });
  }
});

describe("a file with two faults", () => {
  it("is refused for its type first, then for being empty", () => {
    expect(checkHeldFile(file("photo.png", 0))).toMatch(/^TenderOS takes PDF/);
  });
});
