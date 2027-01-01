import { describe, expect, it } from "vitest";

import type { EvidenceTraceResponse } from "../api/client";
import type { AnswerMode } from "./answers";
import { haveParts, haveWhere, noProof, proofWords } from "./proofWords";
import {
  ACCOUNTS,
  READER,
  VIEW,
  VIKRAM,
  answered,
  closed,
  confirmed,
  openedAgain,
  paper,
  proof,
  rowOf,
  traceFor,
  unchecked,
  wroteAfter,
} from "./testCompliance";
import type { Pair } from "./testCompliance";

// What the sheet "You have" says of a proof, for every kind the library can hold
// and every state the trace can give. Today is 21 December 2026.

const one = (overrides: Partial<EvidenceTraceResponse> = {}, alone = true) =>
  proofWords(proof(overrides), { alone, view: VIEW });

describe("what is said before its words", () => {
  it.each<[string, Partial<EvidenceTraceResponse>, string | null, boolean]>([
    ["it counts", {}, null, true],
    [
      "it ran out",
      { validity_status: "expired", valid_until: "2026-09-30" },
      "This ran out on 30 September 2026.",
      false,
    ],
    [
      "it is marked as run out, with no day",
      { validity_status: "expired" },
      "This is marked as run out.",
      false,
    ],
    // The day is not over: the item was marked by hand.
    [
      "it is marked as run out, and its day is still to come",
      { validity_status: "expired", valid_until: "2027-03-31" },
      "This is marked as run out.",
      false,
    ],
    // Its last day counts still (evidence_validity.py).
    [
      "it is marked as run out, and this is its last day",
      { validity_status: "expired", valid_until: "2026-12-21" },
      "This is marked as run out.",
      false,
    ],
    [
      "it was archived",
      { validity_status: "invalid" },
      "This was archived in your library, so it does not count.",
      false,
    ],
    [
      "it has gone from the library",
      { validity_status: "unknown" },
      "This is not in your library any more, so it does not count.",
      false,
    ],
    [
      "nobody has verified a person",
      { verified: false, source_kind: "employee" },
      "Nobody has verified this profile yet, so it does not count.",
      false,
    ],
    [
      "nobody has verified anything else",
      { verified: false },
      "Nobody has verified this yet, so it does not count.",
      false,
    ],
    [
      "a state the page does not know",
      { validity_status: "under_review" },
      "This does not count as proof.",
      false,
    ],
    // These two still count, so the sheet says only what happened.
    [
      "its file was replaced",
      { document_superseded: true },
      "This file has been replaced by a newer version.",
      true,
    ],
    [
      "its text has gone from the file",
      { no_longer_in_file: true },
      "This text is no longer in the file.",
      true,
    ],
    // Why it does not count comes first.
    [
      "it ran out, and its file was replaced",
      { validity_status: "expired", valid_until: "2026-09-30", document_superseded: true },
      "This ran out on 30 September 2026.",
      false,
    ],
  ])("%s", (_name, overrides, words, counts) => {
    expect(one(overrides).first).toEqual(words === null ? null : { words, counts });
  });

  it("does not say of one that counts that it does not", () => {
    for (const overrides of [{ document_superseded: true }, { no_longer_in_file: true }]) {
      expect(one(overrides).first!.words).not.toMatch(/count/);
    }
  });
});

describe("its words", () => {
  it("has the excerpt, or says that none was recorded", () => {
    expect(one()).toMatchObject({
      text: "We have run interlocking works on two metro lines since 2019.",
      instead: null,
      canOpen: true,
    });
    for (const excerpt of [null, "  "]) {
      expect(one({ excerpt })).toMatchObject({
        text: null,
        instead: "No text was recorded.",
        canOpen: true,
      });
    }
  });

  // A text that is withheld must never read as one that is not there.
  it.each([
    ["pricing", "Only the people who see your prices can read this."],
    ["money_papers", "Only the people who open your money papers can read this."],
    ["personal_details", "Only the people who see personal details can read this."],
    ["nobody", "This text cannot be shown."],
  ] as const)("says who may read one that is withheld: %s", (text_restricted_to, instead) => {
    const words = one({ excerpt: null, text_withheld: true, text_restricted_to });
    expect(words).toMatchObject({ text: null, instead, canOpen: false, hidden: null });
    // What it is and that it counts can still be seen.
    expect(words.title).toBe("Signalling capability");
  });

  it("says that contact details are hidden, and offers no file that would be refused", () => {
    expect(one({ contact_details_masked: true })).toMatchObject({
      hidden: "Contact details hidden.",
      canOpen: false,
    });
  });
});

describe("the foot of the sheet, for each kind of proof", () => {
  it.each<[string, Partial<EvidenceTraceResponse>, object]>([
    [
      "a person",
      {
        source_kind: "employee",
        knowledge_item_title: "Ravi Kumar",
        document_filename: "Ravi_Kumar_resume.pdf",
        page_num: 2,
        page_count: 4,
      },
      { title: "Ravi Kumar", file: "Ravi_Kumar_resume.pdf", facts: [] },
    ],
    [
      "a certificate of a person",
      {
        source_kind: "certification",
        knowledge_item_title: "PMP",
        document_filename: "certificates.xlsx",
        page_num: null,
        page_count: null,
        valid_until: "2027-09-30",
      },
      { title: "PMP", file: "certificates.xlsx", facts: ["Valid until 30 September 2027."] },
    ],
    [
      "a past project",
      {
        source_kind: "past_project",
        knowledge_item_title: "Reach 2",
        past_project: {
          client_name: "Kaveri Metro Rail Corporation",
          start_date: "2021-04-01",
          end_date: "2023-10-01",
        },
      },
      {
        title: "Reach 2",
        file: "Capability_statement.pdf",
        facts: ["Kaveri Metro Rail Corporation, 2021 to 2023"],
      },
    ],
    [
      "a kind that it does not know",
      { source_kind: "drawing", knowledge_item_title: "Plan" },
      { title: "Plan", file: "Capability_statement.pdf", facts: [] },
    ],
    [
      "one with no file",
      {
        document_id: null,
        document_filename: null,
        page_num: null,
        page_count: null,
        knowledge_item_title: "Added by hand",
      },
      { title: "Added by hand", file: null, facts: [], canOpen: false },
    ],
  ])("%s", (_name, overrides, words) => {
    expect(one(overrides)).toMatchObject(words);
  });

  it("does not say 'valid until' of one that does not count", () => {
    const facts = one({ validity_status: "invalid", valid_until: "2027-09-30" }).facts;
    expect(facts).toEqual([]);
  });

  // The head of the sheet says where the only one is. Among several each says it
  // for itself, unless its button does.
  it("says the place once", () => {
    const sheet = { page_num: null, page_count: null, sheet_name: "Rates" };
    expect(one(sheet).file).toBe("Capability_statement.pdf");
    expect(one(sheet, false).file).toBe("Capability_statement.pdf, sheet Rates");
    expect(one({}, false).file).toBe("Capability_statement.pdf");
    expect(one({ contact_details_masked: true }, false).file).toBe(
      "Capability_statement.pdf, p. 3 of 20",
    );
  });
});

describe("all of them on one sheet", () => {
  const A = proof({ evidence_link_id: "a" });
  const B = proof({ evidence_link_id: "b", document_id: "id-b.pdf", document_filename: "b.pdf" });
  const OLD = proof({ evidence_link_id: "old", validity_status: "expired" });
  const partsOf = (
    pair: Pair,
    evidence: EvidenceTraceResponse[],
    automated?: EvidenceTraceResponse[],
  ) => {
    const row = rowOf(pair);
    return haveParts(traceFor(row, evidence, automated), row, READER);
  };
  const said = (parts: ReturnType<typeof partsOf>) =>
    parts.map(({ title, proofs }) => [title, ...proofs.map((each) => each.evidence_link_id)]);

  it("is one part when TenderOS and the answer go by the same, whatever the order", () => {
    expect(said(partsOf(answered("A-1"), [A, B]))).toEqual([[null, "a", "b"]]);
    expect(said(partsOf(answered("A-1"), [A, B], [B, A]))).toEqual([[null, "a", "b"]]);
  });

  it("puts those that count first", () => {
    expect(said(partsOf(answered("A-1"), [OLD, B, A]))).toEqual([[null, "b", "a", "old"]]);
  });

  it("is nothing when there is none", () => {
    expect(partsOf(answered("A-1", "evidence_unavailable"), [])).toEqual([]);
  });

  it("says which answer rests on which, when the two differ", () => {
    const mine = openedAgain("A-1", "fully_compliant");
    expect(said(partsOf(mine, [A], [A, B]))).toEqual([
      ["Your answer rests on this", "a"],
      ["TenderOS now goes by this", "a", "b"],
    ]);
    const theirs = openedAgain("A-1", "fully_compliant", { by: VIKRAM });
    expect(said(partsOf(theirs, [A], [B]))[0]).toEqual(["The answer rests on this", "a"]);
  });

  it("says it when one of the two has none", () => {
    const mine = openedAgain("A-1", "fully_compliant");
    expect(said(partsOf(mine, [], [A]))).toEqual([
      ["Your answer rests on no proof."],
      ["TenderOS now goes by this", "a"],
    ]);
    expect(said(partsOf(mine, [A], []))).toEqual([
      ["Your answer rests on this", "a"],
      ["TenderOS now names no proof."],
    ]);
  });

  it("says at the head where the one is, or how many there are", () => {
    const where = (...proofs: EvidenceTraceResponse[]) =>
      haveWhere(partsOf(answered("A-1"), proofs));
    expect(where(A)).toBe("p. 3 of 20");
    expect(where(A, B)).toBe("2 documents");
    const again = proof({ evidence_link_id: "a2", page_num: 9 });
    expect(where(A, again)).toBe("2 places in one document");
    expect(where(A, again, B)).toBe("3 places in two documents");
    expect(where(proof({ page_num: null, page_count: null }))).toBeNull();
    // Over two parts nothing: each has a line of its own.
    expect(haveWhere(partsOf(openedAgain("A-1", "fully_compliant"), [A], [B]))).toBeNull();
  });
});

describe("the empty sheet", () => {
  const says = (
    pair: Pair,
    {
      mode = "change",
      mayAdd = true,
      mayAddCompany = mayAdd,
    }: { mode?: AnswerMode; mayAdd?: boolean; mayAddCompany?: boolean } = {},
    who: string | null = "A bid manager or an admin",
  ) => noProof(rowOf(pair, mode), mode, { mayAdd, mayAddCompany, who });
  const NONE = answered("ELIG-005", "evidence_unavailable");

  it("says what the library can take, and what to do for anything else", () => {
    expect(says(NONE)).toEqual({
      title: "You have nothing yet",
      says: "TenderOS found nothing in your library that shows this. For now the library takes a capability statement, résumés and your people's certificates. Add one of those and check this again. For anything else, change the answer and say why.",
    });
    // For an optional one it is not true, and the line over the buttons has it.
    expect(says(NONE).says).not.toMatch(/approver/);
  });

  it("does not ask somebody to change an answer who may not", () => {
    expect(says(NONE, { mode: "look" }).says).toBe(
      "TenderOS found nothing in your library that shows this. For now the library takes a capability statement, résumés and your people's certificates. You can add one of those.",
    );
    expect(says(NONE, { mayAdd: false }).says).toBe(
      "TenderOS found nothing in your library that shows this. A bid manager or an admin can add to it.",
    );
    expect(says(NONE, { mayAdd: false }, null).says).toBe(
      "TenderOS found nothing in your library that shows this.",
    );
  });

  // The capability statement is the company's own paper, and a talent reviewer adds
  // people's papers only.
  it("offers a person only what they can add", () => {
    expect(says(NONE, { mode: "look", mayAddCompany: false }).says).toBe(
      "TenderOS found nothing in your library that shows this. For now the library takes a capability statement, résumés and your people's certificates. You can add a résumé or a certificate.",
    );
  });

  // They can have it checked again, and the api would refuse another answer from them.
  it("asks nobody to change an answer that is closed to them", () => {
    const shut = says(closed(NONE, paper(ACCOUNTS, { cited: false }))).says;
    expect(shut).toBe(
      "TenderOS found nothing in your library that shows this. For now the library takes a capability statement, résumés and your people's certificates. Add one of those and check this again.",
    );
    expect(says(wroteAfter(NONE, paper(ACCOUNTS, { cited: false }))).says).toBe(says(NONE).says);
  });

  it("is not yet anything while TenderOS has not checked", () => {
    expect(says(unchecked("ELIG-005"))).toEqual({
      title: "Not checked yet",
      says: "Your proof shows here once TenderOS has checked it.",
    });
  });

  it("asks for nothing where nothing can be changed any more", () => {
    expect(says(confirmed(NONE), { mode: "kept" })).toEqual({
      title: "No proof",
      says: "TenderOS found nothing in your library that shows this.",
    });
    expect(says(unchecked("ELIG-005"), { mode: "kept" })).toEqual({
      title: "Not checked",
      says: "TenderOS did not check this one against your library.",
    });
  });
});
