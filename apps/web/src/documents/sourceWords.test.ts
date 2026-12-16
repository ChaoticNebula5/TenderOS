import { describe, expect, it } from "vitest";
import { changedWords, isPdf, openWords, placeInFile, projectWords } from "./sourceWords";
import type { DocumentPlace } from "./sourceWords";

const pdf: DocumentPlace = { document_id: "d", document_filename: "RFP.pdf" };
const sheet: DocumentPlace = { document_id: "d", document_filename: "Rates.xlsx" };
const word: DocumentPlace = { document_id: "d", document_filename: "Scope.docx" };

describe("where in a file", () => {
  it.each([
    ["a page", { ...pdf, page_num: 67 }, "p. 67"],
    ["a page of a known number", { ...pdf, page_num: 67, page_count: 240 }, "p. 67 of 240"],
    ["a sheet", { ...sheet, sheet_name: "Rates" }, "sheet Rates"],
    ["headings", { ...word, heading_path: ["6 Eligibility", "6.2"] }, "6 Eligibility › 6.2"],
    ["only the file", pdf, null],
    ["no headings", { ...word, heading_path: [] }, null],
    ["nulls, as the API sends them", { ...pdf, page_num: null, sheet_name: null }, null],
  ])("%s", (_name, place, words) => {
    expect(placeInFile(place)).toBe(words);
  });
});

describe("the button that opens it", () => {
  it.each([
    ["a page of a PDF", { ...pdf, page_num: 67 }, true, "Open p. 67 in the document"],
    ["a PDF", pdf, true, "Open the document"],
    ["a PDF in capitals", { ...pdf, document_filename: "RFP.PDF" }, true, "Open the document"],
    // Only a PDF has pages, so the page decides it, whatever the file is called.
    [
      "a page, with no ending on the name",
      { ...pdf, document_filename: "Tender", page_num: 2 },
      true,
      "Open p. 2 in the document",
    ],
    ["a sheet", sheet, false, "Download the document"],
    [
      "a name that only holds .pdf",
      { ...word, document_filename: "a.pdf.docx" },
      false,
      "Download the document",
    ],
  ])("%s", (_name, place, viewed, words) => {
    expect(isPdf(place)).toBe(viewed);
    expect(openWords(place)).toBe(words);
  });
});

describe("what has become of the source", () => {
  it.each([
    ["nothing", {}, null],
    ["the file was replaced", { document_superseded: true }, "replaced by a newer version"],
    ["the text has gone", { no_longer_in_file: true }, "no longer in the file"],
    [
      "both",
      { document_superseded: true, no_longer_in_file: true },
      "This file has been replaced by a newer version.",
    ],
  ])("%s", (_name, change, words) => {
    const said = changedWords({ ...pdf, ...change });
    if (words === null) expect(said).toBeNull();
    else expect(said).toContain(words);
  });
});

describe("a past project", () => {
  const of = (client_name: string | null, start_date: string | null, end_date: string | null) =>
    projectWords({ client_name, start_date, end_date });

  it("says the client and the years", () => {
    expect(of("KMRC", "2021-04-01", "2023-03-31")).toBe("KMRC, 2021 to 2023");
    expect(of("KMRC", "2023-04-01", "2023-11-30")).toBe("KMRC, 2023");
    expect(of("KMRC", "2021-04-01", null)).toBe("KMRC, since 2021");
    expect(of("KMRC", null, "2023-03-31")).toBe("KMRC, until 2023");
  });

  it("leaves out what is not known", () => {
    expect(of("KMRC", null, null)).toBe("KMRC");
    expect(of(null, "2021-04-01", "2023-03-31")).toBe("2021 to 2023");
    expect(of(null, null, null)).toBeNull();
  });
});
