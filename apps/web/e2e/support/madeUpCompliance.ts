import type { Page, Route } from "@playwright/test";

import {
  ACCOUNTS,
  ASHA,
  BID_ID,
  BID_PAGES,
  KAVYA,
  MEERA,
  papersBehind,
  personId,
} from "./madeUpBid.js";
import type { MadeUpBidPage, MadeUpPaper, MadeUpReview, Person, Seen } from "./madeUpBid.js";
import { istAt } from "./madeUpBids.js";
import { idOf } from "./madeUpDocuments.js";
import {
  having,
  requirementId,
  REQUIREMENTS_PAGES,
  reviewDecided,
  showRequirements,
  THE_38,
  VIKRAM,
} from "./madeUpRequirements.js";
import type { MadeUpRequirement, RequirementsPage } from "./madeUpRequirements.js";
import type { Role } from "./people.js";

// One bid's Compliance page, made up in this browser: what TenderOS answers each
// of the look's 38 requirements, what a person said to it, and the proof behind
// it. The requirements are madeUpRequirements.ts's and the bid madeUpBid.ts's.
//
// What an answer needs and blocks is worked out here once, as the api does it
// (domain/compliance_look.py), so that no state shows an answer that cannot be.
// The proofs are of the kinds the library can hold today: a capability
// statement, a person, a person's certificate and a past project. The one more is a
// money paper of the company's own, which no route puts there yet.

type Status =
  | "fully_compliant"
  | "partially_compliant"
  | "non_compliant"
  | "evidence_unavailable"
  | "clarification_required";

export type MadeUpProof = {
  // Left out: a part of the capability statement.
  kind?: "employee" | "certification" | "past_project" | "company_document";
  title: string;
  file: string;
  // A file with no page to name has its headings.
  at: { page: number; of: number } | { headings: string[] };
  text: string;
  // The last day of a certificate.
  until?: string;
  // Left out: it is valid.
  state?: "expired" | "invalid" | "unknown";
  unverified?: true;
  // Who can read its text, for a role that cannot.
  onlyFor?: "pricing" | "personal_details" | "money_papers";
  changed?: "replaced" | "text gone";
  project?: { client: string; from: string; to: string | null };
};

type Did = "confirmed" | "confirmed_with_others" | "changed" | "took_tenderos_answer";
type When = [daysAgo: number, time: string];

export type MadeUpAnswer = {
  // TenderOS's latest, with its reason and what it cites.
  status: Status;
  why: string;
  proofs: MadeUpProof[];
  lowered?: "none_cited" | "expired" | "unverified" | "withdrawn" | "none_valid";
  question?: string;
  // The money papers TenderOS was given for it, cited or not. Left out: none.
  read?: MadeUpPaper[];
  // A person's own answer, in its place, and what that rests on. The papers are those
  // of both answers, as they were then: whoever wrote it could read them.
  theirs?: { status: Status; why: string; proofs: MadeUpProof[]; read?: MadeUpPaper[] };
  // The last thing a person did to it.
  by?: [Did, Person, When];
  // Their yes does not stand any more. Left out: nobody has to look again.
  again?: "opened_again" | "wording_changed";
  // When the words changed, and whether TenderOS has answered the new ones.
  reworded?: { when: When; answered: boolean };
  // Rises with each change, as updated_at does.
  saves?: number;
};

export type CompliancePage = {
  bid: MadeUpBidPage;
  all: MadeUpRequirement[];
  // By the requirement's code. One that is not here was not checked.
  answers: Record<string, MadeUpAnswer>;
  // Checks that are going as the page opens, by the requirement's code.
  going?: RequirementsPage["going"];
};

// ---------------------------------------------------------------- the proofs

const STATEMENT = "Capability_statement_2026.pdf";
const inStatement = (
  title: string,
  page: number,
  text: string,
  more: Partial<MadeUpProof> = {},
): MadeUpProof => ({ title, file: STATEMENT, at: { page, of: 48 }, text, ...more });

// A second statement, about metros only.
const METRO_STATEMENT = "Capability_metro_2025.pdf";
const NAGPUR: MadeUpProof = {
  kind: "past_project",
  title: "Nagpur Metro, Reach 2",
  file: STATEMENT,
  at: { page: 37, of: 48 },
  text: "13.5 route km of CBTC entered revenue service on 14 June 2023. The contract was completed for ₹41.2 crore.",
  project: { client: "Nagpur Metro Rail", from: "2021-02-01", to: "2023-06-14" },
};
const PUNE: MadeUpProof = {
  kind: "past_project",
  title: "Pune Metro, Line 1",
  file: METRO_STATEMENT,
  at: { page: 4, of: 12 },
  text: "11.2 route km of CBTC entered revenue service on 3 August 2025.",
  project: { client: "Pune Metro Rail", from: "2023-05-02", to: null },
};
const KOCHI: MadeUpProof = {
  kind: "past_project",
  title: "Kochi Metro, Phase 1A",
  file: METRO_STATEMENT,
  at: { page: 7, of: 12 },
  text: "Signalling and telecommunication for 5.6 route km were taken over by the client on 19 March 2021.",
  project: { client: "Kochi Metro Rail", from: "2019-01-10", to: "2021-03-19" },
};
const person = (name: string, text: string): MadeUpProof => ({
  kind: "employee",
  title: name,
  file: `CV_${name.replace(" ", "_")}.pdf`,
  at: { page: 2, of: 3 },
  text,
});

// The company's own money papers. ACCOUNTS is the one that is also a proof.
const TURNOVER: MadeUpPaper = {
  name: "Turnover certificate 2025-26",
  kind: "turnover_certificate",
};
const inAccounts = (page: number, text: string): MadeUpProof => ({
  kind: "company_document",
  title: ACCOUNTS.name,
  file: "Audited_accounts_2025_26.pdf",
  at: { page, of: 64 },
  text,
  onlyFor: "money_papers",
});

// ---------------------------------------------------------------- the look's 38

const YES = "fully_compliant";
const met = (why: string, ...proofs: MadeUpProof[]): MadeUpAnswer => ({ status: YES, why, proofs });
// "Your radio network has two of everything" is in the company's own words
// there: "Our radio network has two of everything".
const ours = (why: string) =>
  why
    .replace(/^You carry/, "We carry")
    .replace(/^You /, "We ")
    .replace(/\byour\b/g, "our")
    .replace(/^Your /, "Our ");

const FROM_STATEMENT: Record<string, [why: string, title: string, page: number]> = {
  "COM-001": [
    "Your price sheet is in rupees, with GST in a column of its own.",
    "How we quote prices",
    40,
  ],
  "COM-002": ["Your offer letter holds the prices for 180 days.", "How we quote prices", 40],
  "COM-003": ["Your method statement proposes six milestones.", "Method statement", 31],
  "COM-004": ["Your offer letter gives 1% for payment within 15 days.", "How we quote prices", 41],
  "ELIG-001": ["Konark Infra Systems was incorporated in 2009.", "The company", 2],
  "ELIG-003": ["Your net worth was ₹37.1 crore on 31 March 2026.", "Financial strength", 9],
  "ELIG-004": [
    "Your declaration says no government body has debarred you.",
    "Declarations we make",
    44,
  ],
  "LEGAL-001": ["Your board accepts damages of up to 10%.", "Declarations we make", 45],
  "LEGAL-002": ["Your board accepts arbitration in Bengaluru.", "Declarations we make", 45],
  "LEGAL-003": ["You carry extra cover of ₹10 crore.", "Insurance", 43],
  "SEC-002": ["You reached level 2 of IEC 62443 in May.", "Security of our systems", 15],
  "STAFF-004": ["You took on 14 apprentices in Nagpur.", "Our people", 35],
  "SUB-001": ["Asha Rao may sign for the company.", "Who signs for us", 46],
  "SUB-002": ["Your plan has the bid ready on 13 January.", "How we prepare a bid", 47],
  "SUB-003": ["A pen drive is on your list of what to send.", "How we prepare a bid", 47],
  "SUB-004": ["Your team visited the site on 8 December.", "How we prepare a bid", 48],
  "TECH-001": [
    "Your system runs four-car trains 90 seconds apart.",
    "Communication based train control",
    18,
  ],
  "TECH-002": [
    "Nagpur ran at 99.99% in each of its last four quarters.",
    "Communication based train control",
    19,
  ],
  "TECH-003": [
    "Your interlocking and train protection hold a SIL 4 certificate.",
    "Interlocking",
    20,
  ],
  "TECH-004": [
    "Your radio network has two of everything, on its own frequency.",
    "Train to ground radio",
    22,
  ],
  "TECH-006": ["Your station design has ten hours of battery.", "Power supply at stations", 24],
  "TECH-007": ["You hold spares for seven years.", "Spares and support", 26],
  "TECH-008": ["Your control room software has a read-only remote view.", "The control room", 27],
  "TECH-009": [
    "Your train software already gives drivers coasting advice.",
    "Communication based train control",
    20,
  ],
  "TECH-010": ["Your test plan has a slot for the client's track.", "How we test", 29],
  "TECH-011": ["You supplied a simulator in Kochi.", "Training", 33],
  "TECH-012": ["Your monthly reports come in English and Hindi.", "How we report", 34],
};

const ACCESS_LOGS = inStatement(
  "Security of our systems",
  14,
  "Access to operational networks is logged. Access logs are kept for 180 days and then deleted. The policy is reviewed every January.",
);
const DOORS = inStatement(
  "Platform screen doors",
  25,
  "Timing. The doors start to open within 0.4 seconds of the command. Closing takes 0.6 seconds.",
);

const ALL_ANSWERS: Record<string, MadeUpAnswer> = {
  ...Object.fromEntries(
    Object.entries(FROM_STATEMENT).map(([code, [why, title, page]]) => [
      code,
      met(why, inStatement(title, page, ours(why))),
    ]),
  ),
  "ELIG-002": met(
    "Your turnover averaged ₹61 crore over the last three years.",
    inStatement(
      "Financial strength",
      8,
      "Note 21. Revenue from operations was ₹58.2 crore, ₹60.4 crore and ₹64.4 crore in the three years ending 31 March 2026. The auditor's certificate carries a UDIN.",
    ),
  ),
  "EXP-001": met("Nagpur Metro, Reach 2 was a signalling contract of ₹41.2 crore.", NAGPUR),
  "EXP-002": met("You finished two: Nagpur in June 2023 and Kochi in March 2021.", NAGPUR, KOCHI),
  "EXP-004": met("You have worked on the Nagpur, Kochi and Pune metros.", NAGPUR, KOCHI, PUNE),
  "STAFF-001": met(
    "Rohan Kulkarni has 18 years in signalling and will live at the site.",
    person(
      "Rohan Kulkarni",
      "Eighteen years in railway signalling, the last six as project manager. Willing to live at the site of the work.",
    ),
  ),
  "STAFF-002": met(
    "Leena Thomas took the Kochi line through certification.",
    person(
      "Leena Thomas",
      "Safety manager, Kochi Metro, Phase 1A. Took the line through independent safety certification in 2021.",
    ),
  ),
  "STAFF-003": met(
    "Eleven of your site staff speak Kannada.",
    inStatement("Our people", 34, "Eleven of our site staff speak Kannada, and four speak Tulu."),
  ),
  "ELIG-005": {
    status: "evidence_unavailable",
    why: "Nothing in your library shows a bank guarantee for ₹96 lakh.",
    proofs: [],
  },
  "SEC-001": {
    status: "non_compliant",
    why: "Your security policy keeps access logs for 180 days. They ask for a year.",
    proofs: [ACCESS_LOGS],
  },
  "TECH-005": {
    status: "clarification_required",
    why: "Your doors start to open 0.4 seconds after the command. The tender does not say what its 0.5 seconds is counted from.",
    question:
      "Is the 0.5 seconds in clause 5.7 counted from the moment the command is sent, or from the moment the train doors start to move?",
    proofs: [DOORS],
  },
  "EXP-003": {
    status: "partially_compliant",
    why: "13.5 km in Nagpur has run for over two years. The 11.2 km in Pune only opened in August 2025.",
    proofs: [NAGPUR, PUNE],
  },
};

// As the look has them: the prices may be held for longer, and need not be.
const REQUIREMENTS_38 = having(THE_38, { "COM-002": { optional: true } });

// Those named, with these fields in place of their own. Undefined: not checked.
type Changes = Record<string, Partial<MadeUpAnswer> | undefined>;
const answering = (changes: Changes, all = ALL_ANSWERS): Record<string, MadeUpAnswer> =>
  Object.fromEntries(
    Object.entries(all)
      .filter(([code]) => !(code in changes) || changes[code] !== undefined)
      .map(([code, one]) => [code, { ...one, ...changes[code] }]),
  );

// TenderOS's answer on the turnover, out of the accounts.
export const TURNOVER_TOO_LOW: MadeUpAnswer = {
  status: "non_compliant",
  why: "Your turnover averaged ₹31 crore over the last three years. They ask for ₹48 crore.",
  proofs: [
    inAccounts(
      14,
      "Note 21. Revenue from operations was ₹28.4 crore, ₹30.9 crore and ₹33.7 crore in the three years ending 31 March 2026.",
    ),
  ],
  read: [ACCOUNTS],
};
// It read money papers for four of the 38: two cite the accounts, and for the other
// two it only read them. Two of the four need a person.
const AFTER_ACCOUNTS = answering({
  "ELIG-002": TURNOVER_TOO_LOW,
  "ELIG-003": {
    proofs: [inAccounts(9, "Net worth on 31 March 2026 was ₹37.1 crore.")],
    read: [ACCOUNTS],
  },
  "ELIG-005": { read: [ACCOUNTS, TURNOVER] },
  "COM-004": { read: [ACCOUNTS] },
});

// Asha said yes to these on 19 Dec.
const ON_19_DEC: When = [4, "16:10"];
const confirmed = (which: (code: string) => boolean, all = ALL_ANSWERS) =>
  Object.fromEntries(
    Object.entries(all).map(([code, one]): [string, MadeUpAnswer] => [
      code,
      which(code) ? { ...one, by: ["confirmed", ASHA, ON_19_DEC] } : one,
    ]),
  );
const isNotMet = (code: string) => ALL_ANSWERS[code].status !== YES;
const ALL_CONFIRMED = confirmed(() => true);

// ---------------------------------------------------------------- its bids

// The counts from when it opened. The page counts the answers it reads.
const OPENED_WITH = { compliance_entry_count: 38, pending_count: 4, high_risk_count: 2 };
const BEFORE_IT = reviewDecided({ when: [5, "11:20"] });
export const complianceOpen = (over: Partial<MadeUpReview> = {}): MadeUpReview => ({
  type: "compliance_review",
  status: "pending",
  summary: OPENED_WITH,
  deciders: [ASHA, VIKRAM, MEERA],
  since: [4, "10:12"],
  ...over,
});
export const complianceDecided = (over: Partial<MadeUpReview> = {}): MadeUpReview => ({
  type: "compliance_review",
  status: "approved",
  summary: OPENED_WITH,
  by: ASHA,
  when: [4, "17:30"],
  ...over,
});

const KMRC = BID_PAGES.requirementsYours;
export const complianceBid = (
  status: string,
  step: string | null,
  reviews: MadeUpReview[],
  more: Partial<MadeUpBidPage> = {},
): MadeUpBidPage => ({
  bid: { ...KMRC.bid, phase: 2, run: { status, step } },
  number: KMRC.number,
  files: KMRC.files,
  reviews,
  ...more,
});
const OPEN = complianceBid("waiting_for_human", "awaiting_compliance_review", [
  BEFORE_IT,
  complianceOpen(),
]);

const NOTE =
  "The new statement on access logs is in the library now, and so are the Pune certificates. Check against those.";

const pageOf = (bid: MadeUpBidPage, answers: Record<string, MadeUpAnswer>): CompliancePage => ({
  bid,
  all: REQUIREMENTS_38,
  answers,
});

// One bid for each state of the page that screens.ts checks.
export const COMPLIANCE_PAGES = {
  // 01 to 04 and 07 in the look are this bid.
  needsYou: pageOf(OPEN, ALL_ANSWERS),
  // 05, with the one thing in the library that can run out.
  expired: pageOf(
    OPEN,
    answering({
      "STAFF-002": {
        status: "evidence_unavailable",
        lowered: "expired",
        why: "Leena Thomas holds a certificate as an independent safety assessor.",
        proofs: [
          {
            kind: "certification",
            title: "Independent safety assessor, Leena Thomas",
            file: "Certificates_2026.xlsx",
            at: { headings: [] },
            text: "Leena Thomas, independent safety assessor for signalling systems, CBTC included.",
            until: "2026-09-30",
            state: "expired",
          },
        ],
      },
    }),
  ),
  // The employee list is for those who see personal details, an approver not.
  withheld: pageOf(
    OPEN,
    answering({
      "STAFF-003": {
        proofs: [
          {
            kind: "employee",
            title: "Site staff",
            file: "Employee_master.xlsx",
            at: { headings: [] },
            text: "",
            onlyFor: "personal_details",
          },
        ],
      },
    }),
  ),
  severalProofs: pageOf(
    OPEN,
    answering({
      "EXP-002": {
        proofs: [
          {
            ...person(
              "Meenal Joshi",
              "Test engineer for the signalling of Nagpur Metro and of Kochi Metro.",
            ),
            file: "CV_Meenal_Joshi.docx",
            at: { headings: ["Work so far", "2019 to 2023"] },
            unverified: true,
          },
          NAGPUR,
          { ...KOCHI, changed: "replaced" },
        ],
      },
    }),
  ),
  // A person said met while there was no proof. It is there now, and TenderOS
  // says met too, so only its own answer clears the block.
  bothSets: pageOf(
    OPEN,
    answering(
      {
        "ELIG-005": {
          status: YES,
          why: "Your bank has given a guarantee of ₹96 lakh for 225 days.",
          proofs: [
            inStatement(
              "Financial strength",
              10,
              "State Bank has given a guarantee of ₹96 lakh for this tender. It is valid for 225 days from 15 January 2027.",
            ),
          ],
          theirs: { status: YES, why: "The bank sends the guarantee on Monday.", proofs: [] },
          by: ["changed", ASHA, ON_19_DEC],
          again: "opened_again",
        },
      },
      ALL_CONFIRMED,
    ),
  ),
  // 09.
  settled: pageOf(OPEN, confirmed(isNotMet)),
  // 12: TenderOS checked it again since, and says something else.
  moved: pageOf(
    OPEN,
    answering(
      {
        "TECH-006": {
          status: "partially_compliant",
          why: "Two of the stations have six hours of battery.",
          proofs: [
            inStatement(
              "Power supply at stations",
              23,
              "Batteries last ten hours at eight stations, and six hours at the two underground ones.",
            ),
          ],
          theirs: {
            status: YES,
            why: "The station design has ten hours of battery.",
            proofs: ALL_ANSWERS["TECH-006"].proofs,
          },
          by: ["changed", ASHA, ON_19_DEC],
          again: "opened_again",
        },
      },
      ALL_CONFIRMED,
    ),
  ),
  // 13: another turnover, in the corrigendum.
  words: {
    bid: OPEN,
    all: having(REQUIREMENTS_38, {
      "ELIG-002": {
        words:
          "The bidder must have an average annual turnover of at least ₹60 crore over the last three financial years.",
        places: [
          {
            file: "Corrigendum_1.pdf",
            page: 2,
            headings: ["Item 2"],
            text: "For clause 3.4, read: The average annual turnover of the Bidder over the last three financial years shall be not less than ₹60 crore. Turnover shall be certified by a chartered accountant with a UDIN.",
          },
        ],
        last: ["changed", VIKRAM, [2, "11:05"]],
      },
    }),
    answers: answering(
      {
        "ELIG-002": { again: "wording_changed", reworded: { when: [2, "11:05"], answered: false } },
      },
      ALL_CONFIRMED,
    ),
  },
  // 14.
  unchecked: pageOf(OPEN, answering({ "STAFF-001": undefined }, ALL_CONFIRMED)),
  // 19: three others can decide it.
  limited: pageOf(
    {
      ...OPEN,
      reviews: [BEFORE_IT, complianceOpen({ deciders: [KAVYA, VIKRAM, MEERA] })],
    },
    ALL_ANSWERS,
  ),
  // 11, with the team's review open.
  finished: pageOf(
    complianceBid("waiting_for_human", "awaiting_resource_selection", [
      BEFORE_IT,
      complianceDecided(),
      {
        type: "resource_selection",
        status: "pending",
        summary: { role_count: 9, candidate_count: 21, unselected_count: 9 },
        deciders: [ASHA],
        since: [0, "10:12"],
      },
    ]),
    ALL_CONFIRMED,
  ),
  // 18: sent back with a note, and TenderOS checks all of them.
  checkingAgain: pageOf(
    complianceBid(
      "running",
      "running_specialists",
      [
        BEFORE_IT,
        complianceDecided({ status: "changes_requested", notes: NOTE, when: [0, "13:40"] }),
      ],
      { sendBacks: 1 },
    ),
    confirmed(isNotMet),
  ),
  // For an architect, who may not open money papers: three need them, and two wait
  // for somebody else. Then with their own three answered.
  closed: pageOf(OPEN, AFTER_ACCOUNTS),
  closedLeft: pageOf(
    OPEN,
    confirmed((code) => ["EXP-003", "SEC-001", "TECH-005"].includes(code), AFTER_ACCOUNTS),
  ),
  // They had said partly met, and TenderOS has read the accounts since.
  closedNewer: pageOf(
    OPEN,
    answering(
      {
        "ELIG-002": {
          ...TURNOVER_TOO_LOW,
          theirs: {
            status: "partially_compliant",
            why: "The year that ends in March brings it over ₹48 crore.",
            proofs: ALL_ANSWERS["ELIG-002"].proofs,
          },
          by: ["changed", ASHA, ON_19_DEC],
          again: "opened_again",
        },
      },
      ALL_CONFIRMED,
    ),
  ),
  // A list that has a search.
  seventy: {
    bid: OPEN,
    all: [...REQUIREMENTS_38, ...REQUIREMENTS_PAGES.long.all.slice(REQUIREMENTS_38.length)],
    answers: {
      ...ALL_ANSWERS,
      ...Object.fromEntries(
        REQUIREMENTS_PAGES.long.all
          .slice(REQUIREMENTS_38.length)
          .map(({ code }) => [
            code,
            met(
              "Your drawings and your accounts show this.",
              inStatement("How we document a line", 30, "Every route has a drawing of its own."),
            ),
          ]),
      ),
    },
  },
} satisfies Record<string, CompliancePage>;

// ---------------------------------------------------------------- the api's answers

const answerId = (code: string) => `${requirementId(code)}-answer`;
const isCompliant = (status: Status) =>
  status === "fully_compliant" || status === "partially_compliant";
const counts = (proof: MadeUpProof) => proof.state === undefined && proof.unverified !== true;
const isYes = ({ by, again }: MadeUpAnswer) => by !== undefined && again === undefined;
const at = ([days, time]: When, seen: Seen) => istAt(seen.today, -days, time);
// A second later with each change, so that each is another answer.
const savedAt = ({ by, saves = 0 }: MadeUpAnswer, seen: Seen) =>
  at(by?.[2] ?? [4, "10:00"], seen).replace(":00+", `:${String(saves).padStart(2, "0")}+`);

function blocksOf(one: MadeUpAnswer, mandatory: boolean): string[] {
  const { status, proofs } = one.theirs ?? one;
  const blocks: string[] = [];
  if (mandatory && !isCompliant(status)) {
    blocks.push(
      status === "non_compliant"
        ? "mandatory_requirement_not_met"
        : "unresolved_mandatory_requirement",
    );
  }
  if (one.again === "wording_changed") blocks.push("compliance_decision_predates_edit");
  if (one.again === "opened_again") blocks.push("reopened_compliance_decision");
  if (isCompliant(status) && !proofs.some(counts)) {
    blocks.push("compliant_decision_without_valid_evidence");
  }
  return blocks;
}

const papersOf = (one: MadeUpAnswer, seen: Seen) => {
  const readFor = ({ read = [], proofs }: Pick<MadeUpAnswer, "read" | "proofs">) =>
    read.map((paper) => ({ ...paper, cited: proofs.some(({ title }) => title === paper.name) }));
  return papersBehind(readFor(one.theirs ?? one), readFor(one), seen);
};

function entryOf(code: string, one: MadeUpAnswer, mandatory: boolean, seen: Seen) {
  const { status, why } = one.theirs ?? one;
  const isLeft = one.theirs === undefined && !isYes(one) && status !== YES;
  const papers = papersOf(one, seen);
  const question = one.question ?? null;
  return {
    id: answerId(code),
    requirement_id: requirementId(code),
    status,
    reasoning_summary: papers.answer_closed ? null : why,
    automated_status: one.status,
    automated_reasoning_summary: papers.latest_closed ? null : one.why,
    automated_lowered_because: one.lowered ?? null,
    question: papers.latest_closed ? null : question,
    ...papers,
    question_closed: papers.latest_closed && question !== null,
    decided_by: one.theirs === undefined ? "analysis" : "reviewer",
    confidence: 0.9,
    human_approved: isYes(one),
    needs_look: one.again ?? (isLeft ? "not_met" : null),
    blocks: blocksOf(one, mandatory),
    last_decision:
      one.by === undefined
        ? null
        : {
            what: one.by[0],
            user_id: personId(one.by[1], seen),
            display_name: one.by[1].name,
            at: at(one.by[2], seen),
          },
    requirement_changed_at: one.again === "wording_changed" ? at(one.reworded!.when, seen) : null,
    analysis_for_current_wording: one.reworded?.answered ?? true,
    last_evaluated_at: at([4, "10:00"], seen),
    updated_at: savedAt(one, seen),
  };
}

// What a person did to one answer, as compliance_service.py leaves it. A yes keeps
// the proof the answer has. TenderOS's own is taken with what it cites now. Another
// status, or any change of one that was opened again, rests on TenderOS's latest
// proof when there is any, and every change on the papers of both answers.
type Change = { status?: Status; why?: string };
type Act = "approve" | "take-tenderos-answer" | Change;
const JUST_NOW: When = [0, "14:00"];

function after(one: MadeUpAnswer, act: Act, by: Person): MadeUpAnswer {
  const saves = (one.saves ?? 0) + 1;
  const next = { ...one, again: undefined, saves };
  if (act === "approve") return { ...next, by: ["confirmed", by, JUST_NOW] };
  if (act === "take-tenderos-answer") {
    return { ...next, theirs: undefined, by: ["took_tenderos_answer", by, JUST_NOW] };
  }
  const now = one.theirs ?? one;
  const { status = now.status, why = now.why } = act;
  const isOnLatest = status !== now.status || one.again === "opened_again";
  const proofs = isOnLatest && one.proofs.length > 0 ? one.proofs : now.proofs;
  const read = [...new Set([...(now.read ?? []), ...(one.read ?? [])])];
  return { ...next, theirs: { status, why, proofs, read }, by: ["changed", by, JUST_NOW] };
}

// The papers that close what this person asks for, as the api refuses it: a yes is
// about the answer in effect, taking TenderOS's about its latest, a change about both.
function closingPapers(one: MadeUpAnswer, act: Act, seen: Seen): string[] {
  if (seen.opensMoneyPapers) return [];
  return papersOf(one, seen)
    .money_papers.filter(
      (paper) =>
        (act !== "take-tenderos-answer" && paper.in_effect) ||
        (act !== "approve" && paper.read_for_latest),
    )
    .map(({ name }) => name);
}

// Somebody corrects the kind of a paper that TenderOS read for this answer, while this
// person has the page open: it was put in as a policy, and it is the accounts. The
// answer itself has not changed, so its time stays.
export function closesNow(made: CompliancePage, code: string): void {
  made.answers[code] = { ...made.answers[code], read: [ACCOUNTS] };
}

// Vikram Menon did this to one of them while this person had the page open.
export function colleagueAnswers(made: CompliancePage, code: string, act: Act): void {
  made.answers[code] = after(made.answers[code], act, VIKRAM);
}

// Why confirming many leaves this one out, in the api's order. Null: it does not.
function leftOut(one: MadeUpAnswer | undefined, isShown: boolean, seen: Seen): string | null {
  if (one === undefined) return "gone";
  const { status, proofs } = one.theirs ?? one;
  if (status === YES && isYes(one)) return "already_confirmed";
  if (!isShown) return "changed";
  if (closingPapers(one, "approve", seen).length > 0) return "proof_is_closed";
  if (one.again !== undefined) return one.again;
  if (status !== YES) return "not_met";
  return proofs.some(counts) ? null : "proof_does_not_count";
}

// The bid after this person's own decision on the review.
const decidedAs =
  (review: Partial<MadeUpReview>, run: MadeUpBidPage["bid"]["run"]) =>
  ({ bid }: RequirementsPage): void => {
    bid.reviews = [BEFORE_IT, complianceDecided({ when: [0, "14:00"], ...review })];
    bid.bid = { ...bid.bid, run };
  };
const STEP = "running_specialists";
export const DECIDED = {
  finished: decidedAs({}, { status: "running", step: STEP }),
  sentBack: decidedAs(
    { status: "changes_requested", notes: NOTE },
    { status: "running", step: STEP },
  ),
  stopped: (made: RequirementsPage): void => {
    const run = { status: "failed", step: "awaiting_compliance_review" };
    decidedAs({ status: "rejected" }, run)(made);
    made.bid.bid = { ...made.bid.bid, outcome: { kind: "stopped" } };
  },
};

// The file each kind of proof is read from.
const KINDS = {
  capability: "capability_statement",
  past_project: "capability_statement",
  employee: "resume",
  certification: "certification_documents",
  company_document: ACCOUNTS.kind,
};

function proofOf(proof: MadeUpProof, code: string, seen: Seen, readsPeople: boolean) {
  const { at: place, project, onlyFor } = proof;
  const isWithheld =
    (onlyFor === "pricing" && !seen.readsPrices) ||
    (onlyFor === "money_papers" && !seen.opensMoneyPapers) ||
    (onlyFor === "personal_details" && !readsPeople);
  return {
    // The same proof has the same id in both of the answer's sets.
    evidence_link_id: `${answerId(code)}-${proof.title}-${"page" in place ? place.page : 0}`,
    source_kind: proof.kind ?? "capability",
    excerpt: isWithheld ? null : proof.text,
    verified: proof.unverified !== true,
    validity_status: proof.state ?? "valid",
    knowledge_item_id: `${BID_ID}-item-${proof.title}`,
    knowledge_item_title: proof.title,
    document_id: idOf(proof.file),
    document_filename: proof.file,
    document_kind: KINDS[proof.kind ?? "capability"],
    page_num: "page" in place ? place.page : null,
    page_count: "page" in place ? place.of : null,
    sheet_name: null,
    heading_path: "page" in place ? [] : place.headings,
    valid_until: proof.until ?? null,
    past_project:
      project === undefined
        ? null
        : { client_name: project.client, start_date: project.from, end_date: project.to },
    text_withheld: isWithheld,
    text_restricted_to: isWithheld ? onlyFor : null,
    contact_details_masked: false,
    no_longer_in_file: proof.changed === "text gone",
    document_superseded: proof.changed === "replaced",
  };
}

const SEES_PEOPLE: readonly Role[] = [
  "bid_manager",
  "solution_architect",
  "talent_reviewer",
  "admin",
];

// Opens the page again on this bid's answers, and gives them back as the api now
// has them: colleagueAnswers changes one behind the page.
//
// `role`: as in showBid.
// `proof`: "never": it is still being read. "fails": it answers a 500.
// `saves`: whether an act is saved, or answers a 500 and does nothing.
// `paper`, `first`, `decides`: as in showRequirements.
export async function showCompliance(
  page: Page,
  given: CompliancePage,
  {
    role,
    proof = "works",
    saves = "works",
    paper,
    first,
    decides,
  }: {
    role?: Role;
    proof?: "works" | "never" | "fails";
    saves?: "works" | "fails";
    paper?: (code: string) => "works" | "fails";
    first?: (made: RequirementsPage) => void;
    decides?: (made: RequirementsPage) => void;
  } = {},
): Promise<CompliancePage> {
  const made = structuredClone(given);
  const isMandatory = (code: string) => !made.all.find((one) => one.code === code)?.optional;
  const entry = (code: string, seen: Seen) =>
    entryOf(code, made.answers[code], isMandatory(code), seen);
  const codeOf = (id: string) => id.slice(BID_ID.length + 1).replace(/-answer$/, "");

  function act(route: Route, code: string, asked: string | undefined, seen: Seen) {
    if (saves === "fails") return route.fulfill({ status: 500, json: {} });
    const body = route.request().postDataJSON() as Record<string, unknown>;
    if (body.updated_at !== savedAt(made.answers[code], seen)) {
      const error = { code: "COMPLIANCE_ENTRY_CHANGED", message: "", details: {} };
      return route.fulfill({ status: 409, json: { error } });
    }
    const did: Act =
      asked === undefined
        ? { status: body.status as Status | undefined, why: body.reasoning_summary as string }
        : (asked as "approve" | "take-tenderos-answer");
    const papers = closingPapers(made.answers[code], did, seen);
    if (papers.length > 0) {
      const details = { restricted_to: "money_papers", papers };
      const error = { code: "ANSWER_RESTRICTED", message: "", details };
      return route.fulfill({ status: 403, json: { error } });
    }
    made.answers[code] = after(made.answers[code], did, ASHA);
    return route.fulfill({ json: entry(code, seen) });
  }

  function confirmMany(route: Route, seen: Seen) {
    if (saves === "fails") return route.fulfill({ status: 500, json: {} });
    const { entries } = route.request().postDataJSON() as {
      entries: { id: string; updated_at: string }[];
    };
    const each = entries.map(({ id, updated_at }) => {
      const code = codeOf(id);
      const one: MadeUpAnswer | undefined = made.answers[code];
      const isShown = one !== undefined && savedAt(one, seen) === updated_at;
      return { id, code, reason: leftOut(one, isShown, seen) };
    });
    const yes = each.filter(({ reason }) => reason === null);
    for (const { code } of yes) {
      const now = after(made.answers[code], "approve", ASHA);
      made.answers[code] = { ...now, by: ["confirmed_with_others", ASHA, JUST_NOW] };
    }
    return route.fulfill({
      json: {
        confirmed: yes.map(({ code }) => entry(code, seen)),
        left_out: each.flatMap(({ id, reason }) => (reason === null ? [] : [{ id, reason }])),
      },
    });
  }

  await showRequirements(
    page,
    {
      bid: made.bid,
      all: made.all.map((one) => (one.code in made.answers ? one : { ...one, unanswered: true })),
      answered: true,
      going: made.going,
      goingIsCompliance: true,
    },
    {
      role,
      paper,
      first,
      decides,
      also: async (seen) => {
        await page.route(
          (url) => url.pathname === `/api/tenders/${BID_ID}/compliance`,
          (route) =>
            route.fulfill({ json: Object.keys(made.answers).map((code) => entry(code, seen)) }),
        );
        await page.route(
          (url) => url.pathname === `/api/tenders/${BID_ID}/compliance/confirm`,
          (route) => confirmMany(route, seen),
        );
        await page.route(
          (url) => url.pathname.startsWith(`/api/compliance/${BID_ID}-`),
          (route) => {
            const [id, asked] = new URL(route.request().url()).pathname.split("/").slice(3);
            const code = codeOf(id);
            if (!(code in made.answers)) return route.fulfill({ status: 404, json: {} });
            if (route.request().method() !== "GET") return act(route, code, asked, seen);
            if (asked !== "trace") return route.fulfill({ json: entry(code, seen) });
            if (proof === "never") return;
            if (proof === "fails") return route.fulfill({ status: 500, json: {} });
            const one = made.answers[code];
            const sees = SEES_PEOPLE.includes(role ?? "bid_manager");
            const set = (proofs: MadeUpProof[]) =>
              proofs.map((each) => proofOf(each, code, seen, sees));
            const { id: entryId, requirement_id, updated_at, ...its } = entry(code, seen);
            return route.fulfill({
              json: {
                requirement_id,
                requirement_text: made.all.find((each) => each.code === code)!.words,
                compliance_entry_id: entryId,
                status: its.status,
                reasoning_summary: its.reasoning_summary,
                human_approved: its.human_approved,
                evidence: set(one.theirs?.proofs ?? one.proofs),
                automated_status: its.automated_status,
                automated_reasoning_summary: its.automated_reasoning_summary,
                decided_by: its.decided_by,
                automated_evidence: set(one.proofs),
                money_papers: its.money_papers,
                answer_closed: its.answer_closed,
                latest_closed: its.latest_closed,
                updated_at,
              },
            });
          },
        );
      },
    },
  );
  return made;
}
