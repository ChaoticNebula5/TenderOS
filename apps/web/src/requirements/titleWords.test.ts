import { describe, expect, it } from "vitest";
import type {
  BidListItemResponse,
  DocumentResponse,
  GateResponse,
  RequirementDetailResponse,
  RunStep,
} from "../api/client";
import { said } from "../bid/wordParts";
import type { Rich } from "../bid/wordParts";
import { bid, outcome, run } from "../home/testBids";
import { pageMoment } from "./pageMoment";
import {
  ASHA,
  ROLES,
  VIEW,
  VIKRAM,
  can,
  decidedReview,
  looked,
  marked,
  needing,
  openReview,
  otherReview,
  place,
  requirement,
  setAside,
  signOffSentBack,
  some,
} from "./testRequirements";
import { countsOf, isRedo, titleWords } from "./titleWords";

// Every title, lead and button of the page. First the sentences one by one,
// then every combination of step, review, list and role, for the rules that
// hold in all of them.

const plain = (words: Rich) =>
  words
    .map((part) => (typeof part === "string" ? part : part.b))
    .join("")
    .replace(/\s+/g, " ")
    .trim();

const WAITS = run({ status: "waiting_for_human", step: "awaiting_requirement_review" });
const READS = run({ status: "running", step: "extracting_requirements" });
const at = (step: RunStep, status: "running" | "waiting_for_human" = "running") =>
  run({ status, step });

interface Case {
  role?: string;
  name?: string | null;
  all?: RequirementDetailResponse[];
  gates?: GateResponse[];
  docs?: DocumentResponse[] | null;
  more?: Partial<BidListItemResponse>;
}

function page({
  role = "bid_manager",
  name = "Asha",
  all = some(3),
  gates = [openReview()],
  docs = null,
  more = {},
}: Case = {}) {
  const facts = { bid: bid({ id: "b1", run: WAITS, ...more }), all, gates };
  const words = titleWords({
    ...facts,
    moment: pageMoment(facts),
    docs,
    actions: can(role),
    name,
    myId: ASHA.id,
    roles: ROLES,
    view: VIEW,
  });
  return {
    title: said(words.line),
    band: words.line.marked,
    lead: plain(words.lead),
    before: words.before,
    note: words.note,
    button: words.button?.words ?? null,
    to: words.button?.to ?? null,
    primary: words.button?.primary ?? null,
    bold: words.lead.flatMap((part) => (typeof part === "string" ? [] : [part.b])),
    saysWho: words.saysWho,
  };
}

const newer = (id: string, supersedes: string, more: Partial<DocumentResponse> = {}) =>
  ({
    id,
    supersedes_document_id: supersedes,
    parse_status: "parsed",
    created_at: "2026-12-21T05:00:00Z",
    ...more,
  }) as DocumentResponse;

const LOOKER = { role: "talent_reviewer" };
// A review that was opened again.
const SECOND = { gate_id: "g-2", send_back_number: 1 };

describe("the review is open", () => {
  it("some need a look", () => {
    const two = [...some(36), needing("EXP-001"), needing("EXP-002")];
    expect(page({ all: two })).toMatchObject({
      title: "Asha, two requirements need a look.",
      band: "two requirements need a look",
      lead: "TenderOS took 38 requirements out of the tender, all of them mandatory, and checked each one against its page. Two do not match.",
      button: null,
    });
    expect(page({ all: two, name: null }).title).toBe("Two requirements need a look.");
    expect(page({ all: two, ...LOOKER })).toMatchObject({
      title: "Two requirements still need a look.",
      band: null,
    });
    expect(page({ all: [requirement("A-1"), needing("A-2")] }).title).toBe(
      "Asha, one requirement needs a look.",
    );
    expect(page({ all: [requirement("A-1"), needing("A-2")], ...LOOKER }).title).toBe(
      "One requirement still needs a look.",
    );
  });

  it("the lead says what each check came to", () => {
    const optional = some(2, "SUB").map((one) => ({ ...one, mandatory: false, verified: false }));
    const lead = (...all: RequirementDetailResponse[]) => page({ all }).lead;
    expect(lead(...optional, ...some(4), needing("EXP-001"))).toBe(
      "TenderOS took seven requirements out of the tender, five of them mandatory, and checked each mandatory one against its page. One does not match.",
    );
    expect(lead(...optional, ...some(4), needing("EXP-001", "not_checked"))).toBe(
      "TenderOS took seven requirements out of the tender, five of them mandatory. Four of those match their page, and one it could not check.",
    );
    expect(
      lead(...some(4), needing("EXP-001", "not_checked"), needing("EXP-002"), needing("EXP-003")),
    ).toBe(
      "TenderOS took seven requirements out of the tender, all of them mandatory. Four of those match their page, two do not, and one it could not check.",
    );
    expect(lead(needing("EXP-001", "not_checked"), needing("EXP-002", "not_checked"))).toBe(
      "TenderOS took two requirements out of the tender, both of them mandatory. It could not check any of those.",
    );
    expect(lead(needing("EXP-001"))).toBe(
      "TenderOS took one requirement out of the tender, and it is mandatory. It does not match its page.",
    );
  });

  it("says less of a list that somebody has touched", () => {
    const lead = (...all: RequirementDetailResponse[]) => page({ all }).lead;
    expect(lead(looked("A-1"), requirement("A-2"), needing("A-3"))).toBe(
      "There are three requirements, all of them mandatory. One still needs a look.",
    );
    // One set aside is not on the list, but the list is not TenderOS's any more.
    expect(lead(setAside("A-1"), requirement("A-2"), needing("A-3"))).toBe(
      "There are two requirements, both of them mandatory. One still needs a look.",
    );
    expect(lead(looked("A-1"), requirement("A-2", { mandatory: false }))).toBe(
      "There are two requirements, one of them mandatory. Nothing is left to look at. Finish the review when you are ready.",
    );
  });

  it("somebody has looked at every one, so only the review needs a yes", () => {
    const settled = (count: number, mandatory = count) =>
      Array.from({ length: count }, (_, nth) =>
        looked(`A-${nth}`, "confirmed", ASHA, { mandatory: nth < mandatory }),
      );
    expect(page({ all: settled(38, 24) })).toMatchObject({
      title: "Asha, the review needs your yes.",
      band: "the review needs your yes",
      lead: "Somebody has looked at all 38 requirements, 24 of them mandatory. Finish the review when you are ready.",
    });
    expect(page({ all: settled(38, 24), name: null }).title).toBe("The review needs your yes.");
    expect(page({ all: settled(38, 24), ...LOOKER })).toMatchObject({
      title: "The review is waiting for a yes.",
      band: null,
      lead: "Somebody has looked at all 38 requirements, 24 of them mandatory.",
    });
    expect(page({ all: settled(2) }).lead).toMatch(
      /^Somebody has looked at both requirements, both of them mandatory\. Finish/,
    );
    expect(page({ all: settled(1, 0) }).lead).toMatch(
      /^Somebody has looked at the one requirement, and it is optional\. Finish/,
    );
    // One set aside is not on the list, and one nobody has looked at is.
    expect(page({ all: [...settled(3), setAside("B-1")] }).title).toMatch(/the review needs/);
    expect(page({ all: [...settled(3), requirement("B-1")] }).title).toBe(
      "Asha, four requirements need your yes.",
    );
  });

  it("nothing needs a look", () => {
    expect(page({ all: some(38) })).toMatchObject({
      title: "Asha, 38 requirements need your yes.",
      band: "38 requirements need your yes",
      lead: "TenderOS took them out of the tender, all of them mandatory, and every one matches its page. Read them through, then finish the review.",
    });
    const none = some(3).map((one) => ({ ...one, mandatory: false, verified: false }));
    expect(page({ all: none }).lead).toBe(
      "TenderOS took them out of the tender, none of them mandatory. Read them through, then finish the review.",
    );
    expect(page({ all: some(1) })).toMatchObject({
      title: "Asha, one requirement needs your yes.",
      lead: "TenderOS took it out of the tender. It is mandatory, and it matches its page. Read it through, then finish the review.",
    });
    expect(page({ all: some(38), ...LOOKER })).toMatchObject({
      title: "38 requirements are waiting for a yes.",
      band: null,
      lead: "TenderOS took them out of the tender, all of them mandatory, and every one matches its page. You or Vikram Menon confirms them.",
    });
  });

  it("nothing is on the list", () => {
    expect(page({ all: [] })).toMatchObject({
      title: "Asha, the review needs you.",
      band: "the review needs you",
      lead: "TenderOS read the documents and found nothing that the tender asks of you. If that cannot be right, send the review back and say where to look, or stop the bid and add the right documents.",
    });
    const last = openReview({ allowed_decisions: ["approve", "reject"] });
    expect(page({ all: [], gates: [last] }).lead).not.toMatch(/send the review back/);
    expect(page({ all: [], ...LOOKER })).toMatchObject({
      title: "The review is waiting.",
      band: null,
      lead: "TenderOS read the documents and found nothing that the tender asks of you.",
    });
  });

  it("people set all of them aside, which is not 'found nothing'", () => {
    const all = [setAside("A-1"), setAside("A-2")];
    expect(page({ all }).lead).toBe(
      "Both requirements are set aside, so nothing is left to confirm. Bring back what still counts, or finish the review with an empty list.",
    );
    expect(page({ all: [setAside("A-1")] }).lead).toMatch(
      /^The one requirement here is set aside, so nothing is left/,
    );
    expect(page({ all, ...LOOKER }).lead).not.toMatch(/Bring back|finish/);
  });

  it("was opened again: who sent it back, with their note", () => {
    const signOff = signOffSentBack("Clause 4.2 is missing.");
    const again = openReview({ ...SECOND, reopened_from_gate_id: signOff.gate_id });
    expect(page({ gates: [decidedReview(), signOff, again] }).before).toEqual({
      words: "The sign-off was sent back to Requirements by Vikram Menon with this note:",
      note: "Clause 4.2 is missing.",
    });
    const own = decidedReview("request_changes", { notes: "Look at page 40." });
    const mineAgain = openReview({ ...SECOND, reopened_from_gate_id: own.gate_id });
    expect(page({ gates: [own, mineAgain] }).before).toEqual({
      words: "You sent this review back with this note:",
      note: "Look at page 40.",
    });
    expect(page().before).toBeNull();
  });
});

describe("TenderOS reads", () => {
  const reading = (more: Case = {}) => page({ all: [], gates: [], more: { run: READS }, ...more });
  it("for the first time", () => {
    expect(reading()).toMatchObject({
      title: "TenderOS is reading the tender, Asha.",
      band: null,
      lead: "What the tender asks of you is listed here when all of it is read. You can close this page. Home will say when it is your move.",
      button: null,
    });
    expect(reading({ name: null }).title).toBe("TenderOS is reading the tender.");
    expect(reading(LOOKER).title).toBe("TenderOS is reading the tender.");
    const parts = (done: number, total: number) =>
      reading({ more: { run: { ...READS, extraction: { done, total } } } }).lead;
    expect(parts(12, 30)).toMatch(/^12 of 30 parts read\. What the tender asks/);
    expect(parts(30, 30)).toMatch(
      /^All 30 parts are read\. TenderOS is checking the mandatory requirements against their pages\. You can close/,
    );
    expect(parts(0, 0)).toMatch(/^What the tender asks/);
  });

  it.each(["planning", null] as const)("before that step has begun (%s)", (step) => {
    expect(reading({ more: { run: run({ status: "running", step }) } }).title).toBe(
      "TenderOS is reading the tender, Asha.",
    );
  });

  it("over the list of the run before", () => {
    expect(reading({ all: some(3) }).lead).toMatch(
      /Below is the list from the last run\. It can change until this is done\.$/,
    );
  });

  it("again, because this review was sent back", () => {
    const back = decidedReview("request_changes", { notes: "Look at page 40." });
    expect(reading({ gates: [back], all: some(3) })).toMatchObject({
      title: "TenderOS is reading the tender again.",
      band: null,
      lead: "It looks for what your note says. Everything you changed or set aside stays as you left it, and this review opens again when it is done. Until then the list below can change.",
      note: null,
    });
    const theirs = decidedReview("request_changes", { notes: "Look at page 40.", by: VIKRAM });
    expect(reading({ gates: [theirs] }).lead).toMatch(
      /^It looks for what the note says\. Everything that was changed or set aside stays as it was left/,
    );
  });

  it("again, because the sign-off sent it back", () => {
    const words = reading({ gates: [decidedReview(), signOffSentBack()], all: some(3) });
    expect(words.title).toBe("TenderOS is reading the tender again.");
    expect(words.note?.text).toBe("Clause 4.2 is missing.");
  });
});

describe("nothing was ever listed", () => {
  const empty = (more: Partial<BidListItemResponse>, role = "bid_manager") =>
    page({ all: [], gates: [], more, role });
  it("with no run", () => {
    expect(empty({ run: null })).toMatchObject({
      title: "Asha, nothing is taken out of this tender yet.",
      band: null,
      lead: "Start the run, and TenderOS reads every page and lists what the tender asks of you, each with the page it came from.",
      button: "Go to the bid and start",
      to: "/tenders/b1",
    });
    expect(empty({ run: null }, "proposal_writer")).toMatchObject({
      title: "Nothing is taken out of this tender yet.",
      button: null,
    });
    expect(empty({ run: null }, "proposal_writer").lead).toMatch(/A bid manager or an admin can/);
  });

  it.each(["failed", "cancelled"] as const)("with a run that %s as it read", (status) => {
    const words = empty({
      run: run({ status, step: "extracting_requirements" }),
      outcome: outcome(status),
    });
    expect(words).toMatchObject({
      title: "TenderOS did not get through the tender.",
      band: null,
      button: "Go to the bid",
    });
    expect(words.lead).toBe(
      status === "cancelled"
        ? "The last run was cancelled before the list was ready. The bid's page says why, and starts a new one."
        : "The last run stopped before the list was ready. The bid's page says why, and starts a new one.",
    );
  });
});

describe("after the review", () => {
  const FIRST = at("running_specialists");
  const after = (more: Case & { step?: RunStep } = {}) =>
    page({
      gates: [decidedReview()],
      ...more,
      more: { run: more.step ? at(more.step) : FIRST, ...more.more },
    });

  it("a first pass checks three things", () => {
    expect(after({ all: some(38) })).toMatchObject({
      title: "The requirements are confirmed.",
      band: null,
      lead: "TenderOS now checks compliance against all 38, proposes a team and checks your pricing, all at the same time. Home will say when the next one needs you.",
      button: "Back to Home",
      to: "/",
      primary: true,
    });
  });

  it("a redo from the sign-off does not check pricing again", () => {
    const signOff = signOffSentBack("x", { requested_at: "2026-12-20T01:00:00Z" });
    const again = decidedReview("approve", {
      ...SECOND,
      reopened_from_gate_id: signOff.gate_id,
    });
    const words = after({ all: some(38), gates: [decidedReview(), signOff, again] });
    expect(words.lead).toBe(
      "TenderOS now checks compliance against all 38 and proposes a team again. The pricing stands as it was approved. Home will say when the next one needs you.",
    );
    // Sent back here once more after that, it is a redo still.
    const own = decidedReview("request_changes", {
      gate_id: "g-2",
      reopened_from_gate_id: signOff.gate_id,
    });
    const third = decidedReview("approve", { gate_id: "g-3", reopened_from_gate_id: "g-2" });
    expect(isRedo(third, [signOff, own, third])).toBe(true);
    expect(isRedo(decidedReview(), [decidedReview()])).toBe(false);
  });

  it("two were taken as they stood", () => {
    const all = [...some(3), needing("EXP-001"), needing("EXP-002")];
    // The open row has the primary button then.
    expect(after({ all })).toMatchObject({
      title: "The requirements are confirmed.",
      band: null,
      primary: false,
    });
    expect(after({ all }).lead).toMatch(/ Two were taken as they stood, without a look\.$/);
    expect(after({ all: all.slice(0, 4) }).lead).toMatch(/ One was taken as it stood, without/);
    // What matters in it is bold, at every step.
    for (const step of [
      "running_specialists",
      "awaiting_cost_budget_review",
      "awaiting_compliance_review",
    ] as const) {
      expect(after({ all, step }).bold).toEqual(["Two were taken as they stood, without a look."]);
    }
    // One brought back since then was not among them.
    const back = needing("EXP-001", "not_checked", {
      last_review: {
        what: "brought_back",
        user_id: ASHA.id,
        display_name: ASHA.name,
        at: "2026-12-21T06:20:00Z",
      },
    });
    expect(after({ all: [...some(3), back] }).lead).not.toMatch(/without a look/);
  });

  it("the spend cap", () => {
    expect(after({ step: "awaiting_cost_budget_review" })).toMatchObject({
      lead: "This run has reached its spend cap, and somebody has to decide whether it goes on. The bid's page says who.",
      button: "Go to the bid",
    });
  });

  it("a later step says who confirmed them, and what a change does", () => {
    const later = (more: Case = {}) => after({ step: "awaiting_compliance_review", ...more });
    expect(later({ all: some(38) })).toMatchObject({
      lead: "You confirmed all 38 today. You can still change one. If you change what it says, its compliance answer is asked again, and only that one.",
      button: "Go to compliance",
      to: "/tenders/b1/compliance",
      primary: true,
      saysWho: true,
    });
    expect(later({ gates: [decidedReview("approve", { by: VIKRAM })], ...LOOKER }).lead).toBe(
      "Vikram Menon confirmed all three today.",
    );
    // One was set aside after the review: "all" is not what was confirmed.
    const moved = setAside("A-9", {
      last_review: {
        what: "set_aside",
        user_id: ASHA.id,
        display_name: ASHA.name,
        at: "2026-12-21T06:20:00Z",
      },
    });
    expect(later({ all: [...some(38), moved] }).lead).toMatch(/^You confirmed them today\./);
  });

  it("a review approved with nothing on its list never says 'all'", () => {
    for (const step of ["running_specialists", "awaiting_compliance_review"] as const) {
      const { lead } = after({ all: [], step });
      expect(lead).toMatch(/No requirement is left on the list/);
      expect(lead).not.toMatch(/\ball\b|zero/);
    }
  });

  it("a run that has ended since says so, and nothing that TenderOS does now", () => {
    const words = after({
      all: some(38),
      more: {
        run: run({ status: "failed", step: "running_specialists" }),
        outcome: outcome("failed"),
      },
    });
    expect(words).toMatchObject({
      title: "The requirements are confirmed.",
      lead: "You confirmed all 38 today. The run has ended since, and the bid's page says how.",
      button: "Go to the bid",
    });
  });

  it("the bid was stopped", () => {
    const stopped = (role?: string, all = some(3)) =>
      after({
        role,
        all,
        gates: [decidedReview("reject")],
        more: {
          run: run({ status: "cancelled", step: "awaiting_requirement_review" }),
          outcome: outcome("stopped"),
        },
      });
    expect(stopped()).toMatchObject({
      title: "This bid is stopped.",
      lead: "Everything TenderOS found is still here.",
      button: "Start again from the bid's page",
    });
    expect(stopped("solution_architect").button).toBeNull();
    expect(stopped(undefined, [...some(3), needing("A-1"), needing("A-2")]).lead).toBe(
      "Everything TenderOS found is still here. Two were left without a look.",
    );
  });

  it("the run ended before the review had opened, or while it was open", () => {
    const over = { run: run({ status: "failed", step: "awaiting_requirement_review" }) };
    expect(page({ gates: [], more: over })).toMatchObject({
      title: "The review did not open.",
      button: "Go to the bid",
    });
    expect(page({ more: over }).title).toBe("This review is closed.");
  });
});

describe("a file was replaced", () => {
  const LATER = { run: at("awaiting_compliance_review") };
  const gates = [decidedReview()];
  const docs = [newer("new", "id-annexure.pdf")];

  it("is the title, counting only those that came from it", () => {
    const all = [marked("A-1"), marked("A-2"), needing("A-3")];
    expect(page({ all, gates, docs, more: LATER })).toMatchObject({
      title: "Asha, two requirements need another look.",
      band: "two requirements need another look",
      lead: "Annexure_A_technical.pdf was replaced today, and these came from the old version. Go through them here. Until then they block the sign-off. One other was taken as it stood, without a look.",
    });
    expect(page({ all, gates, docs: null, more: LATER }).lead).toMatch(
      /^Annexure_A_technical\.pdf was replaced, and these/,
    );
    expect(page({ all, gates, more: LATER, ...LOOKER })).toMatchObject({
      title: "Two requirements need another look.",
      band: null,
    });
  });

  it("several files, or another reason", () => {
    const other = place({
      document_id: "id-b",
      document_filename: "Annexure_B.pdf",
      document_superseded: true,
    });
    expect(
      page({ all: [marked("A-1"), marked("A-2", { citations: [other] })], gates, more: LATER })
        .lead,
    ).toMatch(/^Two files were replaced, and these came from the old versions\./);
    expect(
      page({ all: [marked("A-1", { source_mark_reason: "text_gone" })], gates, more: LATER }).lead,
    ).toMatch(/^What it was read from has changed\. Look at it here\. Until then it blocks/);
  });

  it("after a run has ended it stands in the lead, with the way to a new one", () => {
    const all = [marked("A-1"), requirement("A-2")];
    const over = { run: run({ status: "failed", step: "drafting" }) };
    const words = page({ all, gates, docs, more: { ...over, outcome: outcome("failed") } });
    expect(words.title).toBe("The requirements are confirmed.");
    expect(words.button).toBe("Start a new run on the bid's page");
    expect(words.lead).toMatch(
      / One came from a file that was replaced, and blocks the sign-off until somebody has looked or a new run has read the new version\.$/,
    );
    expect(words.bold).toEqual(["One came from a file that was replaced"]);
    // Not before the new version can be read, and not for a role that cannot.
    const notRead = [newer("new", "id-annexure.pdf", { parse_status: "pending" })];
    expect(page({ all, gates, docs: notRead, more: over }).button).toBe("Go to the bid");
    expect(page({ all, gates, docs, more: over, role: "proposal_writer" }).button).toBe(
      "Go to the bid",
    );
  });
});

describe("a list that can only be read", () => {
  it("signed off: as they are now, with no word that anything blocks it", () => {
    const words = page({
      all: [marked("A-1"), ...some(37)],
      gates: [decidedReview()],
      more: { run: run({ status: "completed" }), outcome: outcome("signed_off") },
    });
    expect(words).toMatchObject({
      title: "This bid is signed off.",
      band: null,
      lead: "These are its 38 requirements as they are now. They cannot be changed after the sign-off.",
      button: null,
    });
  });

  it.each([
    ["submitted", "This bid was submitted."],
    ["won", "Your team won this bid."],
    ["lost", "This bid was lost."],
    ["withdrawn", "This bid was withdrawn."],
  ] as const)("%s", (status, title) => {
    // Closed wins over a run that is reading.
    expect(page({ more: { status, run: READS } })).toMatchObject({
      title,
      band: null,
      lead: "The bid is closed, so nothing here can be changed.",
      button: null,
    });
  });
});

describe("in every combination", () => {
  const RUNS: BidListItemResponse["run"][] = [
    null,
    ...(
      [
        null,
        "planning",
        "extracting_requirements",
        "awaiting_requirement_review",
        "running_specialists",
        "awaiting_cost_budget_review",
        "awaiting_compliance_review",
        "awaiting_final_approval",
      ] as (RunStep | null)[]
    ).flatMap((step) =>
      (["running", "waiting_for_human", "failed", "cancelled", "completed"] as const).map(
        (status) => run({ status, step }),
      ),
    ),
  ];
  const signOff = signOffSentBack();
  const REVIEWS: GateResponse[][] = [
    [],
    [openReview()],
    [openReview({ can_decide: false, deciders: [] })],
    [decidedReview()],
    [decidedReview("approve", { by: VIKRAM })],
    [decidedReview("reject")],
    [decidedReview("request_changes", { notes: "Look at page 40." })],
    [decidedReview(), signOff],
    [
      decidedReview(),
      signOff,
      openReview({ ...SECOND, reopened_from_gate_id: "g-final_readiness" }),
    ],
    [
      decidedReview(),
      signOff,
      decidedReview("approve", {
        ...SECOND,
        at: "2026-12-21T06:20:00Z",
        reopened_from_gate_id: "g-final_readiness",
      }),
    ],
    [decidedReview(), otherReview("compliance_review")],
  ];
  const optional = requirement("SUB-001", { mandatory: false });
  const LISTS: RequirementDetailResponse[][] = [
    [],
    some(1),
    [optional],
    [...some(2), optional],
    [...some(2), needing("EXP-001")],
    [...some(2), needing("EXP-001"), needing("EXP-002", "not_checked"), optional],
    [needing("EXP-001", "not_mandatory_on_page")],
    [looked("A-1"), needing("A-2")],
    [looked("A-1"), looked("A-2", "changed", VIKRAM), setAside("A-3")],
    [looked("A-1")],
    [marked("A-1"), requirement("A-2")],
    [marked("A-1"), marked("A-2"), needing("A-3", "did_not_match")],
    [setAside("A-1")],
    [setAside("A-1"), requirement("A-2")],
  ];
  const every: { name: string; facts: Case; words: ReturnType<typeof page> }[] = [];
  for (const status of ["created", "won"] as const)
    for (const theRun of RUNS)
      for (const [review, gates] of REVIEWS.entries())
        for (const [list, all] of LISTS.entries())
          for (const role of ["bid_manager", "proposal_writer", "talent_reviewer"]) {
            // No run has no reviews.
            if (theRun === null && gates.length > 0) continue;
            const facts: Case = { role, all, gates, more: { status, run: theRun } };
            every.push({
              name: `${status}, ${theRun?.status} at ${theRun?.step}, review ${review}, list ${list}, ${role}`,
              facts,
              words: page(facts),
            });
          }
  // The first case that breaks a rule, by its name.
  const broken = (rule: (one: (typeof every)[number]) => boolean) =>
    every
      .filter((one) => !rule(one))
      .map(({ name, words }) => `${name}: ${words.title} ${words.lead}`)[0];

  it("walks thousands of them", () => {
    expect(every.length).toBeGreaterThan(20_000);
  });

  it("the band is there only for somebody who may do it now, on what is theirs to do", () => {
    expect(
      broken(({ facts: { role, all, more }, words: { band } }) => {
        if (band === null) return true;
        const going = ["running", "waiting_for_human"].includes(more!.run?.status ?? "");
        const counts = countsOf(all!);
        const mayDo = role !== "talent_reviewer" && more!.status === "created" && going;
        return (
          mayDo &&
          /^(the review needs you|.* (need|needs) (a look|another look|your yes))$/.test(band) &&
          (!/look/.test(band) || counts.look > 0)
        );
      }),
    ).toBeUndefined();
  });

  it("requirements need a yes only while there is one nobody has looked at", () => {
    const nobody = ({ all }: Case) =>
      all!.some((one) => one.rejected_at === null && !one.human_reviewed);
    expect(
      broken(
        ({ facts, words: { title, lead } }) =>
          (!/requirements? (need|needs|is|are) (your yes|waiting for a yes)/.test(title) ||
            nobody(facts)) &&
          (!/Somebody has looked at/.test(lead) || !nobody(facts)),
      ),
    ).toBeUndefined();
    expect(every.some(({ words }) => words.band === "the review needs your yes")).toBe(true);
  });

  it("what TenderOS does now is said only of a run that is going", () => {
    expect(
      broken(
        ({ facts: { more }, words: { title, lead } }) =>
          more!.run?.status === "running" ||
          more!.run?.status === "waiting_for_human" ||
          !/TenderOS (now|is|carries)|Home will say/.test(`${title} ${lead}`),
      ),
    ).toBeUndefined();
  });

  it("'checked each' is said only of a list nobody has touched, with every check made", () => {
    expect(
      broken(
        ({ facts: { all }, words: { lead } }) =>
          !/checked (each|that one)/.test(lead) ||
          all!.every(
            (one) =>
              one.last_review == null &&
              one.rejected_at === null &&
              (!one.mandatory || one.verification_checked_at !== null),
          ),
      ),
    ).toBeUndefined();
  });

  it("pricing is never promised after the sign-off sent the bid back", () => {
    expect(
      broken(
        ({ facts: { gates }, words: { lead } }) =>
          !/checks your pricing/.test(lead) ||
          !gates!.some((one) => one.gate_type === "final_readiness"),
      ),
    ).toBeUndefined();
  });

  it("each is whole sentences, with no hole in it", () => {
    expect(
      broken(
        ({ words: { title, lead } }) =>
          /^[A-Z0-9].*\.$/.test(title) &&
          /^[A-Z0-9].*\.$/.test(lead) &&
          !/undefined|null|NaN|\bzero\b|\s[.,]|\.\.|\u2014|\bcurrently\b/.test(`${title} ${lead}`),
      ),
    ).toBeUndefined();
  });
});
