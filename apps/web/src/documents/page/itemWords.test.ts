import { describe, expect, it } from "vitest";

import type { SubmissionItemResponse } from "../../api/client";
import {
  FILE_GONE,
  MAYBE_NOT_SAVED,
  answerFor,
  askedFor,
  changedMeanwhile,
  choiceLine,
  chosenAtFirst,
  fileChoices,
  itemRank,
  itemState,
  leaveWords,
  listLine,
  notSavedFor,
  optionalOpen,
  requiredMissing,
  requiredToLookAt,
  saveWords,
  savedWords,
  saysIt,
  wasThereAs,
} from "./itemWords";
import type { ListFacts } from "./itemWords";
import { VIEW, doc, filesOf, inHand, item, location, ours, replacedBy } from "./testDocs";

const form = ours("form.pdf");
const [oldForm, newForm] = replacedBy(form, "form v2.pdf");
const FILES = filesOf(doc("rfp.pdf"), form);
const REPLACED = filesOf(doc("rfp.pdf"), oldForm, newForm);

const toLookAt = (name: string, mandatory = true) =>
  item(name, { status: "needs_review", mandatory });
const notNeeded = (name: string, mandatory = true) =>
  item(name, { status: "not_applicable", mandatory });

describe("where a paper stands", () => {
  const state = (one: SubmissionItemResponse, files = FILES, closed = false) => {
    const { mark, strong, rest, file, asks, button } = itemState(one, files, closed);
    return {
      mark,
      words: `${strong ?? ""}${rest}`,
      file: file?.filename ?? null,
      asks,
      button,
    };
  };
  const plain = { file: null, asks: false };

  it("is missing in alarm when it is required, and not when it is optional", () => {
    expect(state(item("Form A"))).toEqual({
      ...plain,
      mark: "alarm",
      words: "Missing",
      asks: true,
      button: "We have it",
    });
    expect(state(item("Form A", { mandatory: false }))).toEqual({
      ...plain,
      mark: "plain",
      words: "Optional, not in hand",
      asks: true,
      button: "We have it",
    });
  });

  it("is in hand with its file, or on paper", () => {
    expect(state(inHand("Form A", form.id))).toEqual({
      ...plain,
      mark: "done",
      words: "In hand",
      file: "form.pdf",
      button: "Change",
    });
    expect(state(inHand("Form A", null))).toEqual({
      ...plain,
      mark: "done",
      words: "In hand, goes in on paper",
      button: "Change",
    });
  });

  it("has to be looked at when its file was replaced, whether the api marked it or not", () => {
    for (const status of ["present", "needs_review"] as const) {
      const one = item("Form A", { status, matched_document_id: form.id });
      expect(state(one, REPLACED)).toEqual({
        ...plain,
        mark: "slate",
        words: "Look at it again, its file was replaced",
        button: "Choose its file",
      });
    }
    expect(state(toLookAt("Form A"))).toMatchObject({ mark: "slate", words: "Look at it again" });
    // An optional one is never counted, so its box is plain.
    expect(state(toLookAt("Form A", false)).mark).toBe("plain");
  });

  it("says that a paper was optional only when it was", () => {
    expect(state(notNeeded("Form A"))).toMatchObject({
      mark: "faint",
      words: "Marked as not needed",
      button: "Change",
    });
    expect(state(notNeeded("Form A", false)).words).toBe("Not needed, it was optional");
  });

  it("asks nothing on a closed bid", () => {
    for (const mandatory of [true, false]) {
      expect(state(item("Form A", { mandatory }), FILES, true)).toMatchObject({
        mark: "plain",
        words: "Not ticked off",
        asks: true,
      });
      expect(state(toLookAt("Form A", mandatory), FILES, true).mark).toBe("plain");
    }
  });
});

describe("where the tender asks for it", () => {
  it.each([
    [location(), "asked for on p. 14"],
    [location({ document_superseded: true }), "asked for on p. 14 of the older file"],
    [location({ page_num: null, sheet_name: "Rates" }), "asked for on sheet Rates"],
    [
      location({ page_num: null, heading_path: ["Annexures", "Forms to be signed"] }),
      "asked for under Forms to be signed",
    ],
    [location({ page_num: null }), "asked for in rfp.pdf"],
    [null, null],
  ])("%#", (place, words) => expect(askedFor(place)).toBe(words));
});

describe("what counts", () => {
  const items = [
    item("A"),
    item("B", { mandatory: false }),
    toLookAt("C"),
    toLookAt("D", false),
    inHand("E", form.id),
    inHand("F", null),
    notNeeded("G"),
  ];
  const names = (some: SubmissionItemResponse[]) => some.map(({ name }) => name);

  it("is only what is required", () => {
    expect(names(requiredMissing(items))).toEqual(["A"]);
    expect(names(requiredToLookAt(items, FILES))).toEqual(["C"]);
    // E's file has a newer version now.
    expect(names(requiredToLookAt(items, REPLACED))).toEqual(["C", "E"]);
    expect(names(optionalOpen(items, FILES))).toEqual(["B", "D"]);
  });

  it("puts what is missing first as the page opens, then what to look at again", () => {
    expect(items.map((one) => itemRank(one, REPLACED))).toEqual([0, 2, 1, 2, 1, 2, 2]);
  });
});

describe("the line under the heading", () => {
  const line = (items: SubmissionItemResponse[] | null, more: Partial<ListFacts> = {}) =>
    listLine({
      items,
      files: FILES,
      read: true,
      reading: false,
      signedOff: false,
      closed: false,
      ...more,
    });

  it("before the list is written", () => {
    expect(line([], { read: false })).toBe(
      "TenderOS writes this list when the run has read the tender.",
    );
    expect(line([], { read: false, reading: true })).toBe("TenderOS is writing this list.");
    expect(line([], { read: null })).toBe(
      "TenderOS writes this list when the run has read the tender.",
    );
    expect(line([])).toBe("The run found nothing on this tender that it asks you to send.");
    expect(line(null)).toBe("This could not be read just now.");
  });

  it("counts what is missing and what to look at again", () => {
    expect(line([item("A")])).toBe("One is still missing. It blocks the sign-off.");
    expect(line([item("A"), item("B"), item("C")])).toBe(
      "Three are still missing. Each one blocks the sign-off.",
    );
    expect(line([item("A"), item("B"), toLookAt("C")])).toBe(
      "Two are still missing, and one needs another look. Each one blocks the sign-off.",
    );
    expect(line([item("A"), toLookAt("B"), toLookAt("C")])).toBe(
      "One is still missing, and two need another look. Each one blocks the sign-off.",
    );
    expect(line([toLookAt("A")])).toBe("One needs another look. It blocks the sign-off.");
    expect(line([toLookAt("A"), toLookAt("B")])).toBe(
      "Two need another look. Each one blocks the sign-off.",
    );
  });

  it("never counts an optional one, and never says all of it while one is open", () => {
    const optional = item("B", { mandatory: false });
    expect(line([item("A"), optional])).toBe("One is still missing. It blocks the sign-off.");
    expect(line([inHand("A", null), optional])).toBe("Nothing required is missing.");
    expect(line([inHand("A", null), toLookAt("B", false)])).toBe("Nothing required is missing.");
    expect(line([inHand("A", null), notNeeded("B", false)])).toBe("All of it is in hand.");
  });

  it("blocks nothing once signed off, and asks nothing once closed", () => {
    expect(line([item("A")], { signedOff: true })).toBe("One is still missing.");
    expect(line([toLookAt("A")], { signedOff: true })).toBe("One needs another look.");
    expect(line([item("A")], { closed: true })).toBe(
      "This bid is closed, so the list can be read and not ticked.",
    );
  });
});

describe("what is sent for each answer", () => {
  it("is exactly this, with the file always said beside present", () => {
    expect(answerFor({ kind: "file", documentId: "d1" })).toEqual({
      status: "present",
      matched_document_id: "d1",
    });
    expect(answerFor({ kind: "paper" })).toEqual({ status: "present", matched_document_id: null });
    // The api answers 422 to a file sent with either of these.
    expect(answerFor({ kind: "not_needed" })).toEqual({ status: "not_applicable" });
    expect(answerFor({ kind: "missing" })).toEqual({ status: "missing" });
    // The file goes first. Nothing is matched by itself.
    expect(answerFor({ kind: "add" })).toBeNull();
  });

  it("is known again on the list, for a save whose answer was lost", () => {
    const paper = inHand("A", null);
    expect(saysIt(paper, { status: "present", matched_document_id: null })).toBe(true);
    expect(saysIt(paper, { status: "present", matched_document_id: "d1" })).toBe(false);
    expect(saysIt(paper, { status: "missing" })).toBe(false);
    expect(saysIt(notNeeded("A"), { status: "not_applicable" })).toBe(true);
  });
});

describe("Which file is it?", () => {
  it("opens on today's answer", () => {
    expect(chosenAtFirst(item("A"), FILES)).toBeNull();
    expect(chosenAtFirst(inHand("A", form.id), FILES)).toEqual({
      kind: "file",
      documentId: form.id,
    });
    expect(chosenAtFirst(inHand("A", null), FILES)).toEqual({ kind: "paper" });
    expect(chosenAtFirst(notNeeded("A"), FILES)).toEqual({ kind: "not_needed" });
    expect(chosenAtFirst(toLookAt("A"), FILES)).toBeNull();
    expect(chosenAtFirst(inHand("A", "gone"), FILES)).toBeNull();
  });

  it("opens on the new version of a file that was replaced", () => {
    for (const status of ["present", "needs_review"] as const) {
      const one = item("A", { status, matched_document_id: form.id });
      expect(chosenAtFirst(one, REPLACED)).toEqual({ kind: "file", documentId: newForm.id });
    }
  });

  const choices = (
    one: SubmissionItemResponse,
    others: SubmissionItemResponse[],
    files = FILES,
    also: string | null = null,
  ) =>
    fileChoices(one, [one, ...others], files, also, VIEW).map(({ doc: { filename }, note }) =>
      note === null ? filename : `${filename} | ${note}`,
    );

  it("offers ours, the free ones first and the newest first, the price workbook last", () => {
    const files = filesOf(
      doc("rfp.pdf"),
      ours("taken.pdf", { created_at: "2026-12-17T05:00:00Z" }),
      ours("older.pdf", { created_at: "2026-12-15T05:00:00Z" }),
      ours("newer.pdf", { created_at: "2026-12-16T05:00:00Z" }),
      ours("prices.xlsx", {
        doc_type: "pricing_workbook",
        created_at: "2026-12-18T05:00:00Z",
      }),
      ours("cv.pdf", { doc_type: "resume" }),
      ours("people.xlsx", { doc_type: "employee_master" }),
    );
    const other = inHand("B", "id-taken.pdf");
    expect(choices(item("A"), [other], files)).toEqual([
      "newer.pdf",
      "older.pdf",
      "taken.pdf",
      "prices.xlsx | It goes in the pack already.",
    ]);
    // The one it has is first, and there whatever its kind.
    expect(choices(inHand("A", "id-cv.pdf"), [other], files)[0]).toBe("cv.pdf");
    expect(choices(inHand("A", "id-rfp.pdf"), [other], files)[0]).toBe("rfp.pdf");
    expect(choices(item("A"), [other], files, "id-rfp.pdf")[0]).toBe("rfp.pdf");
  });

  it("says that the new version is new, and since when", () => {
    const one = item("A", { status: "needs_review", matched_document_id: form.id });
    expect(choices(one, [], REPLACED)).toEqual(["form v2.pdf | The new version, added today"]);
    const [was, now] = replacedBy(form, "form v2.pdf", { created_at: "2026-12-17T05:00:00Z" });
    expect(choices(one, [], filesOf(was, now))).toEqual([
      "form v2.pdf | The new version, added on 17 Dec",
    ]);
    // For another paper it is a file like any other.
    expect(choices(item("B"), [one], REPLACED)).toEqual(["form v2.pdf"]);
  });

  it("knows a file another paper has by its newest version", () => {
    const files = filesOf(oldForm, newForm, ours("free.pdf"));
    expect(choices(item("A"), [inHand("B", oldForm.id)], files)).toEqual([
      "free.pdf",
      "form v2.pdf",
    ]);
  });

  it("says under the choices what the chosen one does", () => {
    const file = { kind: "file", documentId: "d1" } as const;
    expect(choiceLine(null, true, false)).toBe("The file you choose goes into the pack.");
    expect(choiceLine(file, true, false)).toBe("The file you choose goes into the pack.");
    expect(choiceLine({ kind: "paper" }, true, false)).toBe("The pack lists it, with no file.");
    expect(choiceLine({ kind: "not_needed" }, true, false)).toBe("It stops blocking the sign-off.");
    expect(choiceLine({ kind: "missing" }, true, false)).toBe("It blocks the sign-off again.");
    // An optional paper never blocked anything.
    expect(choiceLine({ kind: "not_needed" }, false, false)).toBeNull();
    expect(choiceLine({ kind: "missing" }, false, false)).toBeNull();
    const stands = "The sign-off stands. A pack made before this is out of date.";
    expect(choiceLine({ kind: "missing" }, true, true)).toBe(stands);
    expect(choiceLine(file, true, true)).toBe(`The file you choose goes into the pack. ${stands}`);
  });

  it("has a button for what is chosen, and a way out for where it stands", () => {
    expect(saveWords(null)).toBe("It is in hand");
    expect(saveWords({ kind: "paper" })).toBe("It is in hand");
    expect(saveWords({ kind: "not_needed" })).toBe("Save");
    expect(saveWords({ kind: "missing" })).toBe("Save");
    expect(leaveWords(item("A"))).toBe("Not yet");
    expect(leaveWords(inHand("A", null))).toBe("Leave it as it was");
  });

  it("says what a colleague made of the paper meanwhile", () => {
    const start = "Somebody has changed this since you opened it. It now says: ";
    expect(changedMeanwhile(inHand("A", form.id), FILES, false)).toBe(`${start}In hand, form.pdf.`);
    expect(changedMeanwhile(item("A"), FILES, false)).toBe(`${start}Missing.`);
  });
});

describe("after a press", () => {
  it("says what was saved, in the paper's own name", () => {
    expect(savedWords(inHand("Form A", null))).toBe("Form A is in hand.");
    expect(savedWords(item("Form A"))).toBe("Form A is marked as missing.");
    expect(savedWords(notNeeded("Form A"))).toBe("Form A is marked as not needed.");
  });

  it.each([
    [422, "SUBMISSION_ITEM_DOCUMENT_NOT_ON_BID", FILE_GONE],
    [403, null, "Your role cannot tick this list."],
    [404, null, "This is no longer on the list."],
    [429, null, "TenderOS is busy. Try again in a minute."],
    [503, null, MAYBE_NOT_SAVED],
    [null, null, MAYBE_NOT_SAVED],
    [418, null, "TenderOS could not save this (418)."],
  ])("says why it was not (%s %s)", (status, code, words) => {
    expect(notSavedFor(status, code)).toBe(words);
  });
});

describe("a file that was on the bid already", () => {
  it.each([
    // "Yes, it holds our prices", and everyone can open it.
    ["pricing_workbook", "bidder_document", "open"],
    ["pricing_workbook", "annexure", "open"],
    ["pricing_workbook", "pricing_workbook", null],
    // Closed already, though not as prices.
    ["pricing_workbook", "resume", null],
    ["pricing_workbook", "employee_master", null],
    // "No", and it is the price workbook.
    ["bidder_document", "pricing_workbook", "closed"],
    ["bidder_document", "bidder_document", null],
    [undefined, "pricing_workbook", null],
  ])("said to be %s and there as %s: %s", (sentAs, kind, was) => {
    expect(wasThereAs(sentAs, kind)).toBe(was);
  });
});
