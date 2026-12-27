import { describe, expect, it } from "vitest";

import type { BidDocumentKind, DocumentResponse, PermissionAction } from "../../api/client";
import type { Actions } from "../../home/bidState";
import { heldText } from "./fileWords";
import {
  KIND_GROUPS,
  REMOVE_LATER,
  USED_BY,
  inUseSentence,
  kindAllowed,
  kindSaved,
  notAnswered,
  notReadAgain,
  notRemoved,
  notSaidFor,
  nothingFrom,
  olderWords,
  removeSentence,
  replaceSentence,
  takenFrom,
  usedByOf,
  whatKindDoes,
  whatOlderDo,
  whoCanOpen,
  whoSaidKind,
} from "./questionWords";
import type { KindFacts, QuestionFacts } from "./questionWords";
import {
  EVERYTHING,
  ROLES,
  STARTS,
  TICKS,
  VIEW,
  doc,
  failed,
  filesOf,
  inHand,
  item,
  location,
  ours,
  replacedBy,
  requirement,
} from "./testDocs";

const rfp = doc("rfp.pdf");
const form = ours("form.pdf");
const [rfpWas, rfpNow] = replacedBy(rfp, "rfp v2.pdf");

const facts = (docs: DocumentResponse[], more: Partial<QuestionFacts> = {}): QuestionFacts => ({
  file: filesOf(...docs)[0],
  taken: 0,
  untouched: true,
  read: true,
  signedOff: false,
  closed: false,
  items: [],
  ...more,
});
const PACK_OLD = "The sign-off stands. A pack made before this is out of date.";
// One file of ours and its versions, each of the kind named, the oldest first.
function versions(...kinds: BidDocumentKind[]): DocumentResponse[] {
  return kinds.slice(1).reduce(
    (docs, doc_type, at) => {
      const [was, now] = replacedBy(docs.at(-1)!, `form v${at + 2}.xlsx`, { doc_type });
      return [...docs.slice(0, -1), was, now];
    },
    [ours("form.xlsx", { doc_type: kinds[0] })],
  );
}

describe("what came from a file", () => {
  const all = [
    requirement("1", [rfp.id]),
    requirement("2", [rfp.id, "id-other.pdf"]),
    requirement("3", ["id-other.pdf", rfp.id]),
    requirement("4", [rfp.id], { rejected_at: "2026-12-15T05:00:00Z" }),
  ];

  it("counts by the first citation, and not what was set aside", () => {
    expect(takenFrom(all, rfp.id)).toBe(2);
    expect(takenFrom(all, "id-none.pdf")).toBe(0);
    expect(takenFrom(null, rfp.id)).toBeNull();
  });

  it("says nothing did only when nothing points to it", () => {
    expect(nothingFrom(all, [], "id-none.pdf")).toBe(true);
    // Second in one, set aside in another, or asked for in it.
    expect(nothingFrom([all[2]], [], rfp.id)).toBe(false);
    expect(nothingFrom([all[3]], [], rfp.id)).toBe(false);
    expect(nothingFrom([], [item("Form A", { location: location() })], rfp.id)).toBe(false);
    expect(nothingFrom(null, [], rfp.id)).toBe(false);
    expect(nothingFrom([], null, rfp.id)).toBe(false);
  });
});

describe("Put it in its place?", () => {
  it("says what it does to the requirements", () => {
    expect(replaceSentence(facts([rfp], { taken: 23, untouched: false }))).toBe(
      "The old file is kept as version 1. The 23 requirements TenderOS took from it need another look, or a new run that reads the new file. Until then they block the sign-off.",
    );
    expect(replaceSentence(facts([rfp], { taken: 1, untouched: false }))).toBe(
      "The old file is kept as version 1. The one requirement TenderOS took from it needs another look, or a new run that reads the new file. Until then it blocks the sign-off.",
    );
    for (const taken of [null, undefined]) {
      expect(replaceSentence(facts([rfp], { taken, untouched: false }))).toBe(
        "The old file is kept as version 1. Any requirements TenderOS took from it need another look, or a new run that reads the new file. Until then they block the sign-off.",
      );
    }
    expect(replaceSentence(facts([rfpWas, rfpNow]))).toBe(
      "The old file is kept as version 2. No requirement came from it. A new run takes what the new file asks for.",
    );
    // One points to it, though none rests on it.
    expect(replaceSentence(facts([rfp], { untouched: false }))).toBe(
      "The old file is kept as version 1. A new run takes what the new file asks for.",
    );
  });

  it("says nothing of requirements before the reading, or for a file of ours", () => {
    expect(replaceSentence(facts([rfp], { read: false, taken: undefined }))).toBe(
      "The old file is kept as version 1.",
    );
    expect(replaceSentence(facts([form], { taken: undefined }))).toBe(
      "The old file is kept as version 1.",
    );
  });

  it("names the paper it was to be sent with, or counts them", () => {
    const one = [inHand("Form A", form.id)];
    expect(replaceSentence(facts([form], { items: one }))).toBe(
      "The old file is kept as version 1. Form A was to be sent with it, and needs another look. Until then it blocks the sign-off.",
    );
    expect(
      replaceSentence(facts([form], { items: [...one, inHand("Form B", form.id, false)] })),
    ).toBe(
      "The old file is kept as version 1. Two things on the list were to be sent with it, and need another look. Until then it blocks the sign-off.",
    );
    // An optional paper blocks nothing.
    expect(replaceSentence(facts([form], { items: [inHand("Form B", form.id, false)] }))).toBe(
      "The old file is kept as version 1. Form B was to be sent with it, and needs another look.",
    );
  });

  it("says that the unit goes, that the sign-off stands, and that a closed bid reads nothing", () => {
    const prices = ours("prices.xlsx", { doc_type: "pricing_workbook" });
    expect(replaceSentence(facts([prices]))).toBe(
      "The old file is kept as version 1. If somebody has set the unit its figures are in, it has to be set again.",
    );
    const signed = replaceSentence(facts([rfp], { taken: 2, untouched: false, signedOff: true }));
    expect(signed).toMatch(new RegExp(`new file\\. ${PACK_OLD.replaceAll(".", "\\.")}$`));
    expect(signed).not.toMatch(/block/);
    expect(replaceSentence(facts([form], { closed: true }))).toMatch(
      /This bid is closed\. While it is, no run can read the new file\.$/,
    );
  });

  it("says that the old versions close when the new file holds our prices", () => {
    const ALL = "The older versions close too: only pricing roles can open them.";
    expect(replaceSentence(facts([form]), true)).toBe(
      "The old file is kept as version 1. It closes too: only pricing roles can open it.",
    );
    expect(replaceSentence(facts(versions("bidder_document", "bidder_document")), true)).toBe(
      `The old file is kept as version 2. ${ALL}`,
    );
    // The version before it is closed already, and is not said to close.
    expect(replaceSentence(facts(versions("resume", "bidder_document")), true)).toBe(
      "The old file is kept as version 2. It closes too: only pricing roles can open it.",
    );
  });
});

describe("Remove it?", () => {
  const UNKNOWN = "If it changes the tender, the bid will not know.";
  const BACK = "It leaves this bid. You can add it again later.";

  it("says what is so for this file", () => {
    expect(removeSentence(facts([failed("a.pdf")]))).toBe(
      `Nothing on the bid came from it. ${UNKNOWN}`,
    );
    // It was read once, and the bid still has what came from it.
    expect(removeSentence(facts([failed("a.pdf")], { untouched: false }))).toBe(UNKNOWN);
    expect(removeSentence(facts([doc("a.pdf", { extraction_state: "not_read" })]))).toBe(
      `No run has read it. ${UNKNOWN}`,
    );
    for (const extraction_state of ["read", "partly_read"] as const) {
      expect(removeSentence(facts([doc("a.pdf", { extraction_state })]))).toBe(
        "If anything on the bid came from it, TenderOS keeps it and says what.",
      );
    }
    expect(removeSentence(facts([rfp], { read: false }))).toBe(BACK);
    expect(removeSentence(facts([form]))).toBe(BACK);
  });

  it("says that the version before it comes back", () => {
    const now = { ...rfpNow, extraction_state: "not_read" as const };
    expect(removeSentence(facts([rfpWas, now]))).toBe("Version 1 comes back in its place.");
    const [was, after] = replacedBy(form, "form v2.pdf");
    expect(removeSentence(facts([was, after]))).toBe(`${BACK} Version 1 comes back in its place.`);
    expect(removeSentence(facts([form], { signedOff: true }))).toBe(`${BACK} ${PACK_OLD}`);
  });

  it.each<[BidDocumentKind, string]>([
    ["pricing_workbook", ", and only pricing roles can open it."],
    ["resume", ", and only roles that read personal details can open it."],
    ["employee_master", ", and only roles that read personal details can open it."],
    ["bidder_document", "."],
  ])("says who can open the version that comes back (%s)", (was, who) => {
    expect(removeSentence(facts(versions(was, "bidder_document")))).toBe(
      `${BACK} Version 1 comes back in its place${who}`,
    );
  });

  it.each([
    [
      409,
      "DOCUMENT_DUPLICATE",
      "The version before this one is already back on the bid as another file, so this one cannot be removed. Replace it instead.",
    ],
    [429, null, "TenderOS is busy. Try again in a minute."],
    [404, null, "This file is no longer on the bid."],
    [403, "DOCUMENT_RESTRICTED", "Your role cannot remove this file."],
  ])("says why it was not removed (%s %s)", (status, code, words) => {
    expect(notRemoved(status, code)).toBe(words);
  });

  it("has words of its own for each refusal that passes with time", () => {
    const words = [...REMOVE_LATER].map((code) => notRemoved(409, code));
    expect(new Set(words).size).toBe(3);
    for (const one of words) expect(one).toMatch(/^TenderOS is .*once that ends\.$/);
  });

  it("says how it stands after an answer that never came", () => {
    expect(notAnswered(false)).toBe(
      "TenderOS could not be reached. The page has looked again: the file is still there.",
    );
  });
});

describe("This file has to stay.", () => {
  const client = filesOf(rfp)[0];
  const mine = filesOf(form)[0];
  const CLIENT_THEN = "If the client sent a new version, put that in its place.";

  it("says what rests on it, in the bid's own terms", () => {
    expect(inUseSentence({ requirement_source: 23, submission_item_source: 2 }, client)).toBe(
      `The bid is built on it. 23 requirements came from it and two things on the list of what to send came from it. ${CLIENT_THEN}`,
    );
    expect(inUseSentence({ evidence: 4 }, mine)).toBe(
      "The bid is built on it. Proof for this bid's answers comes from it. If you have a newer version, put that in its place.",
    );
  });

  // One requirement can point to a file twice, so the two are never added.
  it("does not count a requirement twice", () => {
    expect(inUseSentence({ requirement_source: 1, requirement_citation: 5 }, client)).toBe(
      `The bid is built on it. One requirement came from it. ${CLIENT_THEN}`,
    );
    expect(inUseSentence({ requirement_source: 0, requirement_citation: 5 }, client)).toBe(
      `The bid is built on it. Requirements on this bid point to it. ${CLIENT_THEN}`,
    );
  });

  it("asks for another file first when it is only chosen for papers", () => {
    expect(inUseSentence({ submission_item_match: 1 }, mine)).toBe(
      "One thing on the list is to be sent with it. Choose another file for it first, or put a new version in its place.",
    );
    expect(inUseSentence({ submission_item_match: 3 }, mine)).toBe(
      "Three things on the list are to be sent with it. Choose another file for them first, or put a new version in its place.",
    );
    expect(inUseSentence({ submission_item_match: 1, evidence: 1 }, mine)).toMatch(
      /^The bid is built on it\./,
    );
  });

  it("has words for every pointer, one for all of the library's, and for one it does not know", () => {
    for (const [name, words] of Object.entries(USED_BY)) {
      for (const count of [1, 2]) expect(words(count), name).toMatch(/\w/);
    }
    expect(
      inUseSentence({ knowledge_item_document: 1, employee_resume: 2, one_added_later: 1 }, mine),
    ).toBe(
      "The bid is built on it. Something in your library rests on it. If you have a newer version, put that in its place.",
    );
    expect(inUseSentence({}, client)).toBe(CLIENT_THEN);
  });

  it("reads the counts from the refusal, and nothing from one without them", () => {
    const body = (used_by: unknown) => ({ error: { details: { used_by } } });
    expect(usedByOf(body({ evidence: 2, note: "x" }))).toEqual({ evidence: 2 });
    for (const none of [null, {}, { error: {} }, body(null), body("x")]) {
      expect(usedByOf(none)).toEqual({});
    }
  });
});

describe("What is this file?", () => {
  it("says who said it, or that TenderOS guessed", () => {
    expect(whoSaidKind(rfp, VIEW)).toBe("TenderOS went by its name and took it for the tender.");
    expect(whoSaidKind(doc("a.pdf", { doc_type: "unclassified" }), VIEW)).toBe(
      "TenderOS went by its name, and could not tell what it is.",
    );
    const set = {
      doc_type: "annexure",
      kind_set_at: "2026-12-16T05:00:00Z",
      kind_set_by_name: "Rahul Sen",
    };
    expect(whoSaidKind(doc("a.pdf", set), VIEW)).toBe(
      "Rahul Sen said on 16 Dec that it is an annexure.",
    );
    expect(whoSaidKind(doc("a.pdf", { ...set, kind_set_by_name: null }), VIEW)).toBe(
      "Somebody said on 16 Dec that it is an annexure.",
    );
    expect(whoSaidKind(doc("a.pdf", { ...set, doc_type: "unclassified" }), VIEW)).toBe(
      "Rahul Sen said on 16 Dec that they were not sure what it is.",
    );
  });

  it("offers the ten kinds, five on each side", () => {
    expect(KIND_GROUPS.map(({ kinds }) => kinds.length)).toEqual([5, 5]);
    expect(new Set(KIND_GROUPS.flatMap(({ kinds }) => kinds.map(({ kind }) => kind))).size).toBe(
      10,
    );
  });

  it("lets only an Excel file be the price workbook, and one that is stay so", () => {
    expect(kindAllowed("pricing_workbook", ours("a.pdf"))).toBe(false);
    expect(kindAllowed("pricing_workbook", ours("a.xlsx"))).toBe(true);
    expect(kindAllowed("pricing_workbook", ours("a.pdf", { doc_type: "pricing_workbook" }))).toBe(
      true,
    );
    expect(kindAllowed("resume", ours("a.pdf"))).toBe(true);
  });

  const kind = (
    of: DocumentResponse,
    chosen: BidDocumentKind,
    more: Partial<KindFacts> = {},
  ): KindFacts => ({
    doc: of,
    chosen,
    taken: 0,
    read: true,
    signedOff: false,
    closed: false,
    actions: EVERYTHING,
    roles: ROLES,
    organisation: "Example Org",
    ...more,
  });

  it("says who can open it under every kind", () => {
    const who = (of: DocumentResponse, chosen: BidDocumentKind, more: Partial<KindFacts> = {}) =>
      whoCanOpen(kind(of, chosen, more));
    expect(who(rfp, "annexure")).toBe("Everyone in Example Org can open it.");
    expect(who(ours("a.xlsx"), "bidder_document")).toBe("Everyone in Example Org can open it.");
    // Nothing closes a priced PDF of ours, so this is its only warning.
    expect(who(form, "bidder_document")).toBe(
      "Everyone in Example Org can open it, prices and all. Only an Excel (.xlsx) price workbook is kept to the pricing roles.",
    );
    expect(who(ours("a.xlsx"), "pricing_workbook")).toBe(
      "A bid manager, a commercial reviewer, an approver or an admin can open it, and nobody else.",
    );
    expect(who(form, "resume")).toBe("A talent reviewer or an admin can open it, and nobody else.");
    expect(who(form, "resume", { actions: STARTS })).toMatch(
      / You will not be able to open it, or to change this back\.$/,
    );
    expect(who(form, "employee_master", { roles: null })).toBe(
      "Only roles that read personal details can open it.",
    );
    expect(who(ours("a.xlsx"), "pricing_workbook", { roles: null, actions: TICKS })).toBe(
      "Only pricing roles can open it. You will not be able to open it, or to change this back.",
    );
    expect(who(rfp, "rfp", { organisation: null })).toBe(
      "Everyone in the organisation can open it.",
    );
  });

  it("says what the change does to the bid", () => {
    const does = (of: DocumentResponse, chosen: BidDocumentKind, more: Partial<KindFacts> = {}) =>
      whatKindDoes(kind(of, chosen, more));
    expect(does(rfp, "rfp", { taken: 3 })).toBeNull();
    expect(does(rfp, "annexure", { taken: 3 })).toBeNull();
    expect(does(rfp, "bidder_document")).toBeNull();
    expect(does(rfp, "bidder_document", { read: false, taken: undefined })).toBeNull();
    expect(does(rfp, "bidder_document", { taken: 23 })).toBe(
      "The 23 requirements TenderOS took from it need another look. Until then they block the sign-off.",
    );
    expect(does(rfp, "bidder_document", { taken: 1 })).toBe(
      "The one requirement TenderOS took from it needs another look. Until then it blocks the sign-off.",
    );
    expect(does(rfp, "bidder_document", { taken: null })).toBe(
      "Any requirements TenderOS took from it need another look. Until then they block the sign-off.",
    );
    expect(does(rfp, "bidder_document", { taken: 2, signedOff: true })).toBe(
      "The two requirements TenderOS took from it need another look.",
    );
    expect(does(form, "annexure")).toBe(
      "A new run takes its requirements. Until then it blocks the sign-off.",
    );
    expect(does(form, "annexure", { read: false })).toBeNull();
    expect(does(form, "annexure", { closed: true })).toBe(
      "This bid is closed. While it is, no run can take its requirements.",
    );
    expect(does(ours("a.xlsx", { doc_type: "pricing_workbook" }), "bidder_document")).toBe(
      "It no longer goes in the pack by itself, and its figures are no longer checked.",
    );
  });

  it.each<[string, BidDocumentKind[], BidDocumentKind, string | null]>([
    [
      "closes the one that is open",
      ["bidder_document", "bidder_document"],
      "pricing_workbook",
      "Its older version closes with it, and stays closed.",
    ],
    [
      "closes all that are open",
      ["annexure", "bidder_document", "bidder_document"],
      "resume",
      "Its older versions close with it, and stay closed.",
    ],
    [
      "counts the open ones only",
      ["resume", "bidder_document", "bidder_document"],
      "pricing_workbook",
      "Its older version closes with it, and stays closed.",
    ],
    [
      "leaves one that was closed itself",
      ["resume", "bidder_document"],
      "pricing_workbook",
      "Its older version stays closed.",
    ],
    [
      "leaves several that were closed themselves",
      ["resume", "pricing_workbook", "resume"],
      "employee_master",
      "Its older versions stay closed.",
    ],
    [
      "leaves one closed when the file opens",
      ["pricing_workbook", "pricing_workbook"],
      "bidder_document",
      "Its older version stays closed.",
    ],
    [
      "leaves several closed when the file opens",
      ["resume", "pricing_workbook", "pricing_workbook"],
      "bidder_document",
      "Its older versions stay closed.",
    ],
    ["is from one open kind to another", ["pricing_workbook", "bidder_document"], "annexure", null],
    ["is none", ["bidder_document", "pricing_workbook"], "pricing_workbook", null],
    ["has no older version", ["bidder_document"], "pricing_workbook", null],
  ])("says what the older versions do: the change %s", (_case, kinds, chosen, words) => {
    expect(whatOlderDo(filesOf(...versions(...kinds))[0], chosen, EVERYTHING)).toBe(words);
  });

  describe("an older version that closed with the file", () => {
    const REPLACED = "2026-12-18T04:00:00.123456Z";
    const CLOSED_LATER = "2026-12-18T05:00:00Z";
    // The older versions, each closed with the file at the time given.
    const closedAt = (at: string | null, ...kinds: BidDocumentKind[]) =>
      filesOf(
        ...versions(...kinds).map((one) =>
          one.is_current === false ? { ...one, kind_set_at: at, superseded_at: REPLACED } : one,
        ),
      )[0];
    const only = (...actions: PermissionAction[]): Actions => new Set(actions);
    const PRICES = only("upload_client_docs", "view_pricing");
    const PEOPLE = only("upload_client_docs", "view_personal_details");
    const NEITHER = only("upload_client_docs");
    const ONE_GOES = "Its older version changes with it, and stays closed.";
    const ALL_GO = "Its older versions change with it, and stay closed.";
    const ONE_STAYS = "Its older version stays closed.";
    const ALL_STAY = "Its older versions stay closed.";

    it.each<[string, BidDocumentKind[], BidDocumentKind, Actions, string | null]>([
      ["goes with it", ["resume", "resume"], "pricing_workbook", PEOPLE, ONE_GOES],
      [
        "goes with it, and so does the other",
        ["resume", "resume", "resume"],
        "pricing_workbook",
        PEOPLE,
        ALL_GO,
      ],
      [
        "goes with it when the file was opened in between",
        ["resume", "bidder_document"],
        "pricing_workbook",
        PEOPLE,
        ONE_GOES,
      ],
      [
        "stays for somebody who may not open it",
        ["resume", "bidder_document"],
        "pricing_workbook",
        PRICES,
        ONE_STAYS,
      ],
      [
        "stays for somebody who may open neither kind",
        ["pricing_workbook", "pricing_workbook", "bidder_document"],
        "resume",
        NEITHER,
        ALL_STAY,
      ],
      [
        "stays when it has that kind already",
        ["resume", "bidder_document"],
        "resume",
        PEOPLE,
        ONE_STAYS,
      ],
      [
        "is left out of the words when an open one closes",
        ["resume", "bidder_document", "bidder_document"],
        "pricing_workbook",
        PEOPLE,
        "Its older version closes with it, and stays closed.",
      ],
      ["stays when the file opens", ["resume", "resume"], "bidder_document", PEOPLE, ONE_STAYS],
    ])("%s", (_case, kinds, chosen, actions, words) => {
      expect(whatOlderDo(closedAt(CLOSED_LATER, ...kinds), chosen, actions)).toBe(words);
    });

    it.each<[string, string | null, string]>([
      ["at the moment it was replaced", REPLACED, ONE_GOES],
      ["a millisecond before it was replaced", "2026-12-18T04:00:00.122456Z", ONE_STAYS],
      ["by its name", null, ONE_STAYS],
    ])("is told by the two times: its kind came %s", (_case, at, words) => {
      const file = closedAt(at, "resume", "resume");
      expect(whatOlderDo(file, "pricing_workbook", EVERYTHING)).toBe(words);
    });
  });

  it("reads out what it is now", () => {
    expect(kindSaved("a.pdf", "annexure")).toBe("a.pdf is now an annexure.");
    expect(kindSaved("a.pdf", "unclassified")).toBe("a.pdf is now marked as not sure.");
  });

  it.each([
    [422, "DOCUMENT_KIND_INVALID", "Only an Excel (.xlsx) file can be the price workbook."],
    [
      409,
      "DOCUMENT_BEING_READ",
      "TenderOS is reading this file for requirements. Say what it is once that ends.",
    ],
    [
      409,
      "PRICING_CHECK_RUNNING",
      "TenderOS is checking the pricing. Say what it is once that ends.",
    ],
    [
      409,
      "SUBMISSION_PACK_BUILDING",
      "TenderOS is making the submission pack. Say what it is once that ends.",
    ],
    [
      409,
      "DOCUMENT_SUPERSEDED",
      "This file has changed since the page read it. The page shows it as it is now.",
    ],
    [403, "DOCUMENT_RESTRICTED", "Your role cannot change what this file is."],
    [404, null, "This file is no longer on the bid."],
    [429, null, "TenderOS is busy. Try again in a minute."],
    [500, null, "TenderOS could not be reached. It may not be saved. Try again."],
    [null, null, "TenderOS could not be reached. It may not be saved. Try again."],
    [418, null, "TenderOS could not save this (418)."],
  ])("says why it was not saved (%s %s)", (status, code, words) => {
    expect(notSaidFor(status, code)).toBe(words);
  });
});

describe("Read it again", () => {
  it.each([
    [
      409,
      "DOCUMENT_BEING_READ",
      "A run is reading this file now. You can change it when that is done.",
    ],
    [
      409,
      "DOCUMENT_SUPERSEDED",
      "This file has already been replaced. The page shows the newer one.",
    ],
    [403, null, "Your role cannot do that."],
    [404, null, "This file is no longer on the bid."],
    [429, null, "TenderOS is busy. Try again in a minute."],
    [null, null, "TenderOS could not be reached. Try again."],
    [500, null, "TenderOS could not read it again (500)."],
  ])("says why it was not (%s %s)", (status, code, words) => {
    expect(notReadAgain(status, code)).toBe(words);
  });
});

describe("an older version's line", () => {
  it("says when it came in and from whom, each in one piece", () => {
    const words = olderWords(rfpWas, VIEW);
    expect(heldText(words)).toBe("Version 1 came in on 14 Dec from Asha Rao.");
    expect(words.filter((part) => typeof part !== "string")).toEqual([
      { whole: "on 14 Dec" },
      { whole: "Asha Rao." },
    ]);
    expect(heldText(olderWords({ ...rfpWas, uploaded_by_name: null }, VIEW))).toBe(
      "Version 1 came in on 14 Dec.",
    );
  });
});
