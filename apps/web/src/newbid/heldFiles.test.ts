import { describe, expect, it } from "vitest";
import { checkFile } from "../uploads/checkFile";
import { filesToSend, holdFiles, removeHeld } from "./heldFiles";

// Made-up files. `at` is the time last changed, which tells two files of one
// name and size apart.
function file(name: string, body = "%PDF-1.7", at = 1): File {
  return new File([body], name, { lastModified: at });
}

const rfp = file("rfp.pdf");
const scope = file("scope.docx");
const boq = file("boq.xlsx");
const photo = file("site photo.png");
const empty = file("empty.pdf", "");

describe("holding files", () => {
  it("keeps them in the order they came, across several drops", () => {
    const held = holdFiles(holdFiles([], [rfp, scope]), [boq]);
    expect(held.map((one) => one.file)).toEqual([rfp, scope, boq]);
  });

  it("gives each its own id", () => {
    const held = holdFiles([], [rfp, scope, boq, photo]);
    expect(new Set(held.map((one) => one.id)).size).toBe(4);
  });

  it("checks each as it is added, and keeps a refused one with its reason", () => {
    const held = holdFiles([], [rfp, photo, empty]);
    expect(held.map((one) => one.refused)).toEqual([
      null,
      "TenderOS takes PDF, Word (.docx) and Excel (.xlsx) files. This one will not be sent.",
      "This file is empty. It will not be sent.",
    ]);
  });

  it("does not hold one file twice, in one drop or the next", () => {
    const again = file("rfp.pdf");
    const held = holdFiles(holdFiles([], [rfp, again]), [rfp, again]);
    expect(held).toHaveLength(1);
  });

  it("holds two files of one name when their size or their time differs", () => {
    const longer = file("rfp.pdf", "%PDF-1.7 and more");
    const later = file("rfp.pdf", "%PDF-1.7", 2);
    expect(holdFiles([], [rfp, longer, later])).toHaveLength(3);
  });

  it("leaves the list it was given as it was", () => {
    const before = holdFiles([], [rfp]);
    const after = holdFiles(before, [scope]);
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(2);
  });
});

describe("removing a file", () => {
  it("takes out that one and keeps the rest in order", () => {
    const held = holdFiles([], [rfp, photo, boq]);
    const left = removeHeld(held, held[1].id);
    expect(left.map((one) => one.file)).toEqual([rfp, boq]);
    expect(held).toHaveLength(3);
  });

  it("lets a removed file be added again", () => {
    const held = holdFiles([], [rfp]);
    const back = holdFiles(removeHeld(held, held[0].id), [rfp]);
    expect(back.map((one) => one.file)).toEqual([rfp]);
  });
});

describe("the files that go", () => {
  it("are those with no reason against them, in order", () => {
    const held = holdFiles([], [photo, rfp, empty, boq]);
    expect(filesToSend(held)).toEqual([rfp, boq]);
  });

  it("are none when every file is refused, or none is held", () => {
    expect(filesToSend(holdFiles([], [photo, empty]))).toEqual([]);
    expect(filesToSend([])).toEqual([]);
  });

  // The store checks again as it takes them (uploadStore.ts, add). If the two
  // disagreed, the button would promise a count the store does not send.
  it("are files the upload store will take too", () => {
    const held = holdFiles([], [photo, rfp, empty, scope, boq]);
    expect(filesToSend(held).map(checkFile)).toEqual([null, null, null]);
    const refused = held.filter((one) => one.refused !== null).map((one) => one.file);
    expect(refused.every((one) => checkFile(one) !== null)).toBe(true);
  });
});
