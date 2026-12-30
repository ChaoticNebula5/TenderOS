import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { BidHistoryEntry, HistoryActionKey, HistoryTargetLabel } from "../api/client";
import type { DateView } from "../format/date";
import { bid, outcome, run } from "../home/testBids";
import { bidMoment } from "./bidMoment";
import { nowWords, plain } from "./bidWords";
import {
  FINDING_KIND,
  PRICING_KIND,
  PRICING_ONLY,
  entryDayAndTime,
  entryTime,
  historySentence,
  historyWords,
  isLarge,
} from "./historyWords";
import { ASHA, GONE, MEERA, TENDEROS, codes, entry, label } from "./testHistory";

// Every word of a bid's history. The rows are made up, in the api's shapes.

const REPO = join(__dirname, "../../../..");
const NOW = new Date("2026-12-18T06:30:00Z");
const INDIA: DateView = { now: NOW, viewerZone: "Asia/Kolkata" };

const say = (one: BidHistoryEntry, myId = "u1") => historySentence(historyWords(one, myId));
const more = (one: BidHistoryEntry) => historyWords(one, "u1").more;

const files = (...names: string[]) => names.map((name) => label({ kind: "document", name }));
const review = (name: string, detail: string) => label({ kind: "approval_gate", name, detail });
const work = (...types: string[]) => types.map((name) => label({ kind: "workflow_task", name }));

// key, one row, three rows with three targets (or three rows about the bid).
const EVERY_KEY: Record<
  Exclude<HistoryActionKey, "work_finished" | "review_decided" | "review_sent_back">,
  [one: string, many: string]
> = {
  bid_created: ["You created the bid.", "You created the bid."],
  bid_marked_submitted: ["You marked the bid submitted.", "You marked the bid submitted."],
  bid_marked_withdrawn: ["You withdrew the bid.", "You withdrew the bid."],
  bid_marked_won: ["You marked the bid won.", "You marked the bid won."],
  bid_marked_lost: ["You marked the bid lost.", "You marked the bid lost."],
  bid_reopened: ["You opened the bid again.", "You opened the bid again."],
  bid_details_edited: ["You edited the bid's details.", "You edited the bid's details 3 times."],
  submission_pack_requested: ["You asked for the pack.", "You asked for the pack 3 times."],
  claims_check_again_requested: [
    "You asked for the proposal's claims to be checked again.",
    "You asked for the proposal's claims to be checked again 3 times.",
  ],
  document_added: ["You added a document.", "You added 3 documents."],
  document_processed_again: ["You had a document read again.", "You had 3 documents read again."],
  document_kind_changed: ["You changed a document's kind.", "You changed the kind of 3 documents."],
  document_replaced: ["You replaced a document.", "You replaced 3 documents."],
  document_removed: ["You removed a document.", "You removed 3 documents."],
  run_started: ["You started a run.", "You started 3 runs."],
  run_cancelled: ["You cancelled the run.", "You cancelled 3 runs."],
  run_stopped_worker_lost: [
    "The run stopped. The machine running it was lost.",
    "3 runs stopped. Each time: The machine running it was lost.",
  ],
  run_stopped_timed_out: [
    "The run stopped. It ran past its time limit.",
    "3 runs stopped. Each time: It ran past its time limit.",
  ],
  submission_pack_built: ["You built the pack.", "You built the pack 3 times."],
  requirement_confirmed: ["You confirmed a requirement.", "You confirmed 3 requirements."],
  requirement_set_aside: ["You set a requirement aside.", "You set 3 requirements aside."],
  requirement_restored: ["You brought back a requirement.", "You brought back 3 requirements."],
  requirement_edited: ["You edited a requirement.", "You edited 3 requirements."],
  requirements_merged: ["You merged requirements.", "You merged requirements 3 times."],
  requirement_split: ["You split a requirement.", "You split 3 requirements."],
  requirement_check_requested: [
    "You asked for a requirement to be checked again.",
    "You asked for 3 requirements to be checked again.",
  ],
  submission_item_changed: ["You updated a submission form.", "You updated 3 submission forms."],
  compliance_approved: ["You approved an answer.", "You approved 3 answers."],
  compliance_confirmed_together: ["You confirmed an answer.", "You confirmed 3 answers at once."],
  compliance_overridden: ["You changed an answer.", "You changed 3 answers."],
  compliance_tenderos_answer_taken: [
    "You took TenderOS's answer.",
    "You took TenderOS's answer for 3 requirements.",
  ],
  compliance_approval_cleared_on_reevaluation: [
    "You took back an approval when it checked again.",
    "You took back 3 approvals when it checked again.",
  ],
  compliance_approval_cleared_on_requirement_edit: [
    "You asked for an answer to be approved again, because its requirement changed.",
    "You asked for 3 answers to be approved again, because their requirements changed.",
  ],
  compliance_check_requested: [
    "You asked for an answer to be checked again.",
    "You asked for 3 answers to be checked again.",
  ],
  candidate_selected: ["You chose a person.", "You chose 3 people."],
  candidate_deselected: ["You took a person off the team.", "You took 3 people off the team."],
  knowledge_selected: ["You chose a knowledge item.", "You chose 3 knowledge items."],
  knowledge_deselected: ["You left out a knowledge item.", "You left out 3 knowledge items."],
  knowledge_change_reapply_requested: [
    "You asked for a knowledge change to be applied again.",
    "You asked for a knowledge change to be applied again 3 times.",
  ],
  proposal_section_edited: [
    "You edited a section of the proposal.",
    "You edited 3 sections of the proposal.",
  ],
  redteam_finding_resolved: [
    "You settled a finding of the final check.",
    "You settled 3 findings of the final check.",
  ],
  pricing_finding_resolved: ["You settled a pricing finding.", "You settled 3 pricing findings."],
  pricing_unit_set: [
    "You said what unit a workbook's prices are in.",
    "You said what unit 3 workbooks' prices are in.",
  ],
};

// About the bid or a run: the api gives these no labels.
const NO_TARGET = /^(bid_|submission_pack_|claims_|run_)/;

describe("every key", () => {
  it.each(Object.entries(EVERY_KEY))("%s, for one and for three", (name, [one, three]) => {
    const key = name as HistoryActionKey;
    const targets = (count: number): HistoryTargetLabel[] =>
      NO_TARGET.test(key) ? [] : Array.from({ length: count }, () => label());
    expect(say(entry({ [key]: 1 }, { labels: { [key]: targets(1) } }))).toBe(one);
    expect(say(entry({ [key]: 3 }, { labels: { [key]: targets(3) } }))).toBe(three);
  });

  it("is large for a decision, how the bid stands, and a run starting or ending", () => {
    const every = [
      ...Object.keys(EVERY_KEY),
      "work_finished",
      "review_decided",
      "review_sent_back",
    ] as HistoryActionKey[];
    expect(every).toHaveLength(46);
    expect(every.filter(isLarge)).toEqual([
      "bid_created",
      "bid_marked_submitted",
      "bid_marked_withdrawn",
      "bid_marked_won",
      "bid_marked_lost",
      "bid_reopened",
      "run_started",
      "run_cancelled",
      "run_stopped_worker_lost",
      "run_stopped_timed_out",
      "review_decided",
      "review_sent_back",
    ]);
  });
});

describe("who", () => {
  it("is you, a person by name, TenderOS, or someone with no name", () => {
    const by = (actor: BidHistoryEntry["actor"]) => entry({ bid_details_edited: 1 }, { actor });
    expect(say(by(ASHA))).toBe("You edited the bid's details.");
    expect(say(by(MEERA))).toBe("Meera Iyer edited the bid's details.");
    expect(say(by(GONE))).toBe("Someone edited the bid's details.");
    expect(say(entry({ submission_pack_built: 1 }, { actor: TENDEROS }))).toBe(
      "TenderOS built the pack.",
    );
    // The person reading is not known yet: nobody is "You".
    expect(historyWords(by(GONE), null).who).toBe("Someone");
  });

  it("is nobody when a run stopped", () => {
    const words = historyWords(entry({ run_stopped_timed_out: 1 }, { actor: TENDEROS }), "u1");
    expect(words.who).toBeNull();
    expect(words.large).toBe(true);
  });
});

describe("how many", () => {
  it("counts the things named, not the rows, below three", () => {
    // One requirement, edited four times.
    const four = entry(
      { requirement_edited: 4 },
      { labels: { requirement_edited: codes("REQ-014") } },
    );
    expect(say(four)).toBe("You edited a requirement.");
    expect(more(four)).toBe("REQ-014");
    const two = entry(
      { requirement_edited: 5 },
      { labels: { requirement_edited: codes("REQ-014", "REQ-021") } },
    );
    expect(say(two)).toBe("You edited 2 requirements.");
  });

  it("says several when the rows can be more than the things", () => {
    const one = entry(
      { requirement_edited: 4 },
      { labels: { requirement_edited: codes("REQ-014", "REQ-021", "REQ-030") } },
    );
    expect(say(one)).toBe("You edited several requirements.");
    expect(more(one)).toBe("Among them REQ-014, REQ-021 and REQ-030");
  });

  it("counts every row where each is a thing of its own", () => {
    const approved = entry(
      { compliance_approved: 4 },
      { labels: { compliance_approved: codes("REQ-014", "REQ-021", "REQ-030") } },
    );
    expect(say(approved)).toBe("You approved 4 answers.");
    expect(more(approved)).toBe("REQ-014, REQ-021, REQ-030 and 1 more");
    const added = entry(
      { document_added: 12 },
      { labels: { document_added: files("Tender.pdf", "Annexure A.pdf", "Prices.xlsx") } },
    );
    expect(say(added)).toBe("You added 12 documents.");
    expect(more(added)).toBe("Tender.pdf, Annexure A.pdf, Prices.xlsx and 9 more");
  });

  it("says a whole list confirmed at once in one line, and names three of them", () => {
    const together = entry(
      { compliance_confirmed_together: 34 },
      { labels: { compliance_confirmed_together: codes("ELG-001", "ELG-002", "ELG-003") } },
    );
    expect(say(together)).toBe("You confirmed 34 answers at once.");
    expect(more(together)).toBe("ELG-001, ELG-002, ELG-003 and 31 more");
  });

  it("does not count TenderOS's answers taken: one requirement's can be taken twice", () => {
    // Taken, changed by a person and taken again.
    const taken = entry(
      { compliance_tenderos_answer_taken: 5 },
      { labels: { compliance_tenderos_answer_taken: codes("REQ-014", "REQ-021", "REQ-030") } },
    );
    expect(say(taken)).toBe("You took TenderOS's answer for several requirements.");
  });

  it("says one answer when the same one was approved three times", () => {
    // Approved, opened again and approved, twice over: three rows, one answer.
    // Three rows of three different answers would be "3 answers".
    const again = entry(
      { compliance_approved: 3 },
      { labels: { compliance_approved: codes("REQ-014") } },
    );
    expect(say(again)).toBe("You approved an answer.");
    expect(more(again)).toBe("REQ-014");
  });

  it("says how often when each row is one time", () => {
    expect(say(entry({ submission_pack_requested: 2 }))).toBe("You asked for the pack twice.");
    // The same two requirements merged over and over: the times are the rows.
    const merged = entry(
      { requirements_merged: 5 },
      { labels: { requirements_merged: codes("REQ-014") } },
    );
    expect(say(merged)).toBe("You merged requirements 5 times.");
  });
});

describe("what it was done to", () => {
  it("leaves out a target that is gone", () => {
    const some = entry(
      { requirement_set_aside: 3 },
      { labels: { requirement_set_aside: [...codes("REQ-014"), label(), label()] } },
    );
    expect(say(some)).toBe("You set 3 requirements aside.");
    expect(more(some)).toBe("REQ-014 and 2 more");
    const none = entry(
      { document_removed: 2 },
      { labels: { document_removed: [label(), label()] } },
    );
    expect(say(none)).toBe("You removed 2 documents.");
    expect(more(none)).toBeNull();
  });

  it("names people with their role", () => {
    const chose = entry(
      { candidate_selected: 2 },
      {
        labels: {
          candidate_selected: [
            label({ kind: "role_match", name: "Project manager", detail: "Kavita Joshi" }),
            label({ kind: "role_match", name: "Signalling lead", detail: "Imran Shaikh" }),
          ],
        },
      },
    );
    expect(more(chose)).toBe("Kavita Joshi as Project manager, Imran Shaikh as Signalling lead");
  });

  it("names a finding by its kind, in the api's own words, and never raw", () => {
    const settled = entry(
      { redteam_finding_resolved: 3 },
      {
        labels: {
          redteam_finding_resolved: [
            label({ kind: "redteam_finding", name: "vague_claim" }),
            label({ kind: "redteam_finding", name: "vague_claim" }),
            label({ kind: "redteam_finding", name: "a_new_kind" }),
          ],
        },
      },
    );
    expect(more(settled)).toBe("A claim that is too vague and 1 more");
  });

  it("says who sees a pricing line", () => {
    const settled = entry(
      { pricing_finding_resolved: 1 },
      {
        family: "pricing",
        labels: {
          pricing_finding_resolved: [
            label({ kind: "pricing_finding", name: "missing_cell", detail: "Labour" }),
          ],
        },
      },
    );
    expect(more(settled)).toBe(`A missing price on the sheet Labour. ${PRICING_ONLY}`);
    expect(more(entry({ pricing_unit_set: 1 }, { family: "pricing" }))).toBe(PRICING_ONLY);
    // A finding about no sheet.
    const loose = label({ kind: "pricing_finding", name: "unpriced_requirement" });
    expect(
      more(
        entry({ pricing_finding_resolved: 1 }, { labels: { pricing_finding_resolved: [loose] } }),
      ),
    ).toBe("A requirement with no price");
  });

  it("has the api's words for every kind of finding", () => {
    const api = readFileSync(
      join(REPO, "packages/tenderos_backend/src/tenderos_backend/domain/readiness_wording.py"),
      "utf8",
    );
    const table = (name: string) => {
      const body = new RegExp(`^${name}: dict\\[str, str\\] = \\{\\n([\\s\\S]*?)^\\}`, "m").exec(
        api,
      );
      expect(body, `${name} in readiness_wording.py`).not.toBeNull();
      return Object.fromEntries(
        [...body![1].matchAll(/^ {4}"(\w+)": "(.*)",$/gm)].map(([, key, words]) => [
          key,
          words.charAt(0).toLowerCase() + words.slice(1),
        ]),
      );
    };
    expect(FINDING_KIND).toEqual(table("FINDING_WORDS"));
    expect(PRICING_KIND).toEqual(table("PRICING_WORDS"));
  });
});

describe("TenderOS's work", () => {
  const done = (...types: string[]) =>
    say(
      entry(
        { work_finished: types.length },
        { actor: TENDEROS, family: "tenderos_work", labels: { work_finished: work(...types) } },
      ),
    );

  it("is said by what was finished", () => {
    expect(done("requirement_extraction")).toBe("TenderOS finished reading the tender.");
    expect(done("compliance_analysis")).toBe("TenderOS finished checking compliance.");
    expect(done("talent_analysis")).toBe("TenderOS finished proposing the team.");
    expect(done("commercial_validation")).toBe("TenderOS finished checking pricing.");
    expect(done("commercial_validation", "compliance_analysis")).toBe(
      "TenderOS finished checking compliance and pricing.",
    );
    expect(done("commercial_validation", "talent_analysis", "compliance_analysis")).toBe(
      "TenderOS finished proposing the team and checking compliance and pricing.",
    );
    expect(done("a_new_task")).toBe("TenderOS finished a step of its work.");
  });
});

describe("reviews", () => {
  const decided = (...labels: HistoryTargetLabel[]) =>
    say(
      entry(
        { review_decided: labels.length },
        { actor: MEERA, family: "reviews", labels: { review_decided: labels.slice(0, 3) } },
      ),
    );

  it.each([
    ["requirement_review", "confirmed the requirements", "the requirements review"],
    ["cost_budget", "approved more AI spend", "the AI spend review"],
    ["compliance_review", "confirmed the compliance answers", "the compliance review"],
    ["resource_selection", "confirmed the team", "the team review"],
    ["commercial_approval", "approved pricing", "the pricing review"],
    ["finding_resolution", "settled the final check", "the final check"],
    ["final_readiness", "signed the bid off", "the sign-off"],
  ])("%s, approved, stopped and asked for changes", (type, approved, at) => {
    expect(decided(review(type, "approved"))).toBe(`Meera Iyer ${approved}.`);
    expect(decided(review(type, "rejected"))).toBe(`Meera Iyer stopped the bid at ${at}.`);
    expect(decided(review(type, "changes_requested"))).toBe(
      `Meera Iyer asked for changes at ${at}.`,
    );
  });

  it("joins two decisions, and says when there were more than it can name", () => {
    expect(
      decided(review("resource_selection", "approved"), review("compliance_review", "approved")),
    ).toBe("Meera Iyer confirmed the compliance answers and the team.");
    expect(
      decided(review("commercial_approval", "approved"), review("resource_selection", "approved")),
    ).toBe("Meera Iyer confirmed the team and approved pricing.");
    const type = "requirement_review";
    expect(
      decided(
        review("commercial_approval", "approved"),
        review("resource_selection", "approved"),
        review("compliance_review", "approved"),
        review(type, "approved"),
      ),
    ).toBe(
      "Meera Iyer confirmed the compliance answers and the team, approved pricing and decided another review.",
    );
  });

  it("names no review it does not know", () => {
    expect(decided(label({ kind: "approval_gate" }))).toBe("Meera Iyer decided a review.");
    expect(decided(review("a_new_review", "approved"))).toBe("Meera Iyer decided a review.");
    expect(decided(review("final_readiness", "pending"))).toBe("Meera Iyer decided a review.");
  });

  it("says where a bid was sent back", () => {
    const back = (...types: string[]) =>
      entry(
        { review_sent_back: types.length },
        {
          actor: MEERA,
          family: "reviews",
          labels: { review_sent_back: types.map((one) => review(one, "changes_requested")) },
        },
      );
    expect(say(back("compliance_review"))).toBe(
      "Meera Iyer sent the bid back at the compliance review.",
    );
    expect(say(back("final_readiness"))).toBe("Meera Iyer sent the bid back from the sign-off.");
    const twice = back("compliance_review", "resource_selection");
    expect(say(twice)).toBe("Meera Iyer sent the bid back twice.");
    expect(more(twice)).toBe("At the compliance review, at the team review");
    expect(say(entry({ review_sent_back: 1 }))).toBe("You sent the bid back.");
  });
});

describe("an entry with several keys", () => {
  it("says the large ones, and the rest under them", () => {
    const one = entry({
      submission_pack_requested: 1,
      bid_marked_submitted: 1,
      bid_details_edited: 2,
    });
    expect(say(one)).toBe("You marked the bid submitted.");
    expect(more(one)).toBe("Also edited the bid's details twice and asked for the pack.");
    expect(historyWords(one, "u1").large).toBe(true);
  });

  it("joins two large ones, and never says which came first", () => {
    const one = entry({ bid_reopened: 1, bid_marked_withdrawn: 1 });
    expect(say(one)).toBe("You withdrew the bid and opened the bid again.");
  });

  it("with no large one, says the two with the most rows and what each was done to", () => {
    const one = entry(
      { requirement_split: 1, requirement_confirmed: 3, requirement_edited: 2 },
      {
        labels: {
          requirement_split: codes("REQ-007"),
          requirement_confirmed: codes("REQ-001", "REQ-002", "REQ-003"),
          requirement_edited: codes("REQ-014", "REQ-021"),
        },
      },
    );
    expect(say(one)).toBe("You confirmed 3 requirements and edited 2 requirements.");
    expect(more(one)).toBe(
      "Confirmed 3 requirements: REQ-001, REQ-002, REQ-003. Edited 2 requirements: REQ-014, REQ-021. Also split a requirement (REQ-007).",
    );
  });
});

describe("the two endings", () => {
  // The Bid page and the history say them in the same words.
  it.each([
    ["TIMED_OUT", "run_stopped_timed_out"],
    ["WORKER_LOST", "run_stopped_worker_lost"],
  ] as const)("%s reads as on the Bid page", (code, key) => {
    const item = bid({
      documents: { total: 1, parsed: 1, failed: 0 },
      run: run({ status: "failed", completed_at: null }),
      outcome: outcome("failed", { decided_at: null, reason: { code, message: "" } }),
    });
    const { moment, holder } = bidMoment(item, new Set(), { sending: false, tasks: null });
    const page = plain(
      nowWords({
        bid: item,
        moment,
        holder,
        actions: new Set(),
        name: null,
        myId: null,
        docs: null,
        gates: null,
        gatesFailed: false,
        pack: { pack: undefined, failed: false, making: false },
        history: { waiting: false, entries: null },
        signOff: null,
        batch: null,
        roles: null,
        view: INDIA,
      }).sentence,
    );
    const { why } = historyWords(entry({ [key]: 1 }, { actor: TENDEROS }), "u1");
    expect(why).not.toBeNull();
    expect(page.startsWith(why!)).toBe(true);
  });
});

describe("when", () => {
  // 23:59 on 17 Dec and 00:01 on 18 Dec in India: one day in UTC.
  const BEFORE = "2026-12-17T18:29:00Z";
  const AFTER = "2026-12-17T18:31:00Z";
  const between = (first_at: string, at: string) =>
    entry({ bid_details_edited: 2 }, { first_at, at });

  it("is one time for one row, and for two in the same minute", () => {
    expect(entryTime(between("2026-12-18T04:42:00Z", "2026-12-18T04:42:40Z"), INDIA)).toBe("10:12");
    expect(entryTime(between("2026-12-18T04:42:00Z", "2026-12-18T04:50:00Z"), INDIA)).toBe(
      "10:12 to 10:20",
    );
  });

  it("says when it began the day before, in India's days", () => {
    expect(entryTime(between(BEFORE, AFTER), INDIA)).toBe("from 23:59 the day before to 00:01");
    expect(entryTime(between("2026-12-16T18:29:00Z", AFTER), INDIA)).toBe(
      "from 23:59 on 16 Dec to 00:01",
    );
  });

  it("says IST once to a person elsewhere", () => {
    const view = { now: NOW, viewerZone: "Europe/London" };
    expect(entryTime(between("2026-12-18T04:42:00Z", "2026-12-18T04:50:00Z"), view)).toBe(
      "10:12 to 10:20 IST",
    );
    expect(entryTime(between("2026-12-18T04:42:00Z", "2026-12-18T04:42:00Z"), view)).toBe(
      "10:12 IST",
    );
  });

  it("has its day for the Bid page, today by name", () => {
    expect(entryDayAndTime(between(AFTER, AFTER), INDIA)).toBe("Today, 00:01");
    expect(entryDayAndTime(between(BEFORE, BEFORE), INDIA)).toBe("17 Dec, 23:59");
    expect(entryDayAndTime(between("2025-12-17T04:42:00Z", "2025-12-17T04:42:00Z"), INDIA)).toBe(
      "17 Dec 2025, 10:12",
    );
  });
});
