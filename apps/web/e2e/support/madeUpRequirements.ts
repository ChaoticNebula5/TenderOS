import type { Page, Route } from "@playwright/test";

import {
  ASHA,
  BID_ID,
  BID_PAGES,
  KAVYA,
  MEERA,
  personId,
  REQUIREMENTS,
  showBid,
  VIKRAM as MENON,
} from "./madeUpBid.js";
import type { MadeUpBidPage, MadeUpReview, Person, Seen } from "./madeUpBid.js";
import { istAt } from "./madeUpBids.js";
import { documentOf, idOf, on, THEIRS } from "./madeUpDocuments.js";
import type { MadeUpDocument } from "./madeUpDocuments.js";
import type { Role } from "./people.js";

// One bid's Requirements page, made up in this browser: the 38 requirements of
// the look with the words of their pages, what people have done to them, and
// what the api answers a change or a check. The bid itself, its run and its
// reviews are madeUpBid.ts's, so a state here is one of those bids with
// requirements of its own.
//
// Nothing here works out what a screen says. `looks` is the api's own answer
// (needs_look), and a state that wants a row to need a look says so.

export type MadeUpPlace = {
  // The name of the file: one of FILES.
  file: string;
  page?: number;
  sheet?: string;
  headings?: string[];
  text: string;
};

type Done = "confirmed" | "changed" | "joined" | "split" | "set_aside" | "brought_back";

export type MadeUpRequirement = {
  code: string;
  words: string;
  optional?: true;
  places: MadeUpPlace[];
  looks?:
    "not_on_page" | "not_mandatory_on_page" | "did_not_match" | "not_checked" | "source_changed";
  // Why it is "source_changed".
  marked?: "replaced" | "not_a_source" | "text_gone";
  // The model's own words about its last check.
  because?: string;
  // Who looked at it last, what they did, and when: [days ago, "HH:MM" IST].
  last?: [Done, Person, [number, string]];
  aside?: true;
  // Made by a split: nobody's name is on it, and nobody has to look at it.
  part?: true;
  // Compliance has not been checked for it, though it has for the others.
  unanswered?: true;
  // Rises with each change, as updated_at does.
  saves?: number;
};

type Check = "queued" | "running" | "failed";

export type RequirementsPage = {
  bid: MadeUpBidPage;
  all: MadeUpRequirement[];
  // Compliance has been checked on this bid.
  answered?: true;
  files?: MadeUpDocument[];
  // Checks that are going as the page opens, by the requirement's code.
  going?: Record<string, Check>;
  // They are of its compliance. Left out: of the requirement against its page.
  goingIsCompliance?: true;
};

// ---------------------------------------------------------------- the look's 38

const TENDER = "Tender_KMRC_ST_2026_14.pdf";
const ANNEXURE_A = "Annexure_A_technical.pdf";
const ANNEXURE_B = "Annexure_B_forms.docx";
const CORRIGENDUM = "Corrigendum_1.pdf";
const PRICES = "Price_schedule.xlsx";
const PAGES: Record<string, number> = { [TENDER]: 212, [ANNEXURE_A]: 58, [CORRIGENDUM]: 4 };

export const VIKRAM: Person = { ...MENON, role: "solution_architect" };

const ORIGINALS =
  "The Employer may ask for the originals of any document submitted. Conditional offers shall be summarily rejected.";
const DRAWINGS =
  "Drawings referred to in this clause are given in Volume III. Deviations, if any, shall be listed in the form at Annexure B.";

type Row = [code: string, words: string, file: string, page: number, optional?: "optional"];

const ROWS: Row[] = [
  ["COM-001", "Prices must be quoted in Indian Rupees with GST shown separately.", TENDER, 24],
  [
    "COM-002",
    "The bidder must hold the quoted prices for 180 days from the date of submission.",
    CORRIGENDUM,
    3,
  ],
  [
    "COM-003",
    "The bidder may propose payment milestones within the stages given.",
    ANNEXURE_A,
    44,
    "optional",
  ],
  ["COM-004", "A discount for payment within 15 days may be offered.", ANNEXURE_A, 45, "optional"],
  [
    "ELIG-001",
    "The bidder must be a company registered in India under the Companies Act.",
    TENDER,
    9,
  ],
  [
    "ELIG-002",
    "The bidder must have an average annual turnover of at least ₹48 crore over the last three financial years.",
    TENDER,
    11,
  ],
  [
    "ELIG-003",
    "The bidder must have a positive net worth in the last audited balance sheet.",
    TENDER,
    12,
  ],
  [
    "ELIG-004",
    "The bidder must not be debarred by any government body on the date of submission.",
    TENDER,
    13,
  ],
  [
    "ELIG-005",
    "The bidder must give bid security of ₹96 lakh as a bank guarantee valid for 225 days.",
    TENDER,
    14,
  ],
  [
    "EXP-001",
    "The bidder must have completed one signalling contract worth at least ₹32 crore.",
    TENDER,
    16,
  ],
  [
    "EXP-002",
    "The bidder must have completed at least two similar works in the last seven years.",
    TENDER,
    17,
  ],
  [
    "EXP-003",
    "At least 20 route km of the bidder's CBTC must have been in revenue service for two years.",
    ANNEXURE_A,
    4,
  ],
  [
    "EXP-004",
    "Experience of work on a metro in India is viewed favourably.",
    ANNEXURE_A,
    5,
    "optional",
  ],
  [
    "LEGAL-001",
    "Damages for delay are 0.5% of the contract price per week, up to 10%.",
    TENDER,
    128,
  ],
  ["LEGAL-002", "Disputes must be referred to arbitration seated at Bengaluru.", CORRIGENDUM, 4],
  [
    "LEGAL-003",
    "The contractor may take additional insurance at its own cost.",
    TENDER,
    140,
    "optional",
  ],
  [
    "SEC-001",
    "All access to the signalling network must be logged, and the logs kept for at least one year.",
    ANNEXURE_A,
    50,
  ],
  ["SEC-002", "Alignment with IEC 62443 is recommended.", ANNEXURE_A, 52, "optional"],
  [
    "STAFF-001",
    "The project manager must have at least 15 years in signalling and live at the site.",
    ANNEXURE_A,
    38,
  ],
  [
    "STAFF-002",
    "The safety manager must have taken a CBTC line through independent safety certification.",
    ANNEXURE_A,
    39,
  ],
  [
    "STAFF-003",
    "Site staff who speak the local language are preferred.",
    ANNEXURE_A,
    40,
    "optional",
  ],
  [
    "STAFF-004",
    "The contractor is encouraged to take on apprentices from the region.",
    ANNEXURE_A,
    41,
    "optional",
  ],
  [
    "SUB-001",
    "Every form in Annexure B must be signed and stamped by the authorised signatory.",
    ANNEXURE_B,
    0,
  ],
  ["SUB-002", "The bid must be submitted by 15 January 2027, 15:00.", CORRIGENDUM, 1],
  ["SUB-003", "One soft copy on a pen drive may be enclosed.", ANNEXURE_A, 55, "optional"],
  [
    "SUB-004",
    "Bidders are advised to visit the site before they submit.",
    ANNEXURE_A,
    56,
    "optional",
  ],
  [
    "TECH-001",
    "The system must support a headway of 90 seconds with four-car trains.",
    ANNEXURE_A,
    8,
  ],
  [
    "TECH-002",
    "The system must be available at least 99.98% of the time in each quarter.",
    ANNEXURE_A,
    9,
  ],
  [
    "TECH-003",
    "Interlocking and automatic train protection must be certified to SIL 4.",
    ANNEXURE_A,
    12,
  ],
  [
    "TECH-004",
    "Train to ground communication must use a dedicated radio network with no single point of failure.",
    ANNEXURE_A,
    15,
  ],
  [
    "TECH-005",
    "Platform screen doors must operate within 0.5 seconds of the train doors.",
    CORRIGENDUM,
    2,
  ],
  [
    "TECH-006",
    "Each station must have at least eight hours of battery backup for the signalling equipment.",
    ANNEXURE_A,
    19,
  ],
  ["TECH-007", "The contractor must hold spares for five years from taking over.", ANNEXURE_A, 23],
  [
    "TECH-008",
    "A remote view of the control room displays is desirable.",
    ANNEXURE_A,
    26,
    "optional",
  ],
  [
    "TECH-009",
    "The bidder may offer driver advice that reduces traction energy.",
    ANNEXURE_A,
    27,
    "optional",
  ],
  ["TECH-010", "A test track may be made available on request.", ANNEXURE_A, 30, "optional"],
  ["TECH-011", "A training simulator may be quoted as an option.", ANNEXURE_A, 33, "optional"],
  ["TECH-012", "Reports must be in English and may also be in Hindi.", ANNEXURE_A, 34, "optional"],
];

// The pages the look draws, in its own words: the clause's heading and its text.
const CLAUSES: Record<string, { headings: string[]; text: string }> = {
  "ELIG-001": {
    headings: ["3.1 Eligible bidders"],
    text: `Bids from firms that do not meet this section shall not be opened further. The Bidder shall be a company registered in India under the Companies Act, 2013 or an earlier Act. A joint venture shall have no more than three members.\n\n${ORIGINALS}`,
  },
  "ELIG-002": {
    headings: ["3.4 Turnover"],
    text: `Bids from firms that do not meet this section shall not be opened further. The average annual turnover of the Bidder over the last three financial years shall be not less than ₹48 crore. Turnover shall be certified by a chartered accountant with a UDIN.\n\n${ORIGINALS}`,
  },
  "EXP-002": {
    headings: ["4.3 Number of works"],
    text: `The Bidder shall enclose completion certificates issued by the client for each work it relies on. The Bidder shall have completed at least two similar works during the last seven years ending 30 November 2026. Similar work means signalling and telecom on a metro or main line railway.\n\n${ORIGINALS}`,
  },
  "EXP-003": {
    headings: ["2.1 CBTC"],
    text: `Not less than 20 route km of CBTC supplied by the Bidder shall have been in revenue service for two years. Certificates from the operating railway shall be enclosed.\n\n${DRAWINGS}`,
  },
  "COM-002": {
    headings: ["Item 5"],
    text: "The price schedule shall be uploaded in the financial packet only. For clause 6.6, read: it is desirable that prices be held for 180 days from the date of submission. Clause 6.7 stands as issued.\n\nAll other terms and conditions remain unchanged.",
  },
  "STAFF-001": {
    headings: ["9.1 Project manager"],
    text: `The persons named in the bid shall be available for the work from the date of the letter of award. The project manager shall have not less than 15 years in signalling and shall be resident at site. Replacement requires the consent of the Engineer.\n\n${DRAWINGS}`,
  },
  "SUB-001": {
    headings: ["Form 2", "Declaration"],
    text: "Every form in this Annexure shall be signed and stamped by the authorised signatory of the Bidder. A form that is not signed is treated as not submitted.",
  },
};

const fromRow = ([code, words, file, page, optional]: Row): MadeUpRequirement => ({
  code,
  words,
  ...(optional ? { optional: true } : {}),
  places: [
    {
      file,
      ...(page === 0 ? {} : { page }),
      // Any other page: the requirement as a tender would say it.
      ...(CLAUSES[code] ?? {
        text: `${words.replace(" must ", " shall ")}\n\n${file === TENDER ? ORIGINALS : DRAWINGS}`,
      }),
    },
  ],
});
export const THE_38: MadeUpRequirement[] = ROWS.map(fromRow);

const PREFIX: Record<string, string> = {
  COM: "commercial",
  ELIG: "eligibility",
  EXP: "experience",
  LEGAL: "legal",
  SEC: "security",
  STAFF: "staffing",
  SUB: "submission",
  TECH: "technical",
};

// Those of `all` that are named, with these fields in place of their own.
export const having = (
  all: MadeUpRequirement[],
  changes: Record<string, Partial<MadeUpRequirement>>,
): MadeUpRequirement[] => all.map((one) => ({ ...one, ...changes[one.code] }));

const THREE_FOR_TWO: Partial<MadeUpRequirement> = {
  words: "The bidder must have completed at least three similar works in the last seven years.",
  looks: "not_on_page",
  because: "It asks for two similar works. TenderOS wrote three.",
};
const MAY_BE_OPTIONAL: Partial<MadeUpRequirement> = {
  looks: "not_mandatory_on_page",
  because: "It calls this desirable, and TenderOS took it as mandatory.",
};
const TWO_TO_LOOK_AT = having(THE_38, { "EXP-002": THREE_FOR_TWO, "COM-002": MAY_BE_OPTIONAL });
const confirmedBy = (who: Person, days: number, time: string): Partial<MadeUpRequirement> => ({
  last: ["confirmed", who, [days, time]],
});

// Annexure A has a new version, so the 23 that came from it need another look.
const NEW_ANNEXURE: MadeUpDocument = {
  name: "Annexure_A_technical_R1.pdf",
  kind: "annexure",
  pages: 58,
  by: "Rahul Sen",
  on: on(21, "16:05"),
  replaces: ANNEXURE_A,
};
const FILES = THEIRS;
const REPLACED_FILES = [...FILES, NEW_ANNEXURE];
const REPLACED = THE_38.map((one) =>
  one.places[0].file === ANNEXURE_A
    ? { ...one, looks: "source_changed" as const, marked: "replaced" as const }
    : one,
);

// ---------------------------------------------------------------- its bids

const YES: Partial<MadeUpReview> = { deciders: [ASHA, VIKRAM], since: [0, "10:12"] };
const reviewOpen = (over: Partial<MadeUpReview> = {}): MadeUpReview => ({
  type: "requirement_review",
  status: "pending",
  summary: REQUIREMENTS,
  ...YES,
  ...over,
});
export const reviewDecided = (over: Partial<MadeUpReview> = {}): MadeUpReview => ({
  type: "requirement_review",
  status: "approved",
  summary: REQUIREMENTS,
  by: ASHA,
  when: [0, "13:40"],
  ...over,
});

const KMRC = BID_PAGES.requirementsYours;
const bidAt = (
  status: string,
  step: string | null,
  reviews: MadeUpReview[],
  more: { extraction?: { done: number; total: number }; outcome?: { kind: string } } = {},
): MadeUpBidPage => ({
  bid: {
    ...KMRC.bid,
    phase: 1,
    run: { status, step, extraction: more.extraction },
    ...(more.outcome ? { outcome: more.outcome } : {}),
  },
  number: KMRC.number,
  files: KMRC.files,
  reviews,
});

const OPEN = bidAt("waiting_for_human", "awaiting_requirement_review", [reviewOpen()]);
const READING = { extraction: { done: 12, total: 30 } };

const SIGN_OFF_NOTE =
  "Clause 4.2 of the corrigendum changes how the works are counted. Look at the experience again before I sign.";
// Everything up to a sign-off that sent the bid back here on 22 Dec, 15:10.
const BACK_FROM_SIGN_OFF: MadeUpReview[] = [
  reviewDecided({ when: [9, "11:30"] }),
  {
    type: "compliance_review",
    status: "approved",
    summary: {},
    by: ASHA,
    when: [7, "11:30"],
  },
  {
    type: "final_readiness",
    status: "changes_requested",
    summary: { ready: true, blockers: [], counts: {} },
    by: MEERA,
    when: [1, "15:10"],
    notes: SIGN_OFF_NOTE,
    sendBackTo: "requirements",
  },
];
const AFTER_SIGN_OFF = { from: 2, number: 1 };

const OWN_NOTE =
  "The general conditions, p. 25 to 127, have rules on subcontracting and labour welfare. None of them are here.";

// The review was decided on 19 Dec, and compliance is being reviewed now.
const LATER = BID_PAGES.yours;

const OPENED: RequirementsPage = { bid: OPEN, all: TWO_TO_LOOK_AT };

// 300 of them, one with 900 characters and one in Hindi.
const LONG_WORDS =
  "The contractor must keep at the site, from the date of the letter of award until the end of the defects liability period, a complete and current set of the approved drawings, the interface control documents, the hazard log, the software release notes, the test records of every subsystem and the calibration certificates of every instrument used in them, must give the Engineer and the independent safety assessor access to all of them at any hour on 24 hours of notice, must hand over a copy in an open format on a medium of the Engineer's choice within 14 days of each revision, must record who made each revision, when and for what reason, and must hold the superseded copies for ten years after taking over, so that any change to the interlocking, to the automatic train protection or to the radio network can be traced from the requirement it came from to the test that proved it and to the person who accepted it.";
const HINDI: MadeUpRequirement = {
  code: "SUB-005",
  words: "निविदाकर्ता को बोली के साथ पिछले तीन वर्षों का लेखापरीक्षित तुलन पत्र जमा करना होगा।",
  places: [
    {
      file: TENDER,
      page: 31,
      text: "बोली दो लिफाफों में जमा की जाएगी। निविदाकर्ता बोली के साथ पिछले तीन वर्षों का लेखापरीक्षित तुलन पत्र जमा करेगा। अपूर्ण बोली पर विचार नहीं किया जाएगा।",
    },
  ],
  looks: "not_checked",
};
// A Word file has no page to name, so the way to the words is said whole.
const LONG_WAY = [
  "Part C: Obligations of the Contractor during the Defects Liability Period",
  "Records to be kept at the site",
];
// As many as a list needs to be long, one to a page of Annexure A.
const cableRoutes = (count: number, firstCode: number): MadeUpRequirement[] =>
  Array.from({ length: count }, (_, n): MadeUpRequirement => {
    const words = `Cable route ${n + 1} must be shown on a drawing with its length and its cable types.`;
    return {
      code: `TECH-${String(n + firstCode).padStart(3, "0")}`,
      words,
      ...(n % 3 === 0 ? { optional: true } : {}),
      places: [
        {
          file: ANNEXURE_A,
          page: 1 + (n % 58),
          text: `${words.replace(" must ", " shall ")}\n\n${DRAWINGS}`,
        },
      ],
    };
  });
const MANY: MadeUpRequirement[] = [
  ...THE_38,
  {
    code: "TECH-013",
    words: LONG_WORDS,
    looks: "not_checked",
    places: [
      { file: ANNEXURE_A, page: 35, text: LONG_WORDS.slice(0, 450) },
      { file: ANNEXURE_B, headings: LONG_WAY, text: DRAWINGS },
    ],
  },
  HINDI,
  {
    code: "SUB-006",
    words: "The register of records must be handed over with the final invoice.",
    places: [{ file: ANNEXURE_B, headings: LONG_WAY, text: DRAWINGS }],
  },
  ...cableRoutes(259, 14),
];

// 70, so that the list has a search. Six of them say "turnover": one of the
// look's, and these, one of which is optional.
const TURNOVER_ROWS: Row[] = [
  [
    "COM-005",
    "An invoice over a tenth of the yearly turnover must be shown first.",
    ANNEXURE_A,
    46,
  ],
  ["ELIG-006", "The turnover must be certified by a chartered accountant with a UDIN.", TENDER, 18],
  [
    "ELIG-007",
    "The lead member of a joint venture must have at least half of the turnover asked for.",
    TENDER,
    18,
  ],
  ["ELIG-008", "Turnover from trading must not be counted.", TENDER, 19],
  [
    "ELIG-009",
    "The turnover of a parent company may be counted, with its guarantee.",
    TENDER,
    20,
    "optional",
  ],
];
const SEVENTY: MadeUpRequirement[] = [
  ...TWO_TO_LOOK_AT,
  ...TURNOVER_ROWS.map(fromRow),
  ...cableRoutes(27, 13),
];

// A file in each state it can be in while the review waits.
const QUANTITIES = "Quantities.xlsx";
const NEW_CORRIGENDUM = "Corrigendum_1_R1.pdf";
const EVERY_KIND_OF_FILE: MadeUpDocument[] = [
  ...FILES.map((file) => (file.name === ANNEXURE_A ? { ...file, taken: "part" as const } : file)),
  {
    name: NEW_CORRIGENDUM,
    kind: "amendment",
    pages: 4,
    by: "Rahul Sen",
    on: on(23, "09:10"),
    taken: "nothing yet",
    replaces: CORRIGENDUM,
  },
  { name: "Corrigendum_2.pdf", kind: "amendment", pages: 3, by: "Rahul Sen", on: on(20, "10:00") },
  {
    name: "Corrigendum_3_scanned.pdf",
    kind: "amendment",
    pages: 2,
    by: "Rahul Sen",
    on: on(20, "10:05"),
    taken: "no text in it",
  },
  {
    name: "Drawings_volume_3.pdf",
    kind: "annexure",
    by: "Asha Rao",
    on: on(20, "11:00"),
    failure: "FILE_PROTECTED",
  },
  {
    name: "Reply_to_queries.pdf",
    kind: "clarification",
    by: "Asha Rao",
    on: on(23, "13:58"),
    parsing: true,
  },
  { name: QUANTITIES, kind: "annexure", sheets: 2, by: "Asha Rao", on: on(20, "11:10") },
];

const oneOf = (all: MadeUpRequirement[], code: string) => all.find((one) => one.code === code)!;

// One bid for each state of the page that screens.ts checks.
export const REQUIREMENTS_PAGES = {
  // 01, 02, 03, 05 and 07 in the look are this bid.
  needsALook: OPENED,
  // 04.
  nothingLeft: { bid: OPEN, all: THE_38 },
  allLookedAt: {
    bid: OPEN,
    all: having(
      THE_38.map((one, at) => ({
        ...one,
        ...confirmedBy(at % 3 === 2 ? VIKRAM : ASHA, 0, "11:20"),
      })),
      { "EXP-002": { last: ["changed", ASHA, [0, "11:05"]] } },
    ),
  },
  // 06.
  finished: {
    bid: bidAt("running", "running_specialists", [reviewDecided()]),
    all: THE_38,
  },
  finishedWithTwoLeft: {
    bid: bidAt("running", "running_specialists", [reviewDecided()]),
    all: TWO_TO_LOOK_AT,
  },
  // 08.
  sentBack: {
    bid: {
      ...bidAt(
        "running",
        "extracting_requirements",
        [reviewDecided({ status: "changes_requested", notes: OWN_NOTE })],
        { extraction: { done: 0, total: 30 } },
      ),
      sendBacks: 1,
    },
    all: having(THE_38, { "EXP-002": { last: ["changed", ASHA, [0, "13:20"]] } }),
  },
  // Opened again after that, with what the person had changed still there.
  openedAgain: {
    bid: {
      ...bidAt("waiting_for_human", "awaiting_requirement_review", [
        reviewDecided({ status: "changes_requested", notes: OWN_NOTE, when: [0, "11:40"] }),
        reviewOpen({ since: [0, "13:10"], reopens: { from: 0, number: 1 } }),
      ]),
      sendBacks: 1,
    },
    all: having(THE_38, {
      "COM-002": MAY_BE_OPTIONAL,
      "EXP-002": { last: ["changed", ASHA, [0, "11:20"]] },
    }),
  },
  // 09, while the run waits at the compliance review.
  fileReplaced: { bid: LATER, all: REPLACED, answered: true, files: REPLACED_FILES },
  // The same after the run has ended, so that a new one can start.
  fileReplacedRunOver: {
    bid: { ...BID_PAGES.cancelled },
    all: REPLACED,
    answered: true,
    files: REPLACED_FILES,
  },
  notASource: {
    bid: LATER,
    answered: true,
    all: having(THE_38, { "STAFF-001": { looks: "source_changed", marked: "not_a_source" } }),
  },
  textGone: {
    bid: LATER,
    answered: true,
    all: having(THE_38, { "STAFF-001": { looks: "source_changed", marked: "text_gone" } }),
  },
  // 12.
  oneSetAside: {
    bid: OPEN,
    all: having(TWO_TO_LOOK_AT, {
      "SUB-003": { aside: true, last: ["set_aside", ASHA, [0, "13:05"]] },
    }),
  },
  allSetAside: {
    bid: OPEN,
    all: THE_38.slice(4, 7).map((one) => ({
      ...one,
      aside: true,
      last: ["set_aside", ASHA, [0, "13:05"]],
    })),
  },
  // 13, and the same check while it goes.
  notChecked: { bid: OPEN, all: having(THE_38, { "STAFF-001": { looks: "not_checked" } }) },
  checking: {
    bid: OPEN,
    all: having(THE_38, { "STAFF-001": { looks: "not_checked" } }),
    going: { "STAFF-001": "running" },
  },
  checkWaiting: {
    bid: OPEN,
    all: having(THE_38, { "STAFF-001": { looks: "not_checked" } }),
    going: { "STAFF-001": "queued" },
  },
  // 14, and a requirement brought back since.
  laterStep: { bid: LATER, all: THE_38, answered: true },
  noAnswer: {
    bid: LATER,
    answered: true,
    all: having(THE_38, {
      "SUB-002": { unanswered: true, last: ["brought_back", VIKRAM, [0, "11:20"]] },
    }),
  },
  // 15.
  reading: { bid: { ...BID_PAGES.working }, all: [] },
  readingOverAnOlderList: {
    bid: bidAt("running", "extracting_requirements", [], READING),
    all: having(THE_38, { "STAFF-001": { looks: "not_checked" } }),
  },
  // 16.
  beforeRun: { bid: BID_PAGES.ready, all: [] },
  runFailed: { bid: BID_PAGES.failed, all: [] },
  runFailedOverAnOlderList: { bid: BID_PAGES.failed, all: TWO_TO_LOOK_AT },
  // 17. A colleague of theirs is who may finish it.
  limited: {
    bid: {
      ...OPEN,
      reviews: [reviewOpen({ deciders: [KAVYA, VIKRAM] })],
    },
    all: TWO_TO_LOOK_AT,
  },
  twoPlaces: {
    bid: OPEN,
    all: having(THE_38, {
      "ELIG-001": {
        looks: "did_not_match",
        places: [
          ...oneOf(THE_38, "ELIG-001").places,
          {
            file: TENDER,
            page: 41,
            text: "The Bidder shall enclose its certificate of incorporation as a company registered in India under the Companies Act.",
          },
          {
            file: CORRIGENDUM,
            page: 2,
            text: "A company registered in India under the Companies Act may also bid through a branch.",
          },
        ],
      },
    }),
  },
  // Read out of the price schedule, which a role without pricing cannot read.
  withheld: {
    bid: { ...OPEN, reviews: [reviewOpen({ deciders: [KAVYA, VIKRAM] })] },
    all: having(THE_38, {
      "COM-001": {
        looks: "did_not_match",
        places: [{ file: PRICES, sheet: "Summary", text: "All prices are in Indian Rupees." }],
      },
    }),
  },
  // The page is about something else, so no line is marked.
  noLine: {
    bid: OPEN,
    all: having(THE_38, {
      "TECH-002": {
        looks: "not_on_page",
        because: "The page is about the display panels and gives no availability.",
        places: [
          {
            file: ANNEXURE_A,
            page: 9,
            text: `Display panels shall be readable from ten metres in daylight. Their brightness shall adjust by itself.\n\n${DRAWINGS}`,
          },
        ],
      },
    }),
  },
  wordFile: { bid: OPEN, all: having(THE_38, { "SUB-001": { looks: "not_checked" } }) },
  nothingFound: { bid: OPEN, all: [] },
  noSendBacksLeft: { bid: { ...OPEN, sendBacks: 3 }, all: TWO_TO_LOOK_AT },
  backFromSignOff: {
    bid: {
      ...bidAt("waiting_for_human", "awaiting_requirement_review", [
        ...BACK_FROM_SIGN_OFF,
        reviewOpen({ reopens: AFTER_SIGN_OFF }),
      ]),
      sendBacks: 1,
    },
    all: having(THE_38, { "EXP-002": THREE_FOR_TWO }),
    answered: true,
  },
  // Confirmed once more after that: pricing is not checked again.
  redo: {
    bid: {
      ...bidAt("running", "running_specialists", [
        ...BACK_FROM_SIGN_OFF,
        reviewDecided({ since: [0, "10:12"], reopens: AFTER_SIGN_OFF }),
      ]),
      sendBacks: 1,
    },
    all: having(THE_38, { "EXP-002": confirmedBy(ASHA, 0, "13:30") }),
    answered: true,
  },
  stoppedWithTwoLeft: {
    bid: bidAt("failed", "awaiting_requirement_review", [reviewDecided({ status: "rejected" })], {
      outcome: { kind: "stopped" },
    }),
    all: TWO_TO_LOOK_AT,
  },
  // Approved, and its run was cancelled at the next step.
  runEndedAfterwards: { bid: BID_PAGES.cancelled, all: THE_38, answered: true },
  signedOff: { bid: BID_PAGES.signedOff, all: THE_38, answered: true },
  closed: { bid: BID_PAGES.closed, all: THE_38, answered: true },
  many: { bid: OPEN, all: MANY },
  long: { bid: OPEN, all: SEVENTY },
  everyKindOfFile: {
    bid: OPEN,
    files: EVERY_KIND_OF_FILE,
    all: having(
      THE_38.map((one) =>
        one.places[0].file === CORRIGENDUM
          ? { ...one, looks: "source_changed", marked: "replaced" }
          : one,
      ),
      {
        "SUB-003": {
          places: [{ file: QUANTITIES, sheet: "Summary", text: "Give one soft copy if you can." }],
        },
      },
    ),
  },
} satisfies Record<string, RequirementsPage>;

// ---------------------------------------------------------------- the api's answers

export const requirementId = (code: string) => `${BID_ID}-${code}`;

const RESTRICTED = "pricing";

function placeOf(
  place: MadeUpPlace,
  n: number,
  one: MadeUpRequirement,
  files: readonly MadeUpDocument[],
  seen: Seen,
) {
  const withheld = place.file === PRICES && !seen.readsPrices;
  return {
    chunk_id: `${requirementId(one.code)}-chunk-${n}`,
    document_id: idOf(place.file),
    document_filename: place.file,
    document_kind:
      files.find((file) => file.name === place.file)?.kind ??
      (place.file === PRICES ? "pricing_workbook" : "rfp"),
    page_num: place.page ?? null,
    page_count: place.page === undefined ? null : (PAGES[place.file] ?? null),
    sheet_name: place.sheet ?? null,
    heading_path: place.headings ?? [],
    text_withheld: withheld,
    text_restricted_to: withheld ? RESTRICTED : null,
    no_longer_in_file: one.marked === "text_gone",
    document_superseded: files.some((file) => file.replaces === place.file),
    contact_details_masked: false,
    text: withheld ? null : place.text,
  };
}

function requirementOf(one: MadeUpRequirement, made: RequirementsPage, seen: Seen) {
  const mandatory = !one.optional;
  const { looks } = one;
  const checked = mandatory && looks !== "not_checked";
  const found =
    checked && (looks === undefined || looks === "source_changed" || one.last !== undefined);
  // 09:00 four days ago, and a minute later for each change since.
  const at = (minute: number) =>
    istAt(seen.today, -4, `09:${String(Math.min(minute, 59)).padStart(2, "0")}`);
  const last = one.last && {
    what: one.last[0],
    user_id: personId(one.last[1], seen),
    display_name: one.last[1].name,
    at: istAt(seen.today, -one.last[2][0], one.last[2][1]),
  };
  return {
    id: requirementId(one.code),
    tender_id: BID_ID,
    display_code: one.code,
    requirement_text: one.words,
    category: PREFIX[one.code.split("-")[0]],
    mandatory,
    source_chunk_id: `${requirementId(one.code)}-chunk-0`,
    citations: one.places.map((place, n) => placeOf(place, n, one, made.files ?? FILES, seen)),
    confidence: 0.9,
    verified: found,
    verification_checked_at: checked ? at(0) : null,
    supported_by_source: checked ? looks !== "not_on_page" : null,
    mandatory_language_supported: checked ? looks !== "not_mandatory_on_page" : null,
    needs_look: one.aside ? null : (looks ?? null),
    last_review: last ?? null,
    human_reviewed: last !== undefined || one.part === true,
    rejected_at: one.aside ? (last?.at ?? at(0)) : null,
    compliance_checked: made.answered === true && one.unanswered !== true,
    source_marked_at: one.marked ? on(21, "16:05") : null,
    source_mark_reason: one.marked ?? null,
    check_reasoning: one.because ?? null,
    created_at: at(0),
    updated_at: at(one.saves ?? 0),
  };
}

// The list has neither the words of the places nor the model's: undefined is
// left out of what is sent.
function rowOf(one: MadeUpRequirement, made: RequirementsPage, seen: Seen) {
  const row = requirementOf(one, made, seen);
  return {
    ...row,
    check_reasoning: undefined,
    citations: row.citations.map((place) => ({ ...place, text: undefined })),
  };
}

function operationOf(code: string, status: Check, kind: string, seen: Seen) {
  const at = istAt(seen.today, 0, "13:58");
  const failed = status === "failed";
  return {
    operation_id: `${requirementId(code)}-check`,
    tender_id: BID_ID,
    kind,
    target_id: requirementId(code),
    status,
    error_code: failed ? "TIMED_OUT" : null,
    error_message: failed ? "The check took too long, so it was stopped. Try again." : null,
    created_at: at,
    started_at: status === "queued" ? null : at,
    finished_at: failed ? at : null,
  };
}

type Patch = {
  action?: "confirm" | "reject" | "restore";
  requirement_text?: string;
  mandatory?: boolean;
};

// One requirement after a PATCH by this person.
function patched(one: MadeUpRequirement, { action, ...fields }: Patch): MadeUpRequirement {
  const did: Done =
    action === "reject"
      ? "set_aside"
      : action === "restore"
        ? "brought_back"
        : action === "confirm"
          ? "confirmed"
          : "changed";
  const next: MadeUpRequirement = {
    ...one,
    last: [did, ASHA, [0, "14:00"]],
    saves: (one.saves ?? 0) + 1,
  };
  if (fields.requirement_text !== undefined) next.words = fields.requirement_text;
  if (fields.mandatory !== undefined) next.optional = fields.mandatory ? undefined : true;
  if (action === "reject") next.aside = true;
  else if (action === "restore") next.aside = undefined;
  else {
    next.looks = undefined;
    next.marked = undefined;
  }
  return next;
}

const answer = (code: string, details: Record<string, string> = {}) => ({
  error: { code, message: "", details },
});

type Split = { expected_text: string; new_items: { requirement_text: string }[] };
type Join = { requirement_ids: string[]; merged_text: string; mandatory: boolean };

const JUST_NOW: [number, string] = [0, "14:00"];
const once = (one: MadeUpRequirement) => ({ saves: (one.saves ?? 0) + 1 });

// The first part is the old requirement with new words. Each of the others has
// the next code of its kind, the same places, and no compliance answer. It needs
// a look when their file was replaced, though the first was confirmed since.
function splitUp(
  all: MadeUpRequirement[],
  one: MadeUpRequirement,
  { new_items }: Split,
  files: readonly MadeUpDocument[],
) {
  const isReplaced = one.places.some((place) => files.some((file) => file.replaces === place.file));
  const prefix = one.code.split("-")[0];
  const taken = all
    .map((each) => each.code.split("-"))
    .filter(([its]) => its === prefix)
    .map(([, number]) => Number(number));
  const next = Math.max(...taken) + 1;
  return new_items.map(({ requirement_text: words }, n): MadeUpRequirement => {
    if (n === 0) return { ...one, ...once(one), words, last: ["split", ASHA, JUST_NOW] };
    const code = `${prefix}-${String(next + n - 1).padStart(3, "0")}`;
    const { optional, places } = one;
    return {
      code,
      words,
      optional,
      places,
      part: true,
      unanswered: true,
      ...(isReplaced && { marked: "replaced", looks: "source_changed" }),
    };
  });
}

// The first with the words of both, and the places of both.
const joinedUp = (
  [first, ...others]: MadeUpRequirement[],
  { merged_text: words, mandatory }: Join,
): MadeUpRequirement => ({
  ...first,
  ...once(first),
  words,
  optional: mandatory ? undefined : true,
  places: [first, ...others].flatMap((one) => one.places),
  last: ["joined", ASHA, JUST_NOW],
});

// Opens the page again on this bid's requirements, and gives back the bid as
// the api now has it: a test that changes it is a colleague at work.
//
// `role` and `decide`: as in showBid.
// `saves`: whether a change is saved, or answers a 500 and does nothing.
// `checks`: what the api answers a press on "Check it again".
// `paper`: whether one requirement can be read, with the words of its page.
// `differing`: the 409 of every join, with each code's compliance answer.
// `first`: somebody else decides the review before this person's press: the
// bid after it. The press is refused, as the api refuses it.
// `decides`: the bid after this person's own decision, which is taken.
// `also`: what else the api answers of them (madeUpCompliance.ts).
export async function showRequirements(
  page: Page,
  given: RequirementsPage,
  {
    role,
    saves = "works",
    checks = "queued",
    paper = () => "works",
    differing,
    first,
    decides,
    also: more,
  }: {
    role?: Role;
    saves?: "works" | "fails";
    checks?: Check;
    paper?: (code: string) => "works" | "fails";
    differing?: Record<string, string>;
    first?: (made: RequirementsPage) => void;
    decides?: (made: RequirementsPage) => void;
    also?: (seen: Seen) => Promise<void>;
  } = {},
): Promise<RequirementsPage> {
  const made = structuredClone(given);
  const decided = first ?? decides;
  const decide = decided && (() => decided(made));
  const goingKind = made.goingIsCompliance ? "compliance_check" : "requirement_check";
  const also = async (seen: Seen) => {
    const files = () => made.files ?? FILES;
    await page.route(
      (url) => url.pathname === `/api/tenders/${BID_ID}/requirements`,
      (route) => {
        const aside = new URL(route.request().url()).searchParams.get("include_set_aside");
        const all = made.all
          .filter((one) => aside === "true" || !one.aside)
          .sort((a, b) => (a.code < b.code ? -1 : 1));
        return route.fulfill({ json: all.map((one) => rowOf(one, made, seen)) });
      },
    );
    await page.route(
      (url) => url.pathname === `/api/tenders/${BID_ID}/documents`,
      (route) => route.fulfill({ json: files().map((file) => documentOf(file, files(), seen)) }),
    );
    await page.route(
      (url) => url.pathname.startsWith(`/api/requirements/${BID_ID}-`),
      (route) => oneRequirement(route, seen),
    );
    await page.route(
      (url) => url.pathname === "/api/requirements/merge",
      (route) => join(route, seen),
    );
    await page.route(
      (url) => url.pathname === `/api/tenders/${BID_ID}/operations`,
      (route) => {
        const kind = new URL(route.request().url()).searchParams.get("kind")!;
        const going = kind === goingKind ? Object.entries(made.going ?? {}) : [];
        return route.fulfill({
          json: going.map(([code, status]) => operationOf(code, status, kind, seen)),
        });
      },
    );
    await page.route(
      (url) => /^\/api\/operations\/.+-check(\/|$)/.test(url.pathname),
      (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname.endsWith("/events/ticket")) {
          return route.fulfill({ json: { ticket: "made-up", expires_in_seconds: 60 } });
        }
        // As the run's own (madeUpBid.ts): the stream stays connecting.
        if (pathname.endsWith("/events/stream")) return;
        const code = pathname.split(`${BID_ID}-`)[1].replace(/-check$/, "");
        const status = made.going?.[code] ?? "queued";
        return route.fulfill({ json: operationOf(code, status, goingKind, seen) });
      },
    );
    await more?.(seen);
    if (decide === undefined || first === undefined) return;
    await page.route(
      (url) => /^\/api\/gates\/[^/]+\/decision$/.test(url.pathname),
      (route) => {
        decide();
        return route.fulfill({ status: 409, json: answer("GATE_ALREADY_DECIDED") });
      },
    );
  };

  function oneRequirement(route: Route, seen: Seen) {
    const [code, asked] = new URL(route.request().url()).pathname.split(`${BID_ID}-`)[1].split("/");
    const at = made.all.findIndex((one) => one.code === code);
    if (at < 0) return route.fulfill({ status: 404, json: answer("NOT_FOUND") });
    if (asked === "split") {
      const body = route.request().postDataJSON() as Split;
      if (saves === "fails") return route.fulfill({ status: 500, json: {} });
      if (made.all[at].aside) {
        return route.fulfill({ status: 409, json: answer("REQUIREMENT_REJECTED") });
      }
      if (body.expected_text !== made.all[at].words) {
        return route.fulfill({ status: 409, json: answer("REQUIREMENT_TEXT_CHANGED") });
      }
      const parts = splitUp(made.all, made.all[at], body, made.files ?? FILES);
      made.all.splice(at, 1, ...parts);
      return route.fulfill({ json: parts.map((part) => requirementOf(part, made, seen)) });
    }
    if (asked !== undefined) {
      const kind = asked === "verify" ? "requirement_check" : "compliance_check";
      return route.fulfill({ status: 202, json: operationOf(code, checks, kind, seen) });
    }
    if (route.request().method() === "PATCH") {
      if (saves === "fails") return route.fulfill({ status: 500, json: {} });
      made.all[at] = patched(made.all[at], route.request().postDataJSON() as Patch);
    } else if (paper(code) === "fails") return route.fulfill({ status: 500, json: {} });
    return route.fulfill({ json: requirementOf(made.all[at], made, seen) });
  }

  // The first stays, and the others are deleted.
  function join(route: Route, seen: Seen) {
    const body = route.request().postDataJSON() as Join;
    const both = body.requirement_ids.map((id) =>
      made.all.find((one) => requirementId(one.code) === id),
    );
    if (saves === "fails") return route.fulfill({ status: 500, json: {} });
    if (both.some((one) => one === undefined)) {
      return route.fulfill({ status: 404, json: answer("NOT_FOUND") });
    }
    const [first, ...others] = both as MadeUpRequirement[];
    if (both.some((one) => one!.aside)) {
      return route.fulfill({ status: 409, json: answer("REQUIREMENT_REJECTED") });
    }
    if (differing !== undefined) {
      const conflict = answer("MERGE_COMPLIANCE_CONFLICT", differing);
      return route.fulfill({ status: 409, json: conflict });
    }
    const one = joinedUp([first, ...others], body);
    made.all = made.all
      .filter((each) => !others.includes(each))
      .map((each) => (each === first ? one : each));
    return route.fulfill({ json: requirementOf(one, made, seen) });
  }

  await showBid(page, made.bid, { role, decide, also });
  await page.locator(".reqs").waitFor();
  return made;
}

// What a colleague did to one of them while this person had the page open.
export function colleagueChanges(made: RequirementsPage, code: string, words: string): void {
  made.all = having(made.all, {
    [code]: { words, looks: undefined, last: ["changed", VIKRAM, [0, "14:00"]], saves: 1 },
  });
}

// Vikram Menon finished the review a minute ago.
export function colleagueFinishes(made: RequirementsPage): void {
  made.bid.reviews = [reviewDecided({ by: VIKRAM, when: [0, "13:59"] })];
  made.bid.bid = {
    ...made.bid.bid,
    run: { status: "running", step: "running_specialists" },
  };
}
