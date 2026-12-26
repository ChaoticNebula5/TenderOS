import { describe, expect, it } from "vitest";

import type { FileStep, UploadFile } from "../../uploads/uploadStore";
import { doc, filesOf, ours, replacedBy } from "./testDocs";
import { placeUploads } from "./uploadPlaces";

const FILES = filesOf(doc("rfp.pdf"), ours("form.pdf"));

const upload = (
  name: string,
  at: FileStep["step"],
  overrides: Partial<UploadFile> = {},
): UploadFile => ({
  id: `up-${name}`,
  name,
  size: 1200,
  refusedHere: false,
  at: (at === "sending"
    ? { step: "sending", sent: 1, total: 2 }
    : at === "failed"
      ? { step: "failed", reason: "It was not added.", again: true }
      : { step: at }) as FileStep,
  run: 1,
  list: "client",
  ...overrides,
});
const names = (lines: { file: UploadFile; ended: string | null }[]) =>
  lines.map(({ file, ended }) => (ended === null ? file.name : `${file.name} | ${ended}`));

describe("where a file on its way is shown", () => {
  it("is the list it was given to", () => {
    const places = placeUploads(
      [upload("a.pdf", "sending"), upload("b.pdf", "waiting", { list: "ours" })],
      FILES,
      null,
    );
    expect(names(places.client)).toEqual(["a.pdf"]);
    expect(names(places.ours)).toEqual(["b.pdf"]);
    expect(places.coming).toBe(2);
    // Given on another page of the app: the client's, where the api's guess
    // puts most of them.
    const elsewhere = upload("c.pdf", "sending", { list: undefined });
    expect(names(placeUploads([elsewhere], FILES, null).client)).toEqual(["c.pdf"]);
  });

  it("is under the row of the file it replaces, though that has been replaced since", () => {
    const newer = upload("rfp v3.pdf", "sending", {
      replaces: { documentId: "id-rfp.pdf", name: "rfp.pdf" },
    });
    const files = filesOf(...replacedBy(doc("rfp.pdf"), "rfp v2.pdf"));
    const places = placeUploads([newer], files, null);
    expect(names(places.under.get("id-rfp.pdf")!)).toEqual(["rfp v3.pdf"]);
    expect(places.client).toEqual([]);
    // That file has left the bid: its line is still somewhere.
    expect(names(placeUploads([newer], [], null).client)).toEqual(["rfp v3.pdf"]);
  });

  it("is the open question of the paper it was added for, the last one given", () => {
    const first = upload("first.pdf", "failed", { list: "ours", forItem: "i1" });
    const second = upload("second.pdf", "sending", { list: "ours", forItem: "i1" });
    const open = placeUploads([first, second], FILES, "i1");
    expect(open.forItem).toBe(second);
    expect(names(open.ours)).toEqual(["first.pdf"]);
    // The question is closed: its line is in the list.
    const closed = placeUploads([second], FILES, null);
    expect(closed.forItem).toBeNull();
    expect(names(closed.ours)).toEqual(["second.pdf"]);
  });
});

describe("once it has arrived", () => {
  it("keeps its line until the bid's files have it, and then its row takes over", () => {
    const added = upload("new.pdf", "added", { documentId: "id-new.pdf" });
    const before = placeUploads([added], FILES, null);
    expect(names(before.client)).toEqual(["new.pdf"]);
    expect(before.coming).toBe(1);
    expect(before.over).toEqual([]);

    const after = placeUploads([added], filesOf(doc("rfp.pdf"), doc("new.pdf")), null);
    expect(after.client).toEqual([]);
    expect(after.coming).toBe(0);
    expect(after.over).toEqual(["up-new.pdf"]);
  });

  it("stays to say that it is in the other list, or was here already", () => {
    const places = placeUploads(
      [
        upload("form.pdf", "added", { documentId: "id-form.pdf" }),
        upload("copy.pdf", "already", { documentId: "id-form.pdf" }),
        upload("rfp copy.pdf", "already", { documentId: "id-rfp.pdf" }),
      ],
      FILES,
      null,
    );
    expect(names(places.client)).toEqual([
      "form.pdf | Added, under What is ours",
      "copy.pdf | Already on this bid, under What is ours",
      "rfp copy.pdf | Already on this bid",
    ]);
    expect(places.coming).toBe(0);
    expect(places.over).toEqual([]);
  });

  it("says nothing more for a newer version, or a file for a paper", () => {
    const places = placeUploads(
      [
        upload("form.pdf", "already", { documentId: "id-form.pdf", forItem: "i1" }),
        upload("rfp.pdf", "added", {
          documentId: "id-rfp.pdf",
          replaces: { documentId: "id-rfp.pdf", name: "rfp.pdf" },
        }),
      ],
      FILES,
      null,
    );
    expect(places.over).toEqual(["up-form.pdf", "up-rfp.pdf"]);
    expect([places.client, places.ours, places.under.size]).toEqual([[], [], 0]);
  });

  it("keeps the line of one that was not added, and does not count it as coming", () => {
    const places = placeUploads([upload("a.pdf", "failed")], FILES, null);
    expect(names(places.client)).toEqual(["a.pdf"]);
    expect(places.coming).toBe(0);
  });
});
