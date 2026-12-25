import { describe, expect, it } from "vitest";

import { checkFile } from "./checkFile";
import { MAX_FILE_BYTES, UPLOAD_LIMIT_MB } from "./uploadLimit";
import type { Batch, FileStep, UploadFile } from "./uploadStore";
import {
  CHOOSE,
  DROP_HERE,
  FORMATS,
  NOT_SENT_EMPTY,
  NOT_SENT_TYPE,
  allReplacements,
  arrivingSoon,
  batchShare,
  cardTitle,
  doneSentence,
  draggedCount,
  dropTo,
  failedPill,
  fileStatus,
  formatFileSize,
  leftBehindWords,
  lineWords,
  notAddedFor,
  notReplacedFor,
  notSentSize,
  percentOf,
  saidAtEnd,
  startWithout,
} from "./uploadWords";

const MIB = 1024 * 1024;
const BID = "Port operations platform";

let ids = 0;
const file = (at: FileStep, size = 10 * MIB, refusedHere = false): UploadFile => ({
  id: `f${++ids}`,
  name: `file ${ids}.pdf`,
  size,
  refusedHere,
  at,
  run: 2,
});
// Every batch here is in its second run; a file of its first ended before it.
const batch = (...files: UploadFile[]): Batch => ({
  tenderId: "t1",
  bidName: BID,
  organizationId: "o1",
  run: 2,
  files,
});
const before = (one: UploadFile): UploadFile => ({ ...one, run: 1 });
const added: FileStep = { step: "added" };
const already: FileStep = { step: "already" };
const failed: FileStep = { step: "failed", reason: "It was damaged.", again: true };
const waiting: FileStep = { step: "waiting" };

describe("the browser's check before sending", () => {
  const sized = (bytes: number, name = "rfp.pdf") => new File([new Uint8Array(bytes)], name);

  it.each(["rfp.pdf", "annexure.docx", "boq.xlsx", "RFP.PDF", "Boq.XLSX", "v1.2.final.pdf"])(
    "takes %s",
    (name) => {
      expect(checkFile(sized(10, name))).toBeNull();
    },
  );

  it.each(["notes.txt", "data.csv", "scan.jpg", "README", "rfp.pdf.zip", "rfp.", ".pdfx"])(
    "refuses %s by its type",
    (name) => {
      expect(checkFile(sized(10, name))).toBe(NOT_SENT_TYPE);
    },
  );

  it("refuses an empty file, which the api answers 400", () => {
    expect(checkFile(sized(0))).toBe(NOT_SENT_EMPTY);
  });

  it("calls an empty file of another type the wrong type", () => {
    expect(checkFile(sized(0, "notes.txt"))).toBe(NOT_SENT_TYPE);
  });

  it("takes the largest file the limit leaves room for, and not one byte more", () => {
    expect(checkFile(sized(MAX_FILE_BYTES))).toBeNull();
    expect(checkFile(sized(MAX_FILE_BYTES + 1))).toBe(notSentSize(MAX_FILE_BYTES + 1));
  });
});

describe("a size", () => {
  it.each<[number, string]>([
    [1, "1 byte"],
    [12, "12 bytes"],
    [1023, "1023 bytes"],
    [1024, "1 KB"],
    [640 * 1024, "640 KB"],
    [MIB, "1 MB"],
    [Math.round(18.2 * MIB), "18.2 MB"],
    [Math.round(6.04 * MIB), "6 MB"],
    [UPLOAD_LIMIT_MB * MIB, `${UPLOAD_LIMIT_MB} MB`],
  ])("of %i bytes reads %s", (bytes, words) => {
    expect(formatFileSize(bytes)).toBe(words);
  });

  it("over the limit says both sizes", () => {
    expect(notSentSize(61 * MIB)).toBe(
      `This file is 61 MB, and TenderOS takes up to ${UPLOAD_LIMIT_MB} MB. It was not sent.`,
    );
  });

  it.each([MAX_FILE_BYTES + 1, UPLOAD_LIMIT_MB * MIB, UPLOAD_LIMIT_MB * MIB + 40_000])(
    "that rounds to the limit, %i bytes, never says the file is the size it may be",
    (bytes) => {
      expect(notSentSize(bytes)).toBe(
        `This file is just over the ${UPLOAD_LIMIT_MB} MB TenderOS takes. It was not sent.`,
      );
    },
  );
});

describe("the drop zone's words", () => {
  it("read the limit from its one setting", () => {
    // Non-breaking spaces hold "Word (.docx)", "Excel (.xlsx)" and the size whole.
    expect(FORMATS).toBe(
      `PDF, Word\u00a0(.docx) or Excel\u00a0(.xlsx), up to ${UPLOAD_LIMIT_MB}\u00a0MB each.`,
    );
    expect(FORMATS.match(/\u00a0/g)).toHaveLength(3);
    expect(DROP_HERE).toBe("Drop the tender documents here");
    expect(CHOOSE).toBe("Choose the tender documents");
  });

  it("name the bid a drop goes to, and how many files when the browser says", () => {
    expect(dropTo(BID)).toBe("Drop to add them to Port operations platform");
    expect(draggedCount(1)).toBe("1 file");
    expect(draggedCount(3)).toBe("3 files");
  });
});

describe("a file's line", () => {
  it.each<[FileStep, string]>([
    [waiting, "Waiting"],
    [{ step: "sending", sent: 0, total: 100 }, "0% of 18.2 MB"],
    [{ step: "sending", sent: 64, total: 100 }, "64% of 18.2 MB"],
    [{ step: "sending", sent: 999, total: 1000 }, "99% of 18.2 MB"],
    [{ step: "checking" }, "Checking the file"],
    [{ step: "busy", seconds: 20 }, "TenderOS is busy. Sending again in 20 seconds"],
    [{ step: "busy", seconds: 1 }, "TenderOS is busy. Sending again in 1 second"],
    [{ step: "settling" }, "Checking whether it arrived"],
    [added, "Added"],
    [already, "Already on this bid"],
    [failed, "Not added"],
  ])("reads %j as %s", (at, words) => {
    expect(fileStatus(file(at, Math.round(18.2 * MIB)))).toBe(words);
  });

  it("never says 100% before the last byte, nor more", () => {
    expect(percentOf(99_999, 100_000)).toBe(99);
    expect(percentOf(100_000, 100_000)).toBe(100);
    expect(percentOf(120, 100)).toBe(100);
    expect(percentOf(5, 0)).toBe(0);
  });
});

describe("the card", () => {
  it.each<[string, Batch, string]>([
    ["one sending", batch(file({ step: "sending", sent: 1, total: 2 })), "Adding 1 document"],
    ["three", batch(file(added), file({ step: "checking" }), file(waiting)), "Adding 3 documents"],
    // A file the browser refused is not one being added.
    [
      "two and one refused",
      batch(file(waiting), file(waiting), file(failed, 0, true)),
      "Adding 2 documents",
    ],
    ["done, one", batch(file(added)), "1 document added"],
    // Only the files new to the bid count; the one already there says so on
    // its own line.
    ["done, one new of three", batch(file(added), file(already), file(failed)), "1 document added"],
    ["done, two new", batch(file(added), file(added), file(already)), "2 documents added"],
    ["done, all already there", batch(file(already), file(already)), "Already on this bid"],
    ["done, none", batch(file(failed), file(failed, 0, true)), "No documents added"],
    ["done, one there and one not added", batch(file(already), file(failed)), "No documents added"],
    // While a file is tried again, the files that ended before it are not
    // counted; once it ends, every line is.
    [
      "one tried again of three",
      batch(before(file(added)), file(waiting), before(file(failed))),
      "Adding 1 document",
    ],
    [
      "done, one tried again of three",
      batch(before(file(added)), file(added), before(file(failed))),
      "2 documents added",
    ],
  ])("is titled for %s", (_case, files, title) => {
    expect(cardTitle(files)).toBe(title);
  });

  it("says, once done, that TenderOS reads the new files and the run takes the requirements", () => {
    expect(doneSentence(batch(file(added), file(added)), null)).toBe(
      "TenderOS is reading them now. Starting the run takes the requirements from them.",
    );
    // One new, one there already: "it", for the one new.
    expect(doneSentence(batch(file(added), file(already)), null)).toBe(
      "TenderOS is reading it now. Starting the run takes the requirements from it.",
    );
  });

  it("says nothing of reading when every file was there already", () => {
    expect(doneSentence(batch(file(already), file(already)), null)).toBeNull();
    expect(doneSentence(batch(file(already), file(failed)), "An admin")).toBeNull();
  });

  it("adds who starts the run for a person who cannot", () => {
    expect(doneSentence(batch(file(added)), "A bid manager or an admin")).toBe(
      "TenderOS is reading it now. Starting the run takes the requirements from it. " +
        "A bid manager or an admin starts the run.",
    );
  });

  it("says nothing of reading while a file is on its way, or when none arrived", () => {
    expect(doneSentence(batch(file(added), file(waiting)), null)).toBeNull();
    expect(doneSentence(batch(file(failed)), null)).toBeNull();
  });
});

describe("the line under the header", () => {
  it("names which file of how many goes to which bid, and the file's share", () => {
    const sending = batch(
      file(added),
      file({ step: "sending", sent: 64, total: 100 }),
      file(waiting),
    );
    expect(lineWords(sending)).toEqual({ words: `Sending 2 of 3 to ${BID}`, percent: 64 });
  });

  it("counts only the files that are sent", () => {
    const sending = batch(file(failed, 0, true), file({ step: "sending", sent: 1, total: 4 }));
    expect(lineWords(sending)).toEqual({ words: `Sending 1 of 1 to ${BID}`, percent: 25 });
  });

  it("counts only this run's files, not those that ended before it", () => {
    const again = batch(
      before(file(added, 30)),
      file({ step: "sending", sent: 25, total: 100 }, 40),
      before(file(failed, 30)),
    );
    expect(lineWords(again)).toEqual({ words: `Sending 1 of 1 to ${BID}`, percent: 25 });
    expect(batchShare(again)).toBeCloseTo(0.25);
  });

  it("says the file is being checked once every byte has gone, not 100%", () => {
    expect(lineWords(batch(file(added), file({ step: "checking" })))).toEqual({
      words: `Sending 2 of 2 to ${BID} · checking the file`,
      percent: null,
    });
  });

  it("says a wait for a busy api, and a check for a lost answer, with no share", () => {
    expect(lineWords(batch(file({ step: "busy", seconds: 20 })))).toEqual({
      words: `TenderOS is busy. Sending 1 of 1 to ${BID} again in 20 seconds`,
      percent: null,
    });
    expect(lineWords(batch(file(added), file({ step: "settling" })))).toEqual({
      words: `Checking whether 2 of 2 reached ${BID}`,
      percent: null,
    });
  });

  it("has nothing to say of a bid with nothing on its way", () => {
    expect(lineWords(batch(file(added), file(failed)))).toBeNull();
    expect(lineWords(batch(file(waiting)))).toBeNull();
  });

  it("draws the whole batch by bytes", () => {
    const half = batch(
      file(added, 30),
      file({ step: "sending", sent: 50, total: 100 }, 20),
      file(waiting, 50),
    );
    expect(batchShare(half)).toBeCloseTo(0.4);
    expect(batchShare(batch(file(added, 10), file(failed, 0, true)))).toBe(1);
  });
});

describe("the status region", () => {
  it("says each ending, with the reason for one not added", () => {
    expect(saidAtEnd(file(added), BID)).toMatch(
      /^file \d+\.pdf added to Port operations platform\.$/,
    );
    expect(saidAtEnd(file(already), BID)).toMatch(/ is already on Port operations platform\.$/);
    expect(saidAtEnd(file(failed), BID)).toMatch(
      / was not added to Port operations platform\. It was damaged\.$/,
    );
    expect(saidAtEnd(file({ step: "sending", sent: 1, total: 2 }), BID)).toBeNull();
  });
});

describe("why the api did not add a file", () => {
  it.each<[number, string]>([
    [400, "This file is empty. It was not added."],
    // Only with the session going on: the refresh got no answer.
    [401, "TenderOS could not renew your sign-in just then. It was not added."],
    [403, "Your role cannot add documents to this bid."],
    [404, "This bid is no longer there."],
    [413, `This file is larger than ${UPLOAD_LIMIT_MB} MB. It was not added.`],
    [
      415,
      "This file's contents are not a PDF, Word or Excel file, or the file is damaged. It was not added.",
    ],
    [408, "The file took too long to reach TenderOS. It was not added."],
    [422, "TenderOS could not add this file (422)."],
    [429, "TenderOS was busy and is still busy. Try again in a minute."],
    [409, "TenderOS could not add this file (409)."],
    // A 5xx, once the bid's documents show the file is not on it. No code.
    [500, "TenderOS had a problem taking this file. It was not added."],
    [503, "TenderOS had a problem taking this file. It was not added."],
  ])("for %i: %s", (status, words) => {
    expect(notAddedFor(status)).toBe(words);
  });
});

describe("the bid's own page, for this tab's files to it", () => {
  it("says files are on their way where the list will be", () => {
    expect(arrivingSoon(1)).toBe(
      "No documents have arrived yet. 1 file is on its way, and shows here once it is added.",
    );
    expect(arrivingSoon(3)).toBe(
      "No documents have arrived yet. 3 files are on their way, and each shows here once it is added.",
    );
  });

  it("names the files that were not added, and what a run started now will miss", () => {
    expect(startWithout(["a.pdf"])).toBe(
      "a.pdf was not added to this bid. A run started now will not read it.",
    );
    expect(startWithout(["a.pdf", "b.docx"])).toBe(
      "a.pdf and b.docx were not added to this bid. A run started now will not read them.",
    );
    expect(startWithout(["a.pdf", "b.docx", "c.xlsx"])).toBe(
      "a.pdf, b.docx and c.xlsx were not added to this bid. A run started now will not read them.",
    );
  });
});

describe("what a session's end leaves on the login page", () => {
  it("names the files that did not arrive, and those that may have", () => {
    expect(leftBehindWords({ notSent: ["a.pdf", "b.docx", "c.xlsx"], maybe: ["d.pdf"] })).toEqual([
      "a.pdf, b.docx and c.xlsx did not arrive. Add them again once you are signed in.",
      "d.pdf had been sent when the session ended, and TenderOS may have added it. Check the bid's documents to see whether it arrived.",
    ]);
    expect(leftBehindWords({ notSent: [], maybe: ["d.pdf", "e.pdf"] })).toEqual([
      "d.pdf and e.pdf had been sent when the session ended, and TenderOS may have added them. Check the bid's documents to see whether they arrived.",
    ]);
    expect(leftBehindWords({ notSent: ["a.pdf"], maybe: [] })).toEqual([
      "a.pdf did not arrive. Add it again once you are signed in.",
    ]);
    expect(leftBehindWords({ notSent: [], maybe: [] })).toEqual([]);
  });
});

// A file sent as a newer version of one of the bid's documents (the Bid
// page's "Replace the file").
const replacing = (one: UploadFile): UploadFile => ({
  ...one,
  replaces: { documentId: "doc-1", name: "Annexure B.pdf" },
});

describe("why the api did not replace a file", () => {
  it.each<[number, string, string]>([
    [403, "DOCUMENT_RESTRICTED", "Your role cannot replace this file."],
    [
      409,
      "DOCUMENT_SUPERSEDED",
      "This file has already been replaced. The page shows the newer one.",
    ],
    [409, "DOCUMENT_DUPLICATE", "That file is already on this bid."],
    [
      409,
      "DOCUMENT_BEING_READ",
      "TenderOS is reading this file for requirements. It can be replaced once that ends.",
    ],
    [
      409,
      "PRICING_CHECK_RUNNING",
      "TenderOS is checking the pricing. The workbook can be replaced once that ends.",
    ],
    [
      422,
      "DOCUMENT_KIND_INVALID",
      "A pricing workbook can only be replaced by an Excel (.xlsx) file.",
    ],
    [
      409,
      "SUBMISSION_PACK_BUILDING",
      "TenderOS is making the submission pack. The file can be replaced once that ends.",
    ],
  ])("for %i %s: %s", (status, code, words) => {
    expect(notReplacedFor(status, code)).toBe(words);
  });

  it.each<[number, string]>([
    [403, "Your role cannot replace this file."],
    [404, "This file is no longer on the bid."],
    // A 5xx, once the bid's documents show the file is not on it. No code.
    [500, "TenderOS had a problem taking this file. It was not replaced."],
    [503, "TenderOS had a problem taking this file. It was not replaced."],
    // No sentence of its own: the status, in a replacement's words.
    [409, "TenderOS could not replace the file (409)."],
    [422, "TenderOS could not replace the file (422)."],
    [410, "TenderOS could not replace the file (410)."],
    [418, "TenderOS could not replace the file (418)."],
  ])("for %i with no code: %s", (status, words) => {
    expect(notReplacedFor(status, null)).toBe(words);
  });

  it("never says add of a replacement, whatever the status", () => {
    for (let status = 400; status < 600; status += 1) {
      expect(notReplacedFor(status, null)).not.toMatch(/\badd(ed)?\b/);
    }
  });

  it("goes by the status when the code is one it has no sentence for", () => {
    expect(notReplacedFor(409, "SOMETHING_NEW")).toBe("TenderOS could not replace the file (409).");
    expect(notReplacedFor(404, "SOMETHING_NEW")).toBe("This file is no longer on the bid.");
  });

  // What an upload is refused for by status, said of a replacement.
  it.each<[number, string]>([
    [400, "This file is empty. It was not replaced."],
    [401, "TenderOS could not renew your sign-in just then. It was not replaced."],
    [408, "The file took too long to reach TenderOS. It was not replaced."],
    [413, `This file is larger than ${UPLOAD_LIMIT_MB} MB. It was not replaced.`],
    [
      415,
      "This file's contents are not a PDF, Word or Excel file, or the file is damaged. It was not replaced.",
    ],
    [429, "TenderOS was busy and is still busy. Try again in a minute."],
  ])("for %i, the upload's sentence with replaced for added: %s", (status, words) => {
    expect(notReplacedFor(status, null)).toBe(words);
  });
});

describe("a replacement's line", () => {
  it("reads Replaced where an added file reads Added", () => {
    expect(fileStatus(file(added))).toBe("Added");
    expect(fileStatus(replacing(file(added)))).toBe("Replaced");
  });

  it("reads Not replaced where an added file reads Not added, on the line and the pill", () => {
    expect(failedPill(file(failed))).toBe("Not added");
    expect(failedPill(replacing(file(failed)))).toBe("Not replaced");
    expect(fileStatus(replacing(file(failed)))).toBe("Not replaced");
  });

  it.each<[FileStep, string]>([
    [waiting, "Waiting"],
    [{ step: "sending", sent: 64, total: 100 }, "64% of 18.2 MB"],
    [{ step: "checking" }, "Checking the file"],
    [{ step: "busy", seconds: 20 }, "TenderOS is busy. Sending again in 20 seconds"],
    [{ step: "settling" }, "Checking whether it arrived"],
    [already, "Already on this bid"],
  ])("reads %j as an upload's does: %s", (at, words) => {
    expect(fileStatus(replacing(file(at, Math.round(18.2 * MIB))))).toBe(words);
  });
});

describe("a bid whose files going now are all replacements", () => {
  it("is one with a replacement on its way and nothing else", () => {
    expect(allReplacements(batch(replacing(file(waiting))))).toBe(true);
    expect(
      allReplacements(
        batch(replacing(file({ step: "sending", sent: 1, total: 2 })), replacing(file(waiting))),
      ),
    ).toBe(true);
  });

  it("is not one with an added file among them", () => {
    expect(allReplacements(batch(replacing(file(waiting)), file(waiting)))).toBe(false);
    expect(allReplacements(batch(file(waiting)))).toBe(false);
  });

  it("is not one with no file at all", () => {
    expect(allReplacements(batch())).toBe(false);
  });

  it("counts this run's files alone, not those that ended before it", () => {
    expect(allReplacements(batch(before(file(added)), replacing(file(waiting))))).toBe(true);
    expect(allReplacements(batch(before(replacing(file(added))), file(waiting)))).toBe(false);
  });

  it("does not count a file the browser refused, which is never sent", () => {
    expect(allReplacements(batch(replacing(file(failed, 0, true))))).toBe(false);
    expect(allReplacements(batch(replacing(file(waiting)), file(failed, 0, true)))).toBe(true);
  });
});

describe("the status region, for a replacement", () => {
  it("says which file it replaced once it has", () => {
    const one = replacing(file(added));
    expect(saidAtEnd(one, BID)).toBe(
      `${one.name} replaced Annexure B.pdf on Port operations platform.`,
    );
  });

  it("says which file it did not replace, and why", () => {
    const one = replacing(file(failed));
    expect(saidAtEnd(one, BID)).toBe(
      `${one.name} did not replace Annexure B.pdf on Port operations platform. It was damaged.`,
    );
  });

  it("says the same bytes are already on the bid, and nothing while it is on its way", () => {
    const one = replacing(file(already));
    expect(saidAtEnd(one, BID)).toBe(`${one.name} is already on Port operations platform.`);
    expect(saidAtEnd(replacing(file({ step: "sending", sent: 1, total: 2 })), BID)).toBeNull();
    expect(saidAtEnd(replacing(file(waiting)), BID)).toBeNull();
  });
});
