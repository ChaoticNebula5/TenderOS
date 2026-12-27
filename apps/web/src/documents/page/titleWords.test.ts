import { describe, expect, it } from "vitest";

import type {
  BidListItemResponse,
  DocumentResponse,
  IngestionFailureCode,
  RunStep,
  SubmissionItemResponse,
} from "../../api/client";
import { said } from "../../bid/wordParts";
import type { Actions } from "../../home/bidState";
import { bid, complianceGate, outcome, requirementGate, run } from "../../home/testBids";
import {
  ADDS,
  EVERYTHING,
  LOOKS,
  ROLES,
  STARTS,
  TICKS,
  VIEW,
  doc,
  failed,
  filesOf,
  inHand,
  item,
  ours,
  replacedBy,
} from "./testDocs";
import { sentenceText, titleWords } from "./titleWords";
import type { TitleFacts, TitleWords } from "./titleWords";

// The title of the Documents page, the sentence and the buttons. First each
// case by itself, in its own words. Then every combination, for the rules no
// case may break.

const DONE = run({
  status: "completed",
  step: "awaiting_final_approval",
  started_at: "2026-12-15T04:30:00Z",
});
const GOING = run({ status: "running", step: "running_specialists", started_at: DONE.started_at });
const theBid = (overrides: Partial<BidListItemResponse> = {}) =>
  bid({ id: "b1", run: DONE, ...overrides });
const newBid = (overrides: Partial<BidListItemResponse> = {}) =>
  theBid({ run: null, ...overrides });
const SIGNED = { outcome: outcome("signed_off") };

const rfp = doc("rfp.pdf");
const form = ours("form.pdf");
const late = (name: string, overrides: Partial<DocumentResponse> = {}) =>
  doc(name, {
    doc_type: "amendment",
    extraction_state: "not_read",
    created_at: "2026-12-18T05:00:00Z",
    ...overrides,
  });

interface Case extends Partial<Omit<TitleFacts, "files">> {
  docs?: DocumentResponse[];
}
function title({ docs = [rfp, form], ...facts }: Case = {}): TitleWords {
  return titleWords({
    bid: theBid(),
    actions: STARTS,
    name: "Asha",
    roles: ROLES,
    files: filesOf(...docs),
    items: [inHand("Form A", form.id)],
    read: true,
    sending: 0,
    view: VIEW,
    ...facts,
  });
}
// "Asha, [one thing is still missing]."
const line = (words: TitleWords) => {
  const { before, marked, after } = words.line;
  return marked === null ? before + after : `${before}[${marked}]${after}`;
};
const sentence = (words: TitleWords) => sentenceText(words.sentence);
const buttons = (words: TitleWords) => words.buttons.map((one) => one.words);
const CAN_ADD =
  "A bid manager, a solution architect, a commercial reviewer, a proposal writer or an admin";
const CAN_TICK = "A bid manager, a solution architect, a proposal writer or an admin";

describe("a file with a problem", () => {
  it.each<[IngestionFailureCode | null, string, string[]]>([
    [
      "FILE_PROTECTED",
      "a.pdf is protected with a password, so TenderOS cannot read it. Until you replace it or remove it, it blocks the sign-off.",
      ["Replace the file", "Remove it"],
    ],
    [
      "FILE_UNREADABLE",
      "a.pdf could not be opened. It may be damaged. Until you replace it or remove it, it blocks the sign-off.",
      ["Replace the file", "Remove it"],
    ],
    [
      "UNSUPPORTED_TYPE",
      "TenderOS cannot read this type of file: a.pdf. Put a PDF, Word (.docx) or Excel (.xlsx) copy in its place, or remove it. Until then it blocks the sign-off.",
      ["Replace the file", "Remove it"],
    ],
    [
      "TEXT_RECOGNITION_FAILED",
      "The scanned pages in a.pdf could not be read. A PDF with text in it is surest. You can also have it read again. Until it is read, it blocks the sign-off.",
      ["Replace the file", "Read it again"],
    ],
    [
      "INTERNAL_ERROR",
      "TenderOS had a problem while it read a.pdf. Read it again first. Until it is read, it blocks the sign-off.",
      ["Read it again", "Replace the file"],
    ],
    [
      "STORAGE_UNAVAILABLE",
      "TenderOS could not fetch a.pdf. Read it again first. Until it is read, it blocks the sign-off.",
      ["Read it again", "Replace the file"],
    ],
    [
      null,
      "TenderOS could not read a.pdf. Until it is read, replaced or removed, it blocks the sign-off.",
      ["Read it again", "Replace the file"],
    ],
  ])("%s", (failure_code, says, does) => {
    const words = title({ docs: [failed("a.pdf", { failure_code })] });
    expect(line(words)).toBe("Asha, [one file could not be read].");
    expect(sentence(words)).toBe(says);
    expect(buttons(words)).toEqual(does);
    expect(words.buttons.map(({ primary }) => primary)).toEqual([true, false]);
  });

  it("has no text in it", () => {
    const scan = (name: string) => doc(name, { extraction_state: "no_text" });
    const words = title({ docs: [scan("scan.pdf")] });
    expect(line(words)).toBe("Asha, [one file has no text in it].");
    expect(sentence(words)).toBe(
      "TenderOS found no text in scan.pdf. If it is a scan, a clearer copy may do. If it is one of ours, say what it is, and it needs no reading. Until then it blocks the sign-off.",
    );
    expect(buttons(words)).toEqual(["Replace the file", "Say what it is"]);
    expect(line(title({ docs: [scan("a.pdf"), scan("b.pdf")] }))).toBe(
      "Asha, [two files have no text in them].",
    );
    expect(line(title({ docs: [scan("a.pdf"), failed("b.pdf")] }))).toBe(
      "Asha, [two files have a problem].",
    );
  });

  it("is told one at a time, with the others below", () => {
    const two = title({ docs: [failed("a.pdf"), failed("b.pdf")] });
    expect(line(two)).toBe("Asha, [two files could not be read].");
    expect(sentence(two)).toMatch(/^a\.pdf is protected.* The other is marked below\.$/);
    const three = title({ docs: [failed("a.pdf"), failed("b.pdf"), failed("c.pdf")] });
    expect(sentence(three)).toMatch(/ Two more are marked below\.$/);
  });

  it("is not this person's when their role cannot change it", () => {
    const words = title({ docs: [failed("a.pdf")], actions: LOOKS });
    expect(line(words)).toBe("One file could not be read.");
    expect(sentence(words)).toBe(
      `a.pdf is protected with a password, so TenderOS cannot read it. Until it is put right, it blocks the sign-off. ${CAN_ADD} can do that.`,
    );
    expect(buttons(words)).toEqual([]);
    // No role table: that sentence is left out, and nothing in its place.
    expect(sentence(title({ docs: [failed("a.pdf")], actions: LOOKS, roles: null }))).toMatch(
      /it blocks the sign-off\.$/,
    );
  });

  it("names who may, for a file only some can open, and takes the first this person can", () => {
    const prices = failed("prices.xlsx", { doc_type: "pricing_workbook" });
    const words = title({ docs: [prices], actions: TICKS });
    expect(line(words)).toBe("One file could not be read.");
    expect(sentence(words)).toMatch(
      / A bid manager, a commercial reviewer or an admin can do that\.$/,
    );
    const both = title({ docs: [prices, failed("b.pdf")], actions: TICKS });
    expect(line(both)).toBe("Asha, [two files could not be read].");
    expect(sentence(both)).toMatch(/^b\.pdf is protected/);
    expect(both.buttons[0]).toMatchObject({ doc: { filename: "b.pdf" } });
  });

  it("keeps its mark on a signed-off bid, which nothing blocks", () => {
    const words = title({ docs: [failed("a.pdf")], bid: theBid(SIGNED) });
    expect(line(words)).toBe("Asha, [one file could not be read].");
    expect(sentence(words)).toMatch(/ The bid is signed off without it\.$/);
  });

  it("comes before files that are going in, and asks for the same tab", () => {
    const words = title({ docs: [failed("a.pdf")], bid: newBid(), read: false, sending: 2 });
    expect(sentence(words)).toMatch(
      / Two more are going in\. Keep this tab open until they are\.$/,
    );
  });
});

describe("before a run has read the tender", () => {
  const before = (facts: Case = {}) => title({ bid: newBid(), read: false, items: [], ...facts });

  it("files are going in", () => {
    const one = before({ sending: 1 });
    expect(line(one)).toBe("One file is going in, Asha.");
    expect(sentence(one)).toBe(
      "You can move around TenderOS while it goes. Just keep this tab open until it is in.",
    );
    const two = before({ docs: [], sending: 2 });
    expect(line(two)).toBe("Two files are going in, Asha.");
    expect(sentence(two)).toMatch(/while they go.*until they are in\.$/);
  });

  // A file for a paper must not take "Go through them" away.
  it("and after that a file going in changes nothing about the title", () => {
    const missing = { items: [item("Form A"), item("Form B")] };
    expect(title({ ...missing, sending: 3 })).toEqual(title(missing));
    expect(title({ sending: 1 })).toEqual(title());
  });

  it("there is nothing here yet", () => {
    const words = before({ docs: [] });
    expect(line(words)).toBe("Asha, this bid [needs its documents].");
    expect(sentence(words)).toBe(
      "Add the tender and everything that came with it: annexures, corrigenda, your price workbook. TenderOS reads each file as it arrives.",
    );
    expect(line(before({ docs: [], name: null }))).toBe("This bid [needs its documents].");
    const looks = before({ docs: [], actions: LOOKS });
    expect(line(looks)).toBe("This bid has no documents yet.");
    expect(sentence(looks)).toBe(`${CAN_ADD} can add them.`);
    // The walk below found this one with no sentence at all.
    expect(sentence(before({ docs: [], actions: LOOKS, roles: null }))).toBe(
      "Your role can read this page and cannot change it.",
    );
  });

  it("nothing here is the client's", () => {
    const words = before({ docs: [form] });
    expect(line(words)).toBe("Asha, this bid [needs the tender].");
    expect(sentence(words)).toBe(
      "Every file here is one of ours. Add what the client sent, or say what a file is if TenderOS put it in the wrong list.",
    );
    const looks = before({ docs: [form], actions: LOOKS });
    expect(line(looks)).toBe("This bid needs the tender.");
    expect(sentence(looks)).toBe(
      `Every file here is one of ours. ${CAN_ADD} can add what the client sent.`,
    );
  });

  it("files are being read", () => {
    const parsing = (name: string) => doc(name, { parse_status: "parsing" });
    const words = before({ docs: [rfp, parsing("a.pdf")] });
    expect(line(words)).toBe("TenderOS is reading one file, Asha.");
    expect(sentence(words)).toBe("A run can start when every file is read.");
    expect(line(before({ docs: [parsing("a.pdf"), parsing("b.pdf")], name: null }))).toBe(
      "TenderOS is reading two files.",
    );
  });

  it("every file is read, and a run can start", () => {
    const words = before();
    expect(line(words)).toBe("Asha, both files are read.");
    expect(sentence(words)).toBe(
      "Start the run, and TenderOS takes out every requirement and writes the list of what this tender asks you to send.",
    );
    expect(words.buttons).toEqual([
      { kind: "link", words: "Go to the bid and start", primary: true, to: "/tenders/b1" },
    ]);
    expect(line(before({ docs: [rfp] }))).toBe("Asha, the one file here is read.");
    expect(line(before({ docs: [rfp, form, ours("b.pdf")] }))).toBe(
      "Asha, all three files are read.",
    );
    expect(line(before({ name: null }))).toBe("Both files are read.");
  });

  it("says who can start it, and what the last run came to", () => {
    const words = before({ actions: TICKS });
    expect(sentence(words)).toBe(
      "When the run starts, TenderOS takes out every requirement and writes the list of what this tender asks you to send. A bid manager or an admin can start it.",
    );
    expect(buttons(words)).toEqual([]);
    const ended = theBid({ run: run({ status: "failed", step: "extracting_requirements" }) });
    expect(sentence(before({ bid: ended }))).toMatch(
      /^The last run ended before it had read the tender\. Start the run, and/,
    );
  });

  it("the run is reading it now", () => {
    const words = before({ bid: theBid({ run: run() }) });
    expect(line(words)).toBe("The run is reading the tender, Asha.");
    expect(buttons(words)).toEqual([]);
  });
});

describe("files no run has read", () => {
  const START = "Start a new run on the bid's page";

  it("came in after the last run had started", () => {
    const words = title({ docs: [rfp, late("Corrigendum_2.pdf")] });
    expect(line(words)).toBe("Asha, [one file is not in this bid yet].");
    expect(sentence(words)).toBe(
      "Corrigendum_2.pdf came in today, after the last run had started. A new run takes its requirements. Until then it blocks the sign-off.",
    );
    expect(buttons(words)).toEqual([START, "Open the corrigendum"]);
    const before = late("a.pdf", { created_at: "2026-12-17T05:00:00Z" });
    expect(sentence(title({ docs: [before] }))).toMatch(/^a\.pdf came in on 17 Dec, after/);
  });

  it("came in some other way", () => {
    const [old, now] = replacedBy(rfp, "rfp v2.pdf", { extraction_state: "not_read" });
    expect(sentence(title({ docs: [old, now] }))).toMatch(
      /^rfp v2\.pdf is a newer version, and no run has read it yet\. A new run/,
    );
    const early = late("a.pdf", { created_at: "2026-12-10T05:00:00Z" });
    expect(sentence(title({ docs: [early] }))).toMatch(
      /^No run has taken requirements from a\.pdf yet\. A new run/,
    );
  });

  it("was read in part", () => {
    const part = doc("a.pdf", {
      extraction_state: "partly_read",
      parts_unread: 3,
      parts_total: 40,
    });
    expect(sentence(title({ docs: [part] }))).toBe(
      "A run has read only part of a.pdf: 3 of its 40 parts are left. A new run reads the rest. Until then it blocks the sign-off.",
    );
    expect(sentence(title({ docs: [{ ...part, parts_unread: 1 }] }))).toMatch(
      / 1 of its 40 parts is left\./,
    );
    expect(sentence(title({ docs: [{ ...part, parts_unread: null }] }))).toMatch(
      /only part of a\.pdf\. A new run/,
    );
  });

  // Change 4 of the review: "all of" would say that a run had begun them, and
  // one button opened only the first.
  it("are several: named, with no button that opens only one", () => {
    const two = title({ docs: [late("a.pdf"), late("b.pdf")] });
    expect(line(two)).toBe("Asha, [two files are not in this bid yet].");
    expect(sentence(two)).toBe(
      "No run has read a.pdf or b.pdf yet. A new run takes their requirements. Until then they block the sign-off.",
    );
    expect(buttons(two)).toEqual([START]);
    expect(sentence(title({ docs: ["a", "b", "c"].map((name) => late(name)) }))).toMatch(
      /^No run has read a, b or one more yet\./,
    );
    expect(sentence(title({ docs: ["a", "b", "c", "d"].map((name) => late(name)) }))).toMatch(
      /^No run has read a, b or two more yet\./,
    );
    const partly = late("b.pdf", { extraction_state: "partly_read" });
    expect(sentence(title({ docs: [late("a.pdf"), partly] }))).toMatch(
      /^No run has read all of a\.pdf and b\.pdf yet\./,
    );
  });

  it("is somebody else's to start", () => {
    const words = title({ docs: [late("a.pdf")], actions: TICKS });
    expect(line(words)).toBe("One file is not in this bid yet.");
    expect(sentence(words)).toBe(
      "a.pdf came in today, after the last run had started. A new run takes its requirements, and a bid manager or an admin can start one. Until then it blocks the sign-off.",
    );
    expect(buttons(words)).toEqual(["Open the corrigendum"]);
  });

  it("waits for a run that is going, and then nobody is asked", () => {
    const going = title({ docs: [late("a.pdf")], bid: theBid({ run: GOING }) });
    expect(line(going)).toBe("One file is not in this bid yet.");
    expect(sentence(going)).toMatch(
      / The run going now does not read it\. A new one can start when this one has ended\. Until then it blocks the sign-off\.$/,
    );
    expect(buttons(going)).toEqual(["Open the corrigendum"]);
  });

  it.each<RunStep | null>([null, "planning", "extracting_requirements"])(
    "may still be read by a run at %s",
    (step) => {
      const now = theBid({ run: run({ step, send_back_count: 1 }) });
      const words = title({ docs: [late("a.pdf")], bid: now });
      expect(sentence(words)).toMatch(/ The run going now may still read it\.$/);
      expect(words.line.marked).toBeNull();
      const being = title({ docs: [late("a.pdf", { being_read: true })], bid: now });
      expect(sentence(being)).toMatch(/ The run going now is reading it\.$/);
    },
  );

  it("waits at a review, which sending back does not help", () => {
    const at = (open_gate: BidListItemResponse["open_gate"]) =>
      title({
        docs: [late("a.pdf")],
        bid: theBid({ run: run({ status: "waiting_for_human", step: "drafting" }), open_gate }),
      });
    const review = at(requirementGate());
    expect(sentence(review)).toMatch(
      / The run is waiting at a review\. Sending the review back does not read this file\. A new run does, once this one has ended\. Until then it blocks the sign-off\.$/,
    );
    expect(review.line.marked).toBeNull();
    expect(review.buttons).toEqual([
      {
        kind: "link",
        words: "See the review",
        primary: false,
        to: "/tenders/b1/requirements",
      },
      expect.objectContaining({ words: "Open the corrigendum" }),
    ]);
    expect(at(complianceGate()).buttons[0]).toMatchObject({ to: "/tenders/b1/compliance" });
    // The spend cap is approved or stopped, never sent back.
    const cap = {
      ...requirementGate(),
      gate_type: "cost_budget",
      summary: {},
    } as unknown as BidListItemResponse["open_gate"];
    expect(sentence(at(cap))).toMatch(
      / The run is waiting at its spend cap, and does not read it\./,
    );
    expect(at(cap).buttons[0]).toMatchObject({ to: "/tenders/b1" });
  });

  it("sends a person who may not see prices to the bid, not to the pricing review", () => {
    const gate = {
      ...requirementGate(),
      gate_type: "commercial_approval",
      summary: {},
    } as unknown as BidListItemResponse["open_gate"];
    const to = (actions: Actions) =>
      title({
        docs: [late("a.pdf")],
        actions,
        bid: theBid({ run: { ...GOING, status: "waiting_for_human" }, open_gate: gate }),
      }).buttons[0];
    expect(to(STARTS)).toMatchObject({ to: "/tenders/b1/commercial" });
    expect(to(TICKS)).toMatchObject({ to: "/tenders/b1" });
  });

  it("keeps its mark on a signed-off bid", () => {
    const words = title({ docs: [late("a.pdf")], bid: theBid(SIGNED) });
    expect(line(words)).toBe("Asha, [one file is not in this bid yet].");
    expect(sentence(words)).toMatch(
      / A new run takes its requirements\. The bid is signed off without it\.$/,
    );
  });

  it("opens the file by what it is", () => {
    const opens = (doc_type: string) =>
      buttons(title({ docs: [late("a.pdf", { doc_type })] })).at(-1);
    expect(opens("rfp")).toBe("Open the tender");
    expect(opens("clarification")).toBe("Open the answers");
    expect(opens("annexure")).toBe("Open the annexure");
    expect(opens("unclassified")).toBe("Open the file");
  });
});

describe("papers the tender asks for", () => {
  const three = [item("Form A"), item("Form B"), item("Form C")];

  // Change 3 of the review: said first, "These" seemed to mean the files.
  it("are missing, with what is said of the files last", () => {
    const words = title({ items: three });
    expect(line(words)).toBe("Asha, [three things are still missing].");
    expect(sentence(words)).toBe(
      "These are on the tender's own list of what to send, and each one blocks the sign-off until somebody ticks it off. Every file is read.",
    );
    expect(buttons(words)).toEqual(["Go through them"]);
    const reading = title({ items: three, docs: [rfp, ours("a", { parse_status: "parsing" })] });
    expect(sentence(reading)).toMatch(/ticks it off\. One file is still being read\.$/);

    const one = title({ items: [item("Form A")] });
    expect(line(one)).toBe("Asha, [one thing is still missing].");
    expect(sentence(one)).toBe(
      "This is on the tender's own list of what to send, and it blocks the sign-off until somebody ticks it off. Every file is read.",
    );
    expect(buttons(one)).toEqual(["Go to it"]);
  });

  it("are somebody else's to tick", () => {
    const words = title({ items: three, actions: ADDS });
    expect(line(words)).toBe("Three things are still missing.");
    expect(sentence(words)).toMatch(
      new RegExp(`ticks it off\\. ${CAN_TICK} can tick them off\\. Every file is read\\.$`),
    );
    expect(buttons(words)).toEqual([]);
  });

  // Correction 5: the sign-off may have waived them.
  it("are not asked for again once the bid is signed off", () => {
    const words = title({ items: three, bid: theBid(SIGNED) });
    expect(line(words)).toBe("Three things are still missing.");
    expect(sentence(words)).toBe(
      "These are on the tender's own list of what to send. The sign-off stands, but the next pack goes without them. Every file is read.",
    );
    expect(buttons(words)).toEqual(["Go through them"]);
  });

  const [was, now] = replacedBy(form, "form v2.pdf");
  const replaced = { docs: [rfp, was, now], items: [inHand("Form A", form.id)] };
  const marked = { items: [item("Form A", { status: "needs_review" })] };

  it("need another look", () => {
    const words = title(replaced);
    expect(line(words)).toBe("Asha, [one thing needs another look].");
    expect(sentence(words)).toBe(
      "Form A was to be sent with a file that has been replaced. Until somebody looks at it again, it blocks the sign-off.",
    );
    expect(buttons(words)).toEqual(["Choose its file"]);
    expect(sentence(title(marked))).toBe(
      "Form A is marked to be looked at again. Until somebody does, it blocks the sign-off.",
    );
    const two = title({ ...replaced, items: [...marked.items, inHand("Form B", form.id)] });
    expect(line(two)).toBe("Asha, [two things need another look].");
    expect(sentence(two)).toMatch(/^Form B was to be sent.* The other is marked below\.$/);
    expect(buttons(two)).toEqual(["Go through them"]);
  });

  it("need another look on a signed-off bid only when the file was replaced", () => {
    const signed = { bid: theBid(SIGNED) };
    expect(line(title({ ...replaced, ...signed }))).toBe("Asha, [one thing needs another look].");
    expect(sentence(title({ ...replaced, ...signed }))).toMatch(
      / The sign-off stands, but the next pack goes without it\.$/,
    );
    expect(line(title({ ...marked, ...signed }))).toBe("One thing needs another look.");
  });
});

describe("nothing is asked", () => {
  it("says everything only when nothing is left open", () => {
    expect(line(title())).toBe("Everything is read, Asha, and everything is in hand.");
    expect(line(title({ name: null }))).toBe("Everything is read, and everything is in hand.");
    // Correction 6: an optional paper nobody has.
    const optional = [inHand("Form A", form.id), item("Brochure", { mandatory: false })];
    expect(line(title({ items: optional }))).toBe(
      "Everything is read, Asha, and nothing required is missing.",
    );
    const comes = title().sentence;
    expect(sentenceText(comes)).toBe(
      "If the client sends a corrigendum, drop it here and TenderOS reads it.",
    );
    expect(sentenceText(comes, true)).toBe(
      "If the client sends a corrigendum, add it here and TenderOS reads it.",
    );
  });

  it("has no list, or one that could not be read", () => {
    const empty = title({ items: [] });
    expect(line(empty)).toBe("Everything is read, Asha.");
    expect(sentence(empty)).toMatch(
      /^The run found nothing on this tender that it asks you to send\. If/,
    );
    const lost = title({ items: null });
    expect(line(lost)).toBe("Every file is read, Asha.");
    expect(sentence(lost)).toBe("What this tender asks you to send could not be read just now.");
    expect(buttons(lost)).toEqual(["Check again"]);
    const unsure = title({ read: null });
    expect(line(unsure)).toBe("Every file is read, Asha.");
    expect(sentence(unsure)).toBe(
      "Whether a run has read this tender could not be checked just now.",
    );
  });

  it("says who can add, to a person who only reads", () => {
    const words = title({ actions: LOOKS });
    expect(line(words)).toBe("Two files, both of them read.");
    expect(sentence(words)).toBe(`${CAN_ADD} can add a file, or put a newer one in its place.`);
    expect(line(title({ actions: LOOKS, docs: [rfp], items: [] }))).toBe(
      "One file, and it is read.",
    );
    expect(sentence(title({ actions: LOOKS, roles: null }))).toBe(
      "Your role can read this page and cannot change it.",
    );
  });

  it("still being parsed after the reading", () => {
    const words = title({ docs: [rfp, ours("a.pdf", { parse_status: "queued" })] });
    expect(line(words)).toBe("TenderOS is reading one file, Asha.");
    expect(sentence(words)).toBe("It takes a few minutes for a long file.");
  });
});

describe("a closed bid", () => {
  const closed = (facts: Case = {}) => title({ bid: theBid({ status: "lost" }), ...facts });
  const ADD =
    " You can still add a file or put a newer one in its place, because a client can send something late.";

  it("says how its files stand, and asks nothing", () => {
    expect(line(closed())).toBe("Two files, both of them read.");
    expect(sentence(closed())).toBe(`This bid is closed.${ADD}`);
    expect(sentence(closed({ actions: LOOKS }))).toBe("This bid is closed.");
    expect(line(closed({ items: [item("Form A")] }))).toBe("Two files, both of them read.");
    expect(line(closed({ docs: [] }))).toBe("This bid has no documents.");
  });

  it("says that no run can read a late file, and never to start one", () => {
    const words = closed({ docs: [rfp, late("a.pdf")] });
    expect(line(words)).toBe("One file is not in this bid.");
    expect(sentence(words)).toBe(
      `This bid is closed. While it is closed, no run can read a.pdf.${ADD}`,
    );
    expect(buttons(words)).toEqual([]);
  });

  it("says that a file could not be read", () => {
    const words = closed({ docs: [failed("a.pdf")] });
    expect(line(words)).toBe("One file could not be read.");
    expect(sentence(words)).toBe(
      `This bid is closed. a.pdf is protected with a password, so TenderOS cannot read it.${ADD}`,
    );
    expect(buttons(words)).toEqual([]);
  });
});

// ------------------------------------------------------------ several at once

it("says the first of what is true, and the next once that is put right", () => {
  const parsing = doc("c.pdf", { parse_status: "parsing", extraction_state: "not_parsed" });
  const missing = item("Form B");
  const look = item("Form C", { status: "needs_review" });
  const order: [string, DocumentResponse[], SubmissionItemResponse[]][] = [
    ["problem", [rfp, failed("a.pdf"), late("b.pdf"), parsing], [missing, look]],
    ["not_in_bid", [rfp, late("b.pdf"), parsing], [missing, look]],
    ["missing", [rfp, parsing], [missing, look]],
    ["look_again", [rfp, parsing], [look]],
    ["parsing", [rfp, parsing], []],
    ["settled", [rfp], []],
  ];
  for (const [is, docs, items] of order) expect(title({ docs, items }).is).toBe(is);
  // Before a run has read the tender, files on their way come before one being read.
  expect(title({ docs: [parsing], items: [], read: false, sending: 1 }).is).toBe("sending");
});

// ------------------------------------------------------------ every combination

describe("every combination", () => {
  const [was, now] = replacedBy(form, "form v2.pdf");
  const DOCS: Record<string, DocumentResponse[]> = {
    none: [],
    ours: [form],
    read: [rfp, form],
    failed: [failed("a.pdf"), rfp],
    failedPrices: [failed("prices.xlsx", { doc_type: "pricing_workbook" }), rfp],
    noText: [doc("scan.pdf", { extraction_state: "no_text" })],
    late: [rfp, late("late.pdf")],
    lateTwo: [late("a.pdf"), late("b.pdf"), form],
    partly: [doc("rfp.pdf", { extraction_state: "partly_read" })],
    parsing: [rfp, doc("a.pdf", { parse_status: "parsing" })],
    replaced: [rfp, was, now],
  };
  const ITEMS: Record<string, SubmissionItemResponse[] | null> = {
    none: [],
    lost: null,
    missing: [item("Form A"), item("Form B")],
    look: [inHand("Form A", form.id), item("Form B", { status: "needs_review" })],
    optional: [item("Brochure", { mandatory: false })],
    done: [inHand("Form A", null)],
  };
  const RUNS: Record<string, Partial<BidListItemResponse>> = {
    none: { run: null },
    reading: { run: run() },
    going: { run: GOING },
    review: {
      run: { ...GOING, status: "waiting_for_human" },
      open_gate: requirementGate(),
    },
    ended: {},
    signedOff: SIGNED,
    closed: { status: "withdrawn" },
  };
  const PEOPLE = { STARTS, TICKS, ADDS, LOOKS, EVERYTHING };

  interface Walked {
    at: string;
    facts: TitleFacts;
    words: TitleWords;
  }
  const all: Walked[] = [];
  for (const [d, docs] of Object.entries(DOCS))
    for (const [i, items] of Object.entries(ITEMS))
      for (const [r, more] of Object.entries(RUNS))
        for (const [p, actions] of Object.entries(PEOPLE))
          for (const read of [true, false, null])
            for (const name of ["Asha", null])
              for (const roles of [ROLES, null])
                for (const sending of [0, 1]) {
                  const facts: TitleFacts = {
                    bid: theBid(more),
                    actions,
                    name,
                    roles,
                    files: filesOf(...docs),
                    items,
                    read,
                    sending,
                    view: VIEW,
                  };
                  all.push({
                    at: [d, i, r, p, read, name, roles === null, sending].join(" "),
                    facts,
                    words: titleWords(facts),
                  });
                }
  const breaking = (rule: (one: Walked) => boolean) =>
    all.filter((one) => !rule(one)).map((one) => `${one.at}: ${line(one.words)}`);
  const wholly = ({ words }: Walked) => `${said(words.line)} ${sentence(words)}`;

  it("walks a lot of them", () => expect(all.length).toBeGreaterThan(20_000));

  it("reads well: no gap, no hole, no double stop", () => {
    expect(
      breaking((one) => {
        const text = wholly(one);
        return (
          !/null|undefined|NaN|\[object| {2}|\.\.|\. \.| ,| \.|,\./.test(text) &&
          text === text.trim() &&
          /^[A-Z]/.test(said(one.words.line)) &&
          sentence(one.words).trim() === sentence(one.words)
        );
      }),
    ).toEqual([]);
  });

  it("marks words only for somebody who can do it now", () => {
    expect(
      breaking(({ facts, words }) => {
        if (words.line.marked === null) return true;
        const { actions, bid: of } = facts;
        const going = of.run !== null && ["running", "waiting_for_human"].includes(of.run.status);
        switch (words.is) {
          case "problem":
          case "no_files":
          case "no_tender":
            return actions.has("upload_client_docs");
          case "not_in_bid":
            return actions.has("create_bid") && !going;
          case "missing":
          case "look_again":
            return actions.has("review_requirements");
          default:
            return false;
        }
      }),
    ).toEqual([]);
  });

  it("gives a person who only reads no name with a task, and no button that changes the bid", () => {
    expect(
      breaking(
        ({ facts, words }) =>
          facts.actions !== LOOKS ||
          (words.line.marked === null &&
            words.buttons.every(({ kind }) => ["open", "check_again", "link"].includes(kind))),
      ),
    ).toEqual([]);
  });

  it("asks nothing on a closed bid: no mark, no name, no button, nothing missing", () => {
    expect(
      breaking((one) => {
        if (one.facts.bid.status === "created") return true;
        const text = wholly(one);
        return (
          one.words.line.marked === null &&
          one.words.buttons.length === 0 &&
          !/Asha|missing|another look|blocks|new run/.test(text)
        );
      }),
    ).toEqual([]);
  });

  it("says that something blocks the sign-off only while there is one to come", () => {
    expect(
      breaking((one) => one.facts.bid.outcome?.kind !== "signed_off" || !/block/.test(wholly(one))),
    ).toEqual([]);
  });

  it("puts a name on every line it marks, when the person has one", () => {
    expect(
      breaking(
        ({ facts, words }) =>
          words.line.marked === null ||
          (facts.name === null) === !said(words.line).startsWith("Asha, "),
      ),
    ).toEqual([]);
  });

  it("never says everything is read while a file is not, or in hand while a paper is not", () => {
    expect(
      breaking((one) => {
        const text = said(one.words.line);
        const { files, items } = one.facts;
        const unread = files.some(({ doc: { parse_status } }) => parse_status !== "parsed");
        const open = items === null || items.some(({ status }) => status !== "present");
        return (
          !(unread && /^(Everything|Every file|All|Both) .*read/.test(text)) &&
          !(open && /everything is in hand/.test(text))
        );
      }),
    ).toEqual([]);
  });
});
