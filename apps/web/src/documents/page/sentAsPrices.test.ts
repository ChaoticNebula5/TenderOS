import { describe, expect, it } from "vitest";

import type { UploadFile } from "../../uploads/uploadStore";
import { offersToClose, sentAsPrices } from "./sentAsPrices";
import type { SentAsPrices } from "./sentAsPrices";
import { doc, ours } from "./testDocs";

// When a file's row offers to keep it to the pricing roles. What the row then
// shows is Documents.test.tsx's.

const open = ours("rates.xlsx");
const shut = ours("rates.xlsx", { doc_type: "pricing_workbook" });

const upload = (overrides: Partial<UploadFile> = {}): UploadFile => ({
  id: "up-1",
  name: "rates.xlsx",
  size: 1200,
  refusedHere: false,
  at: { step: "already" },
  run: 1,
  list: "ours",
  kind: "pricing_workbook",
  documentId: open.id,
  ...overrides,
});
const NONE: readonly SentAsPrices[] = [];
const after = (file: UploadFile, on = [open], openItem: string | null = null) =>
  sentAsPrices(NONE, [file], on, openItem);

describe("a file sent as the price workbook", () => {
  it("gets the offer while the bid has it open, in either list", () => {
    expect(offersToClose(after(upload()), open)).toBe(true);
    const clients = doc("rates.xlsx", { doc_type: "annexure" });
    expect(offersToClose(after(upload(), [clients]), clients)).toBe(true);
  });

  it.each<[string, Partial<UploadFile>]>([
    ["was sent as another kind", { kind: "bidder_document" }],
    ["was sent with nothing said", { kind: undefined }],
    ["has not arrived", { documentId: undefined }],
    ["is another file", { documentId: "id-other.xlsx" }],
  ])("gets none when it %s", (_case, overrides) => {
    expect(offersToClose(after(upload(overrides)), open)).toBe(false);
  });

  it("gets none once it is closed, and none when somebody opens it after that", () => {
    const before = after(upload());
    const closed = sentAsPrices(before, [], [shut], null);
    expect(offersToClose(closed, shut)).toBe(false);
    const opened = sentAsPrices(closed, [], [open], null);
    expect(offersToClose(opened, open)).toBe(false);
    // Said again of the same file: a new upload, and a new offer.
    const again = sentAsPrices(opened, [upload({ id: "up-2" })], [open], null);
    expect(offersToClose(again, open)).toBe(true);
  });

  it("waits for the paper's question it was added in, which has the same button", () => {
    const file = upload({ forItem: "item-1" });
    const during = after(file, [open], "item-1");
    expect(offersToClose(during, open)).toBe(false);
    const closed = sentAsPrices(during, [], [open], null);
    expect(offersToClose(closed, open)).toBe(true);
    // Open again, the question has forgotten it, so the row keeps it.
    expect(offersToClose(sentAsPrices(closed, [], [open], "item-1"), open)).toBe(true);
    // The question of another paper does not have it either.
    expect(offersToClose(after(file, [open], "item-2"), open)).toBe(true);
  });

  it("is remembered after its line has gone, and the list is the same when nothing is new", () => {
    const before = after(upload());
    expect(sentAsPrices(before, [upload()], [open], null)).toBe(before);
    expect(sentAsPrices(before, [], [open], null)).toBe(before);
    expect(sentAsPrices(NONE, [upload({ kind: "bidder_document" })], [open], null)).toBe(NONE);
  });
});
