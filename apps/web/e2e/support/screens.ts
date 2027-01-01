import type { Locator, Page } from "@playwright/test";

import type { ScreenException } from "./findings.js";
import { BID_PAGES, BID_PATH, LOOK_DAY, showBid } from "./madeUpBid.js";
import type { MadeUpBidPage } from "./madeUpBid.js";
import {
  CANVAS_BIDS,
  CANVAS_DAY,
  CLOSED_BIDS,
  DEADLINE_BIDS,
  LONG_NAME_BIDS,
  showBids,
} from "./madeUpBids.js";
import type { MadeUpBid } from "./madeUpBids.js";
import {
  closesNow,
  colleagueAnswers,
  COMPLIANCE_PAGES,
  showCompliance,
  TURNOVER_TOO_LOW,
} from "./madeUpCompliance.js";
import type { CompliancePage } from "./madeUpCompliance.js";
import { DOCUMENTS_PAGES, isClients, showDocuments } from "./madeUpDocuments.js";
import type { DocumentsPage } from "./madeUpDocuments.js";
import { LONG_NAMES, showMembers, WITH_ANOTHER_ADMIN } from "./madeUpMembers.js";
import {
  colleagueChanges,
  colleagueFinishes,
  REQUIREMENTS_PAGES,
  showRequirements,
} from "./madeUpRequirements.js";
import type { RequirementsPage } from "./madeUpRequirements.js";
import {
  answerSends,
  chooseOnCard,
  dragFilesOver,
  slowUploads,
  smallPdf,
} from "./madeUpUploads.js";
import { registerPerson, signInAs } from "./people.js";
import type { Role, SignedInAs } from "./people.js";

// The screens under the harness: every rebuilt screen, with each state that
// looks or behaves differently. A PR that rebuilds a screen adds it here.
//
// A state is checked in one of two places, named by `checkedBy`:
// - "harness.spec.ts", when a few clicks reach it. harness.spec.ts opens the
//   screen, runs the state's reach() and checks it;
// - the screen's own spec, when reaching it takes a long path (a run through
//   its reviews). That spec calls checkState(page, trap, "<screen>",
//   "<state>") at the moment the path gets there. screens.test.ts fails if
//   the call is missing.

//
// The component gallery's pages (kit/) are at the end. They are checked as
// screens are, and are not part of the app.

export const HARNESS_SPEC = "harness.spec.ts";

// Where the specs find the gallery (support/kit.ts).
export const KIT_FOLDER = "/__kit__/";

export type ScreenState = {
  id: string;
  checkedBy: string;
  // From the screen as it opens to this state. Only for HARNESS_SPEC states.
  reach?: (page: Page) => Promise<void>;
  // For a state that closes when Tab leaves it, an open menu for one. The first
  // Tab walk ends it, so reach() is run again before the second.
  closesOnTab?: true;
  // Checked in the light theme only, at both widths, and why. For a state that is
  // about size and takes long; screens.test.ts holds the list of them.
  onlyLight?: string;
  // The selector of each part that lies over the page: an open panel, a finish
  // bar. Contrast is then also checked on the text under it, with it hidden.
  floating?: string[];
  // Every Tab stop after the skip link, in reading order: role, name and
  // state as Playwright's aria snapshot writes them. This list is what says
  // the order is right, so read it against the screen in review.
  stops: string[];
  // The same on the phone's width, where a part stands somewhere else there.
  // Left out: the order is the same.
  phoneStops?: string[];
};

export type Screen = {
  id: string;
  name: string;
  path: string;
  // The heading that shows the screen has loaded.
  heading: string;
  // The skip link's text, or null for a screen that has none.
  skipLink: string | null;
  // Who harness.spec.ts signs in first: a new person in this many
  // organisations, all of them empty. Left out: no one.
  signedInAs?: SignedInAs;
  // For a gallery page that shows something busy, which never finishes: do not
  // wait for it to.
  staysBusy?: true;
  states: ScreenState[];
  exceptions: ScreenException[];
};

const SKIP_LINK = "Skip to content";
// The header's Tab stops, up to the account button.
const HEADER = ['link "TenderOS"', 'link "Home"', 'link "Bids"', 'link "Talent"'];
const ACCOUNT = 'button "AR, account: Asha Rao"';
const ORGANISATION_LINK = 'link "Organisation and your account"';
const ORGANISATION_LIST = 'combobox "Organisation you are working in"';
const THEME_STOPS = ['button "System" [pressed]', 'button "Light"', 'button "Dark"'];

async function openAccountMenu(page: Page): Promise<void> {
  await page.getByRole("button", { name: "account: Asha Rao" }).click();
  await page.getByRole("button", { name: "Sign out" }).waitFor();
}

const TALENT_STOPS = [
  'link "Import batches and review queue"',
  'button "Capability statement"',
  'region "Knowledge library"',
];

// Both of Talent's states, until the screen is rebuilt.
const emptyTalentTable = (state: string): ScreenException => ({
  state,
  check: "axe",
  rule: "th-has-data-cells (undecided)",
  target: "table",
  reason:
    "The library has no rows in this state, so axe cannot tell what its headers are for. " +
    "It is the old screen's own table, not the header, and goes when Talent is rebuilt.",
  approved: "2026-12-15",
});

// The Organisation page: the people, then what is below them in every state.
const COLLEAGUE_NAMES = [
  "Karan Bhatia",
  "Meera Iyer",
  "Neha Joshi",
  "Priya Nair",
  "Sunil Kapoor",
  "Vikram Menon",
];
const rowStops = (name: string) => [`combobox "Role of ${name}"`, 'button "Remove"'];
const ADD_STOPS = ['textbox "Email"', 'combobox "Role"', 'button "Add"'];
const YOUR_ACCOUNT_STOPS = [
  'textbox "Your name, as others see it"',
  'button "Save name"',
  ...THEME_STOPS,
];
const organisationState = (
  id: string,
  reach: (page: Page) => Promise<void>,
  people: string[],
): ScreenState => ({
  id,
  checkedBy: HARNESS_SPEC,
  reach,
  stops: [
    ...HEADER,
    ACCOUNT,
    ...people,
    'region "What each role can do"',
    ...YOUR_ACCOUNT_STOPS,
    ORGANISATION_LIST,
    'button "Sign out"',
  ],
});

// Home and Bids. A bid's row is one link, named by everything in it.
const FIRST_STEPS = ['link "Add company documents"', 'link "Add people"', 'link "New bid"'];
// What each made-up row says, on the canvas's afternoon (madeUpBids.ts): the
// bid, its client and value, its phase, who holds it, and its deadline.
const ROW_NAMES: Record<string, string> = {
  "Port operations platform":
    "Coastal Ports Authority · ₹38.4 crore 3 of 3 · Submission Approved Signed off by Meera Iyer on 29 Nov 12 days 12 Dec, 15:00",
  "Signalling and telecom works, Phase 2":
    "Kaveri Metro Rail Corporation · ₹96 crore 2 of 3 · Our response Needs you Confirm compliance 18 days 18 Dec, 15:00",
  "Canal automation and SCADA":
    "Godavari Irrigation Department · ₹14 crore 1 of 3 · The tender Run failed Timed out while taking the requirements 26 days 26 Dec, 17:00",
  "Patient records digitisation":
    "Sahyadri Health Mission · ₹21 crore 1 of 3 · The tender TenderOS Reading the tender, 12 of 30 parts 39 days 8 Jan 2027, 17:00",
  "Billing platform renewal":
    "Narmada Water Board · value not set Not started Needs you Add the tender documents 53 days 22 Jan 2027, 15:00",
  "Ring road toll system":
    "Highways Authority · ₹5.2 crore Not started Needs you Add the tender documents Deadline passed 28 Nov, 15:00",
  "Depot energy audit":
    "City Transport · value not set Not started Needs you Add the tender documents Due today 30 Nov, 23:30",
  "Harbour crane telemetry":
    "Coastal Ports Authority · ₹85 lakh 3 of 3 · Submission Approved Signed off by Meera Iyer on 30 Nov 1 day 1 Dec, 11:00",
  "School meals logistics":
    "Education Department · value not set Not started Needs you Start the run 3 days 3 Dec, 17:00",
  "Museum ticketing":
    "value not set Not started Needs you 1 of 3 files could not be read No deadline set",
  "Water meter rollout": "Narmada Water Board · ₹6.1 crore Closed Won 10 Nov, 15:00",
  "Bus shelter displays": "City Transport · value not set Closed Submitted 24 Nov, 17:00",
  "Bridge inspection drones":
    "Public Works Department · value not set Closed Withdrawn 28 Nov, 12:00",
  [LONG_NAME_BIDS[0].name]:
    "Kaveri Metro Rail Corporation Limited, Signalling and Telecommunications Directorate · ₹1,234.57 crore Not started Needs you Add the tender documents 5 days 5 Dec, 15:00",
  [LONG_NAME_BIDS[1].name]:
    "தமிழ்நாடுகுடிநீர்வடிகால்வாரியம் · value not set Not started Needs you Add the tender documents 9 days 9 Dec, 17:00",
};
const row = (bid: MadeUpBid) => `link "${bid.name} ${ROW_NAMES[bid.name]}"`;
// Closed shows the latest deadline first; CLOSED_BIDS is in the server's order.
const CLOSED_ROWS = [...CLOSED_BIDS].reverse().map(row);

const homeState = (
  id: string,
  reach: (page: Page) => Promise<void>,
  page: string[],
): ScreenState => ({ id, checkedBy: HARNESS_SPEC, reach, stops: [...HEADER, ACCOUNT, ...page] });

// The canvas's bids, when two answers of the review are closed to this person.
const WITH_CLOSED = CANVAS_BIDS.map((bid) =>
  bid.gate === undefined ? bid : { ...bid, gate: { ...bid.gate, closed: 2 } },
);

async function homeWith(page: Page, answers: Parameters<typeof showBids>[1]): Promise<void> {
  await showBids(page, answers);
  await page.getByRole("region", { name: "Your bids" }).getByRole("listitem").first().waitFor();
}

const CHIP_STOPS = (chosen: string) =>
  ["Open", "Closed", "All"].map((chip) => `button "${chip}"${chip === chosen ? " [pressed]" : ""}`);

const bidsState = (
  id: string,
  reach: (page: Page) => Promise<void>,
  rows: string[],
): ScreenState => ({
  id,
  checkedBy: HARNESS_SPEC,
  reach,
  stops: [...HEADER, ACCOUNT, 'link "New bid"', ...CHIP_STOPS("Open"), ...rows],
});

async function bidsWith(page: Page): Promise<void> {
  await showBids(page, { open: [...CANVAS_BIDS, ...DEADLINE_BIDS], closed: CLOSED_BIDS });
  await page.locator(".bid-list").getByRole("listitem").first().waitFor();
}

// One page of the gallery, as it opens.
function kitPage(part: string, heading: string, stops: string[], more?: Partial<Screen>): Screen {
  return {
    id: `kit-${part}`,
    name: `Gallery, ${heading}`,
    path: `${KIT_FOLDER}?part=${part}`,
    heading,
    skipLink: null,
    states: [{ id: "every-state", checkedBy: HARNESS_SPEC, stops }],
    exceptions: [],
    ...more,
  };
}

// The gallery's confirm that is busy, and the one that was refused.
const CONFIRMS_SHOWN = [
  'button "Removing..." [disabled]',
  'button "Not now"',
  'button "Run again"',
];

// Two rows of the gallery's queue, each read out as one button.
const LICENCE_ROW =
  'button "R-012 · p. 67 Mandatory The signalling lead shall hold an IRSE licence. Partly met"';
const PROJECTS_ROW =
  'button "R-011 · p. 61 Mandatory The bidder shall have completed three metro signalling projects in the last five years, each worth at least ₹20 crore. Met Reviewed"';

// The gallery's review page: the queue, the work, the rail, then the bar.
const REVIEW_STOPS = [
  LICENCE_ROW,
  'button "Open p. 67 in the document"',
  'button "Open p. 68 in the document"',
  'button "Open p. 69 in the document"',
  'button "Open p. 70 in the document"',
  'button "Open p. 71 in the document"',
  'button "Met"',
  'button "Partly met Suggested" [pressed]',
  'button "Not met"',
  'textbox "Your reason"',
  'button "Confirm"',
  'button "Skip for now"',
  'button "Edit the wording"',
  'button "Set aside"',
  'button "See the history"',
];
const BAR_STOPS = ['button "Stop the bid"', 'button "Send back"', 'button "Finish review"'];
const SEND_BACK_STOPS = [
  'textbox "What to look at again"',
  'button "Keep working"',
  'button "Send back"',
];

// The gallery's decision panels: one that works, one that asks first, one that
// is saving and one that was refused.
const VERDICT_STOPS = [
  'button "Met"',
  'button "Partly met Suggested" [pressed]',
  'button "Not met"',
  'button "No proof"',
  'button "Needs a pre-bid reply"',
  'button "Confirm"',
];
const FINDING_STOPS = [
  'button "Fix it TenderOS drafts the section again."',
  'button "Accept it It stays as it is, with your reason."',
  'button "Record it"',
];
const DECISION_STOPS_AFTER = [
  'button "Confirming..." [disabled]',
  'button "Met Suggested" [pressed]',
  'button "Partly met"',
  'button "Not met"',
  'button "Confirm"',
];

// A state of the gallery's finish bar, by its name in the list above the bar.
// press: a button in the bar, for a question that is open.
const BAR_CHOICE = 'combobox "The bar for"';
const barState = (id: string, name: string, stops: string[], press?: string): ScreenState => ({
  id,
  checkedBy: HARNESS_SPEC,
  reach: async (page) => {
    await page.getByLabel("The bar for").selectOption({ label: name });
    if (press === undefined) return;
    await page.getByRole("button", { name: press, exact: true }).click();
    await page.locator(".review-bar").waitFor();
  },
  stops: [BAR_CHOICE, ...stops],
});

const NEW_DEVICE_STOPS = [
  'textbox "Email"',
  'textbox "Password"',
  'button "Show"',
  'button "Sign in"',
  'link "Create an organisation"',
];
const COMING_BACK_STOPS = [
  'button "Not you?"',
  'textbox "Password"',
  'button "Show"',
  'button "Sign in"',
];

// The fields named are the ones that are wrong. An email that is taken has a
// link beside it.
function signUpStops(...wrong: ("organisation" | "name" | "email" | "password")[]): string[] {
  const invalid = (field: (typeof wrong)[number]) => (wrong.includes(field) ? " [invalid]" : "");
  return [
    `textbox "Organisation name"${invalid("organisation")}`,
    `textbox "Your name"${invalid("name")}`,
    `textbox "Work email"${invalid("email")}`,
    ...(wrong.length === 1 && wrong[0] === "email" ? ['link "Sign in instead"'] : []),
    `textbox "Password"${invalid("password")}`,
    'button "Show"',
    'button "Create organisation"',
    'link "Sign in"',
  ];
}

const signInState = (id: string, reach: ScreenState["reach"], stops: string[]): ScreenState => ({
  id,
  checkedBy: HARNESS_SPEC,
  reach,
  stops,
});

// This browser remembers Asha, as it does after a sign-in
// (src/signin/rememberedPerson.ts).
async function comeBack(page: Page): Promise<void> {
  await page.evaluate(() =>
    localStorage.setItem(
      "tenderos.last_person",
      JSON.stringify({
        email: "asha.rao@coastalinfra.in",
        name: "Asha Rao",
        organisation: "Coastal Infra Projects",
      }),
    ),
  );
  await page.reload();
  await page.getByRole("button", { name: "Not you?" }).waitFor();
}

// One of /api/auth's calls, refused as the api words it.
async function answerAuth(page: Page, call: string, status: number, code: string): Promise<void> {
  await page.route(`**/api/auth/${call}`, (route) =>
    route.fulfill({ status, json: { error: { code, message: code } } }),
  );
}

// Names about as long as the api takes, which is 80 characters.
async function fillWithLongNames(page: Page): Promise<void> {
  // First, so that focus ends outside it: while a person is in the password
  // field the letter's price is covered, and no check can read covered words.
  await page.getByLabel("Password").fill("a long made up sentence");
  await page
    .getByLabel("Organisation name")
    .fill("Southern Regional Construction, Engineering and Infrastructure Consortium, Ltd.");
  await page.getByLabel("Your name").fill(LONG_NAMES[0].name);
  await page.getByLabel("Work email").fill(LONG_NAMES[1].email!);
}

// New bid. Its fields in reading order: the details on the left, then the
// documents, then the buttons. The bid as Home will show it lies between the
// two and is no Tab stop. A date and a time field are one stop each.
type NewBidField = "name" | "date" | "time" | "value";
function newBidStops({
  wrong = [],
  files = 0,
  zone = true,
  button = 'button "Create bid"',
}: {
  // The fields that say what is wrong with them.
  wrong?: NewBidField[];
  // Held files: each has a Remove button.
  files?: number;
  // The drop zone has a button, which it has not while files are held over it.
  zone?: boolean;
  button?: string;
} = {}): string[] {
  const invalid = (field: NewBidField) => (wrong.includes(field) ? " [invalid]" : "");
  return [
    ...HEADER,
    ACCOUNT,
    `textbox "Bid name"${invalid("name")}`,
    'textbox "Client (optional)"',
    'textbox "Tender number (optional)"',
    `textbox "Due date (optional)"${invalid("date")}`,
    `textbox "Time, IST (optional)"${invalid("time")}`,
    `textbox "Estimated value in rupees (optional)"${invalid("value")}`,
    ...Array.from({ length: files }, () => 'button "Remove"'),
    ...(zone ? ['button "browse"'] : []),
    button,
    'link "Cancel"',
  ];
}

const newBidState = (id: string, reach: ScreenState["reach"], stops: string[]): ScreenState => ({
  id,
  checkedBy: HARNESS_SPEC,
  reach,
  stops,
});

type NewBidTyped = {
  name?: string;
  client?: string;
  number?: string;
  // Days from the canvas's afternoon, and an IST time or "" for none.
  due?: [number, string];
  value?: string;
  files?: { name: string; mimeType: string; buffer: Buffer }[];
};

// Fills New bid on the canvas's afternoon (madeUpBids.ts), so the days left
// read the same on any day the harness runs.
async function fillNewBid(page: Page, typed: NewBidTyped): Promise<void> {
  await page.clock.setFixedTime(CANVAS_DAY);
  if (typed.name !== undefined) await page.getByLabel("Bid name").fill(typed.name);
  if (typed.client !== undefined) await page.getByLabel("Client").fill(typed.client);
  if (typed.number !== undefined) await page.getByLabel("Tender number").fill(typed.number);
  if (typed.due !== undefined) {
    const day = new Date(CANVAS_DAY.getTime() + (330 + typed.due[0] * 24 * 60) * 60_000);
    await page.getByLabel("Due date").fill(day.toISOString().slice(0, 10));
    await page.getByLabel("Time, IST").fill(typed.due[1]);
  }
  if (typed.value !== undefined) {
    await page.getByLabel("Estimated value in rupees").fill(typed.value);
  }
  if (typed.files !== undefined) {
    await page.locator('.new-bid__docs input[type="file"]').setInputFiles(typed.files);
    await page
      .locator(".held-list")
      .getByRole("listitem")
      .nth(typed.files.length - 1)
      .waitFor();
  }
  // Leaves the last field, as a person does before reading the page.
  await page.getByRole("heading", { name: "New bid" }).click();
}

const PORT_BID: NewBidTyped = {
  name: "Port operations platform",
  client: "Coastal Ports Authority",
  number: "CPA/IT/2026/114",
  due: [12, "15:00"],
  value: "38.4 crore",
};
const THREE_DOCUMENTS = [
  smallPdf("RFP volume 1, technical.pdf", 8 * 1024 * 1024),
  smallPdf("BOQ schedule.pdf", 310 * 1024),
  smallPdf("Annexure C, formats.pdf"),
];
const SEND_THREE = 'button "Create bid and send 3 documents"';

// The Bid page. "Edit details" is at its top, for a role that may edit a bid.
// A step of the start-to-finish line is a link once its page has something to
// show; after it, the way to the full history and the two links under that
// are always there.
const EDIT_DETAILS = 'link "Edit details"';
const steps = (...names: string[]) => names.map((name) => `link "${name}"`);
// From the first compliance review on, the team is proposed and pricing is
// checked, so both are links though their own reviews have not opened.
const CHECKED_STEPS = ["Documents", "Requirements", "Compliance", "Team", "Pricing"];
// Who does not see prices has no link to them.
const ARCHITECTS_STEPS = CHECKED_STEPS.filter((name) => name !== "Pricing");
// The tender's own sentence, on its paper: the button that opens its page.
const SENTENCE_PAGE = 'button "Open p. 67 in the document"';
const EVERY_STEP = [
  "Documents",
  "Requirements",
  "Compliance",
  "Team",
  "Pricing",
  "Proposal",
  "Final check",
  "Sign-off",
];
// For a role that does not see pricing, its step is never a link.
const NOT_PRICING = EVERY_STEP.filter((name) => name !== "Pricing");
const bidLinks = (complianceChecked: boolean) => [
  'link "Full history"',
  'link "Knowledge for this bid Your whole library. Leave out anything this bid should not use."',
  complianceChecked
    ? 'link "How it links up Each answer, its proof and the page it rests on, as a map."'
    : 'link "How it links up A map of each answer and its proof. It fills in once compliance is checked."',
];

const bidState = (
  id: string,
  reach: ScreenState["reach"],
  page: string[],
  // "cannot edit": a role that may not, or a page with no bid to edit.
  who: "can edit" | "cannot edit" = "can edit",
): ScreenState => ({
  id,
  checkedBy: HARNESS_SPEC,
  reach,
  stops: [...HEADER, ACCOUNT, ...(who === "can edit" ? [EDIT_DETAILS] : []), ...page],
});

// Edit details and the full history start with the way back to the bid.
const underBid = (id: string, reach: ScreenState["reach"], page: string[]): ScreenState => ({
  id,
  checkedBy: HARNESS_SPEC,
  reach,
  stops: [...HEADER, ACCOUNT, 'link "Signalling and telecom works, Phase 2"', ...page],
});

// Edit details: the six fields, then what the panel beside them offers
// (`more`), Save and the way out, and the two ways to end the bid.
const editStops = ({ name = "", more = [] }: { name?: string; more?: string[] } = {}) => [
  `textbox "Bid name"${name}`,
  'textbox "Client (optional)"',
  'textbox "Tender number (optional)"',
  'textbox "Due date (optional)"',
  'textbox "Time, IST (optional)"',
  'textbox "Estimated value in rupees (optional)"',
  ...more,
  'button "Save the change"',
  'link "Leave it as it was"',
  'button "We already sent it in"',
  'button "Withdraw the bid"',
];

// The made-up bid's Edit details or full history, read.
async function bidsOwnPage(
  page: Page,
  heading: string,
  made: MadeUpBidPage,
  options?: Parameters<typeof showBid>[2],
): Promise<void> {
  await showBid(page, made, options);
  await page.getByRole("heading", { level: 1, name: heading }).waitFor();
  await page.waitForFunction(() => document.querySelector('[aria-busy="true"]') === null);
}

// The made-up bid, read in full: its name at the top, and no part still
// waiting for its read.
async function bidWith(
  page: Page,
  made: MadeUpBidPage,
  options?: Parameters<typeof showBid>[2],
): Promise<void> {
  await showBid(page, made, options);
  await page.getByRole("heading", { level: 1, name: made.bid.name }).waitFor();
  await page.waitForFunction(() => document.querySelector('[aria-busy="true"]') === null);
}

// The Documents page. A file's row has its name, which opens it, and Change. A
// paper the tender asks for has where it asks, or the file it is sent with, and
// one button. After each list of files is the way to add one.
const LOOK_TENDER = "Tender_KMRC_ST_2026_14.pdf";
const fileStops = (...names: string[]) =>
  names.flatMap((name) => [`button "${name}"`, `button "Change ${name}"`]);
const asksStop = (at: number, file = LOOK_TENDER) => `button "asked for on p. ${at}, in ${file}"`;
const paperStops = (at: number, name: string) => [asksStop(at), `button "We have it: ${name}"`];
const changeStop = (name: string) => `button "Change: ${name}"`;
const BROWSE = 'button "or browse"';

const GUARANTEE = "Bank guarantee for the bid security";
const SIGNED_FORMS = "Signed tender forms, Annexure B";
const INCORPORATION = "Certificate of incorporation";
const ATTORNEY = "Power of attorney for whoever signs";
const ACCOUNTS = "Audited accounts for three years";
const MSME = "MSME certificate, for the fee exemption";

const CLIENT_FILES = [
  LOOK_TENDER,
  "Annexure_A_technical.pdf",
  "Annexure_B_forms.docx",
  "Corrigendum_1.pdf",
];
const OUR_FILES = ["Price_schedule.xlsx", "Bid_forms_signed.pdf", "Power_of_attorney.pdf"];
const TWO_MISSING = [...paperStops(31, SIGNED_FORMS), ...paperStops(12, INCORPORATION)];
const ATTORNEY_STOPS = ['button "Power_of_attorney.pdf"', changeStop(ATTORNEY)];
const PAPERS_AFTER = [...ATTORNEY_STOPS, changeStop(ACCOUNTS), changeStop(MSME)];
const LOOK_PAPERS = [...paperStops(14, GUARANTEE), ...TWO_MISSING, ...PAPERS_AFTER];

const docsStops = ({
  title = ['button "Go through them"'],
  client = fileStops(...CLIENT_FILES),
  ours = fileStops(...OUR_FILES),
  papers = LOOK_PAPERS,
  browse = [BROWSE],
}: Partial<Record<"title" | "client" | "ours" | "papers" | "browse", string[]>> = {}) => [
  ...title,
  ...client,
  ...browse,
  ...ours,
  ...browse,
  ...papers,
];
// Corrigendum_2.pdf stands first: it has a problem, or no run has read it.
const WITH_LATE = fileStops("Corrigendum_2.pdf", ...CLIENT_FILES);

async function documentsWith(
  page: Page,
  made: DocumentsPage,
  options?: Parameters<typeof showDocuments>[2],
): Promise<void> {
  await showDocuments(page, made, options);
  await page.waitForFunction(() => document.querySelector('[aria-busy="true"]') === null);
}

// A press on one of the choices that a file's Change opens.
async function changeFile(page: Page, name: string, press?: string): Promise<void> {
  await page.getByRole("button", { name: `Change ${name}` }).click();
  const menu = page.getByRole("group", { name: `Change ${name}` });
  await menu.waitFor();
  if (press !== undefined) await menu.getByRole("button", { name: press }).click();
}

const whichFile = (page: Page, name: string) =>
  page.getByRole("group", { name: `${name} Which file is it?` });

const smallWorkbook = (name: string) => ({
  name,
  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  buffer: Buffer.from("PK"),
});

// An Excel file given to the question of the bank guarantee, which then asks
// about our prices.
async function giveWorkbook(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: `We have it: ${GUARANTEE}` }).click();
  const choosing = page.waitForEvent("filechooser");
  await whichFile(page, GUARANTEE).getByText("Add a file", { exact: true }).click();
  await (await choosing).setFiles(smallWorkbook(name));
  await page.getByText(`Does ${name} hold our prices?`).waitFor();
}

// An Excel file chosen to take the place of one that everyone can open.
async function replaceWithWorkbook(page: Page, old: string, name: string): Promise<void> {
  const choosing = page.waitForEvent("filechooser");
  await changeFile(page, old, "Replace it");
  await (await choosing).setFiles(smallWorkbook(name));
  await page.getByRole("group", { name: `Does ${name} hold our prices?` }).waitFor();
}

// The Requirements page. The list is one Tab stop, the row that is open; then
// what can be done with it, and its page of the tender. On a phone that page
// stands in the row, over its buttons, and a state that is not a pill stands
// with the row's place.
type RequirementsStops = {
  title?: string[];
  // The search over a list of more than 60, and whether something is typed in
  // it. `way`: the button after what was found.
  find?: {
    typed?: true;
    way?: string;
    // The lines of "Jump to", when it is open. "no button": nothing was found.
    jump?: string[] | "no button";
  };
  // How many each chip counts: all, need a look, mandatory, optional, set aside.
  // One that counts none is not there, except while something is typed.
  chips?: [number, number, number, number, number?];
  // The chip that is chosen.
  chosen?: "All" | "Need a look" | "Mandatory";
  // In place of the list, when nothing was found.
  none?: string[];
  again?: true;
  // "too long": the snapshot leaves out a name of more than 900 characters.
  // `did`: the state says what somebody did. The open row says it again with the
  // day, so on a phone the state is not there.
  // `shut`: none is open, and Tab stops at this one.
  row?:
    | { words: string; at: string; state: string; pill?: boolean; did?: true; shut?: true }
    | "too long";
  // Over the paper on every width.
  first?: string[];
  buttons?: string[];
  paper?: string[];
  // Under the paper on a wide window, the way to "Did TenderOS miss anything?".
  // Left out: there while the review waits and the paper has a button. It is not
  // there while a form is open, nor in a search.
  under?: boolean;
  // That section's own, while the review waits. Left out: the look's two runs.
  missed?: string[];
  // Empty: the review's bar is there, and this person has no button in it. Null
  // or left out: no bar.
  bar?: string[] | null;
  onlyLight?: string;
};

// "Did TenderOS miss anything?" on the look's files: the tender's two long runs
// of pages that gave nothing.
const TENDER_FILE = "Tender_KMRC_ST_2026_14.pdf";
const openRuns = (...from: number[]) =>
  from.map((page) => `button "Open p. ${page}, ${TENDER_FILE}"`);
const LOOK_RUNS = openRuns(25, 141);
const WHERE_FROM = 'button "See where they all came from"';

const requirementsState = (
  id: string,
  reach: ScreenState["reach"],
  {
    title = [],
    find,
    chips,
    chosen = "All",
    again,
    none = [],
    row,
    first = [],
    buttons = [],
    paper = [],
    under,
    bar = null,
    missed = bar === null ? [] : LOOK_RUNS,
    onlyLight,
  }: RequirementsStops,
): ScreenState => {
  const [all = 0, look = 0, mandatory = 0, optional = 0, aside] = chips ?? [];
  const each: [string, number | undefined][] = [
    ["All", all],
    [again ? "Look again" : "Need a look", look],
    ["Mandatory", mandatory],
    ["Optional", optional],
    ["Set aside", aside],
  ];
  const isTyped = find?.typed ?? false;
  const isJumping = Array.isArray(find?.jump);
  const search =
    find === undefined
      ? []
      : [
          'searchbox "Find a requirement"',
          ...(find.jump === "no button"
            ? []
            : [`button "Jump to"${isJumping ? " [expanded]" : ""}`, ...(find.jump ?? [])]),
          ...(find.way === undefined ? [] : [`button "${find.way}"`]),
        ];
  const shown = [
    ...search,
    ...(chips === undefined
      ? []
      : each
          .filter(
            ([name, count]) => count !== undefined && (count > 0 || isTyped || name === "All"),
          )
          .map(
            ([name, count]) => `button "${name} ${count}"${name === chosen ? " [pressed]" : ""}`,
          )),
    ...none,
  ];
  const isUnder = under ?? (bar !== null && paper.length > 0 && !isTyped);
  const rowStop = (dot: string) => {
    if (row === undefined) return [];
    if (row === "too long") return ["button [expanded]"];
    const { words, at, state, pill, did, shut } = row;
    if (did && dot !== "") return [`button "${words} ${at}" [expanded]`];
    return [`button "${words} ${at}${pill ? "" : dot} ${state}"${shut ? "" : " [expanded]"}`];
  };
  const state = underBid(id, reach, [
    ...title,
    ...shown,
    ...rowStop(""),
    ...first,
    ...buttons,
    ...paper,
    ...(isUnder ? [WHERE_FROM] : []),
    ...missed,
    ...(bar ?? []),
  ]);
  return {
    ...state,
    // The bar stays at the foot of the window, over the rows that pass under it.
    floating: [...(bar === null ? [] : [".finish-bar"]), ...(isJumping ? [".jump-to__panel"] : [])],
    ...(isJumping && { closesOnTab: true }),
    ...(onlyLight !== undefined && { onlyLight }),
    phoneStops: [
      ...underBid(id, reach, []).stops,
      ...title,
      ...shown,
      ...rowStop(" ·"),
      ...first,
      ...paper,
      ...buttons,
      ...missed,
      ...(bar ?? []),
    ],
  };
};

const FIRST_ROW = {
  words: "The bidder must be a company registered in India under the Companies Act.",
  at: "p. 9 · ELIG-001",
  state: "Mandatory",
};
const THREE_WORKS = {
  words: "The bidder must have completed at least three similar works in the last seven years.",
  at: "p. 17 · EXP-002",
  state: "Does not match",
  pill: true,
};
const HELD_PRICES = {
  words: "The bidder must hold the quoted prices for 180 days from the date of submission.",
  at: "Corrigendum 1, p. 3 · COM-002",
  state: "May be optional",
  pill: true,
};
const PROJECT_MANAGER = {
  words: "The project manager must have at least 15 years in signalling and live at the site.",
  at: "Annexure A, p. 38 · STAFF-001",
  state: "Not checked",
  pill: true,
};
const ROUTE_KM = {
  words:
    "At least 20 route km of the bidder's CBTC must have been in revenue service for two years.",
  at: "Annexure A, p. 4 · EXP-003",
  state: "Look again",
  pill: true,
};

const openAt = (at: number) => [`button "Open p. ${at} in the document"`];
const CORRECT = 'button "Correct it"';
const CHANGE = 'button "Change it"';
const IS_RIGHT = 'button "It is right as it is"';
const CHECK_IT = 'button "Check it again"';
const SET_ASIDE = 'button "Set it aside"';
const SHAPES = ['button "Split it"', 'button "Join it"'];
const CORRECT_STOPS = [CORRECT, IS_RIGHT, SET_ASIDE];
const CALM_STOPS = [CHANGE, IS_RIGHT, ...SHAPES, SET_ASIDE];
// Of one that somebody has looked at.
const SETTLED_STOPS = [CHANGE, ...SHAPES, SET_ASIDE];
const FORM_FIELDS = [
  'textbox "What you have to meet"',
  'radio "Yes, it is mandatory" [checked]',
  'combobox "What it is about"',
];
const FORM_STOPS = [...FORM_FIELDS, 'button "Save"', 'button "Leave it as it was"'];
const TO_THE_BID = 'link "Go to the bid"';
const BACK_HOME = 'link "Back to Home"';

// As the page opens on the look's bid, and on one where nothing is left.
const LOOKING: RequirementsStops = {
  chips: [38, 2, 24, 14],
  row: THREE_WORKS,
  buttons: CORRECT_STOPS,
  paper: openAt(17),
  bar: BAR_STOPS,
};
const CALM: RequirementsStops = {
  chips: [38, 0, 24, 14],
  row: FIRST_ROW,
  buttons: CALM_STOPS,
  paper: openAt(9),
};
// "turnover" typed over the list of 70, six of which say it.
const FOUND: RequirementsStops = { chips: [6, 0, 5, 1], bar: BAR_STOPS };
const AVERAGE_TURNOVER = {
  words:
    "The bidder must have an average annual turnover of at least ₹48 crore over the last three financial years.",
  at: "p. 11 · ELIG-002",
  state: "Mandatory",
};
const CLEAR_THE_SEARCH = 'button "Clear the search"';
// The same list for a person who cannot change it now.
const READ_ONLY: RequirementsStops = { ...CALM, buttons: [] };

async function requirementsWith(
  page: Page,
  made: RequirementsPage,
  options?: Parameters<typeof showRequirements>[2],
): Promise<RequirementsPage> {
  const now = await showRequirements(page, made, options);
  await requirementsRead(page);
  return now;
}
const requirementsRead = (page: Page) =>
  page.waitForFunction(() => document.querySelector('[aria-busy="true"]') === null);

async function openRequirement(page: Page, code: string): Promise<void> {
  const row = page.getByRole("button", { name: code });
  await row.click();
  await page.locator(`[aria-expanded="true"]`, { hasText: code }).waitFor();
  await requirementsRead(page);
}

async function findRequirement(page: Page, words: string, says: string): Promise<void> {
  await page.getByRole("searchbox", { name: "Find a requirement" }).fill(words);
  // The line under the box is in parts, and the last of them is the way out.
  await page.locator(".find-row__line, .reqs__none h2", { hasText: says }).waitFor();
}

const pressIn = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click();

// What has just appeared under a person's hand takes no press for half a second
// (src/hooks/useHeldStill.ts): pressed again until it has been taken.
async function pressUntil(page: Page, name: string, taken: Locator): Promise<void> {
  const button = page.getByRole("button", { name, exact: true });
  for (let tries = 0; tries < 20 && !(await taken.isVisible()); tries++) {
    if (await button.isVisible()) await button.click();
    await taken.waitFor({ timeout: 300 }).catch(() => {});
  }
  await taken.waitFor();
}

// The form of the row the page opened by itself.
const correctIt = (page: Page) =>
  pressUntil(page, "Correct it", page.getByLabel("What you have to meet"));

// "Split it" on ELIG-005, with its first two parts cut down.
const BID_SECURITY = {
  words: "The bidder must give bid security of ₹96 lakh as a bank guarantee valid for 225 days.",
  at: "p. 14 · ELIG-005",
  state: "Mandatory",
};
const ITS_AMOUNT = "The bidder must give bid security of ₹96 lakh.";
async function splitIt(page: Page): Promise<void> {
  await requirementsWith(page, REQUIREMENTS_PAGES.nothingLeft);
  await openRequirement(page, "ELIG-005");
  await pressUntil(page, "Split it", page.getByLabel("First part"));
  await page.getByLabel("First part").fill(ITS_AMOUNT);
  await page
    .getByLabel("Second part")
    .fill("The bid security must be a bank guarantee valid for 225 days.");
}

// "Join it" on ELIG-002. Its choices are one Tab stop, the one that is chosen,
// and the first while none is.
const JOIN_THE_TWO = "What the one requirement says";
const joinStops = (choice: string, ...more: string[]) => [
  `radio "${choice}`,
  'searchbox "Find another"',
  ...more,
  'button "Keep them apart"',
  'button "Join them"',
];
async function joinIt(
  page: Page,
  made: RequirementsPage,
  options?: Parameters<typeof showRequirements>[2],
): Promise<void> {
  await requirementsWith(page, made, options);
  await openRequirement(page, "ELIG-002");
  await pressUntil(page, "Join it", page.getByLabel("Find another"));
}
// The choices take no press either for half a second.
async function joinWith(page: Page, code: string, words: string): Promise<void> {
  await page.clock.fastForward(550);
  await page.getByRole("radio", { name: code }).check();
  await page.getByLabel(JOIN_THE_TWO).fill(words);
}

// The Compliance page. As on Requirements the list is one Tab stop, the row that
// is open, and a row's name says how it stands. Then what can be done with it, the
// button that confirms all the met ones, and the buttons of its two sheets. On a
// phone the sheets stand in the row, over its buttons.
type ComplianceStops = {
  title?: string[];
  // The search over a list of more than 60, and whether something is typed.
  find?: "empty" | "typed";
  // How many each chip counts: all, that need a person, that block, met. One
  // that counts none is not there, except while something is typed.
  chips?: [number, number, number, number];
  // This person can only look, so the chip says "Need a person".
  looks?: true;
  row?: { words: string; state: string; says: string; at: string };
  // What to ask the client can be copied, over the buttons.
  question?: string[];
  // What can be done with the open row, or its form.
  buttons?: string[];
  // Under the heading of the met ones, which is over the open row when that is one
  // of them.
  confirmAll?: string[];
  isMetRow?: true;
  // The buttons of "They ask", then those of "You have".
  ask?: string[];
  have?: string[];
  // Empty: the review's bar is there, and this person has no button in it. Null:
  // the review is over or has not opened. Left out: the bar's three.
  bar?: string[] | null;
};

const complianceState = (
  id: string,
  reach: ScreenState["reach"],
  {
    title = [],
    find,
    chips,
    looks,
    row,
    question = [],
    buttons = [],
    confirmAll = [],
    isMetRow,
    ask = [],
    have = [],
    bar = BAR_STOPS,
  }: ComplianceStops,
): ScreenState => {
  const [all = 0, need = 0, blocks = 0, met = 0] = chips ?? [];
  const each: [string, number][] = [
    ["All", all],
    [looks ? "Need a person" : "Need you", need],
    ["Block the sign-off", blocks],
    ["Met", met],
  ];
  const before = [
    ...title,
    ...(find === undefined ? [] : ['searchbox "Find a requirement"', 'button "Jump to"']),
    ...(chips === undefined
      ? []
      : each
          .filter(([name, count]) => count > 0 || find === "typed" || name === "All")
          .map(
            ([name, count]) => `button "${name} ${count}"${name === "All" ? " [pressed]" : ""}`,
          )),
    ...(isMetRow ? confirmAll : []),
    ...(row === undefined
      ? []
      : [`button "${row.words} ${row.state} ${row.says} ${row.at}" [expanded]`]),
  ];
  const sheets = [...ask, ...have];
  const inRow = [...question, ...buttons];
  const after = isMetRow ? [] : confirmAll;
  return {
    ...underBid(id, reach, [...before, ...inRow, ...after, ...sheets, ...(bar ?? [])]),
    phoneStops: underBid(id, reach, [...before, ...sheets, ...inRow, ...after, ...(bar ?? [])])
      .stops,
    floating: bar === null ? [] : [".finish-bar"],
  };
};

// A button of a sheet is named by its file too.
const sheetOpens = (page: number, file: string) => `button "Open p. ${page}, ${file}"`;
const ANNEXURE_FILE = "Annexure_A_technical.pdf";
const STATEMENT_FILE = "Capability_statement_2026.pdf";
const METRO_FILE = "Capability_metro_2025.pdf";

const GUARANTEE_ROW = {
  words: "The bidder must give bid security of ₹96 lakh as a bank guarantee valid for 225 days.",
  state: "No proof",
  says: "Nothing in your library shows a bank guarantee for ₹96 lakh.",
  at: "p. 14 · ELIG-005 · Mandatory",
};
const LOGS_ROW = {
  words:
    "All access to the signalling network must be logged, and the logs kept for at least one year.",
  state: "Not met",
  says: "Your security policy keeps access logs for 180 days. They ask for a year.",
  at: "Annexure A, p. 50 · SEC-001 · Mandatory",
};
const ASK_FOR_GUARANTEE = [sheetOpens(14, LOOK_TENDER)];
const CHANGE_ANSWER = 'button "Change the answer"';
const ADD_PROOF = 'button "Add the proof"';
const confirms = (answer: string) => `button "Confirm ${answer}"`;
// As the page opens on the look's bid: on the first that needs this person,
// which has no proof, so the empty sheet has "Check it again".
const ANSWERING: ComplianceStops = {
  chips: [38, 4, 3, 34],
  row: GUARANTEE_ROW,
  buttons: [ADD_PROOF, confirms("there is no proof"), CHANGE_ANSWER],
  confirmAll: [confirms("all 34")],
  ask: ASK_FOR_GUARANTEE,
  have: [CHECK_IT],
};
const NOT_MET: ComplianceStops = {
  ...ANSWERING,
  row: LOGS_ROW,
  buttons: [confirms("it is not met"), CHANGE_ANSWER, CHECK_IT],
  ask: [sheetOpens(50, ANNEXURE_FILE)],
  have: [sheetOpens(14, STATEMENT_FILE)],
};
const ASK_THE_CLIENT: ComplianceStops = {
  ...ANSWERING,
  row: {
    words: "Platform screen doors must operate within 0.5 seconds of the train doors.",
    state: "Ask the client",
    says: "Your doors start to open 0.4 seconds after the command. The tender does not say what its 0.5 seconds is counted from.",
    at: "Corrigendum 1, p. 2 · TECH-005 · Mandatory",
  },
  question: ['button "Copy the question"'],
  buttons: [confirms("we have to ask"), CHANGE_ANSWER],
  ask: [sheetOpens(2, "Corrigendum_1.pdf")],
  have: [sheetOpens(25, STATEMENT_FILE)],
};
// A person has said yes to it, and it still blocks.
const YES_TO_NO_PROOF: ComplianceStops = {
  ...ANSWERING,
  chips: [38, 0, 3, 34],
  row: { ...GUARANTEE_ROW, at: `${GUARANTEE_ROW.at} · confirmed by you` },
  buttons: [CHANGE_ANSWER, ADD_PROOF],
};
// The five answers are one Tab stop, the one that is picked.
const formStops = (picked: string, save = "Save the answer") => [
  `radio "${picked}" [checked]`,
  'textbox "Why?"',
  `button "${save}"`,
  'button "Leave it as it was"',
];
const FINISH_BOX = 'checkbox "Confirm the 34 met ones too. Nobody has yet." [checked]';
const FINISH_ASKED = ['button "Not yet"', 'button "Finish and move on"'];
// Two proofs from two files.
const PARTLY: ComplianceStops = {
  ...ANSWERING,
  buttons: [confirms("it is partly met"), CHANGE_ANSWER, CHECK_IT],
  row: {
    words:
      "At least 20 route km of the bidder's CBTC must have been in revenue service for two years.",
    state: "Partly met",
    says: "13.5 km in Nagpur has run for over two years. The 11.2 km in Pune only opened in August 2025.",
    at: "Annexure A, p. 4 · EXP-003 · Mandatory",
  },
  ask: [sheetOpens(4, ANNEXURE_FILE)],
  have: [sheetOpens(37, STATEMENT_FILE), sheetOpens(4, METRO_FILE)],
};
// An architect answers others and may not open the company's accounts, which
// TenderOS read for this one. So nothing that decides it is offered, and its text is
// not in the second sheet.
const ARCHITECT = { role: "solution_architect" } as const;
const CLOSED: ComplianceStops = {
  chips: [38, 3, 4, 33],
  row: {
    words:
      "The bidder must have an average annual turnover of at least ₹48 crore over the last three financial years.",
    state: "Not met",
    says: "This answer rests on Audited accounts 2025-26, which your role cannot open.",
    at: "p. 11 · ELIG-002 · Mandatory",
  },
  buttons: [CHECK_IT],
  confirmAll: [confirms("31 of these 33")],
  ask: [sheetOpens(11, LOOK_TENDER)],
  have: [],
};
// As that page opens: on the first that they can answer.
const ASK_BESIDE_CLOSED: ComplianceStops = {
  ...ASK_THE_CLIENT,
  chips: CLOSED.chips,
  confirmAll: CLOSED.confirmAll,
};

// Gives the bid as the api now has it.
async function complianceWith(
  page: Page,
  made: CompliancePage,
  options?: Parameters<typeof showCompliance>[2],
): Promise<CompliancePage> {
  const now = await showCompliance(page, made, options);
  // A proof that is still being read stays busy.
  if (options?.proof !== "never") await requirementsRead(page);
  return now;
}
// The same, with another row than the one it opens on.
async function complianceAt(page: Page, made: CompliancePage, code: string, role?: Role) {
  const now = await complianceWith(page, made, { role });
  await openRequirement(page, code);
  return now;
}

// "Change the answer" on the open row: another one picked, and a reason written.
async function answerWith(page: Page, answer: string, why: string): Promise<void> {
  await pressUntil(page, "Change the answer", page.getByText("What is the answer?"));
  // The form takes no press either for half a second.
  await page.clock.fastForward(550);
  await page.getByRole("radio", { name: answer, exact: true }).check();
  await page.getByLabel("Why?").fill(why);
}

const YEAR_OF_LOGS = "The new log server keeps them for a year from January.";
// Vikram Menon changes one of the met ones while this person is looking.
const TURNOVER_FELL = {
  status: "partially_compliant",
  why: "The certificate for the last year has no UDIN yet.",
} as const;

// A person writes a note for sending the review back.
async function askToSendBack(page: Page, note: string): Promise<void> {
  await pressIn(page, "Send back");
  await page.getByLabel("What to look at again").fill(note);
}

// Creating a bid, answered here and never by the api.
const CREATE = (url: URL) => /\/api\/organizations\/[^/]+\/tenders$/.test(url.pathname);

export const SCREENS: Screen[] = [
  {
    // What the letter beside the form does, and what a person does with both, is
    // in sign-in.spec.ts. A screen reader does not meet the letter, and axe
    // still checks the contrast of its words, which sighted people read.
    id: "sign-in",
    name: "Sign in",
    path: "/sign-in",
    heading: "Sign in",
    skipLink: null,
    states: [
      signInState("new-device", undefined, NEW_DEVICE_STOPS),
      signInState("coming-back", comeBack, COMING_BACK_STOPS),
      // The real api's answer. The other states' are made up here, because it
      // takes few sign-ins a minute.
      signInState(
        "refused",
        async (page) => {
          await page.getByLabel("Email").fill("nobody@example.com");
          await page.getByLabel("Password").fill("not the password");
          await page.getByRole("button", { name: "Sign in" }).click();
          await page.getByText("don't match an account").waitFor();
        },
        NEW_DEVICE_STOPS,
      ),
      signInState(
        "coming-back-refused",
        async (page) => {
          await comeBack(page);
          await answerAuth(page, "login", 401, "INVALID_CREDENTIALS");
          await page.getByLabel("Password").fill("not the password");
          await page.getByRole("button", { name: "Sign in" }).click();
          await page.getByText("don't match an account").waitFor();
        },
        COMING_BACK_STOPS,
      ),
      // The mark a tab keeps. someone-else.spec.ts has a real second person
      // leave it.
      signInState(
        "someone-else",
        async (page) => {
          await page.evaluate(() => sessionStorage.setItem("tenderos_someone_else", "1"));
          await page.reload();
          await page.getByText("someone else signed in on this browser").waitFor();
        },
        NEW_DEVICE_STOPS,
      ),
      // Signed out with files on their way. The bids are made up.
      signInState(
        "files-left-behind",
        async (page) => {
          await signInAs(page.context(), "one organisation");
          await page.goto("/");
          await page.getByRole("heading", { name: "Welcome, Asha." }).waitFor();
          await homeWith(page, { open: CANVAS_BIDS });
          await slowUploads(page, 64 * 1024);
          await chooseOnCard(page, [
            smallPdf("RFP volume 1, technical.pdf", 8 * 1024 * 1024),
            smallPdf("BOQ schedule.pdf"),
          ]);
          await page.getByRole("heading", { name: "Adding 2 documents" }).waitFor();
          await openAccountMenu(page);
          await page.getByRole("button", { name: "Sign out" }).click();
          await page.getByText("did not arrive").waitFor({ timeout: 30_000 });
        },
        NEW_DEVICE_STOPS,
      ),
      signInState(
        "account-not-loaded",
        async (page) => {
          await comeBack(page);
          await page.route("**/api/auth/login", (route) =>
            route.fulfill({ status: 200, json: { access_token: "made.up.token" } }),
          );
          await answerAuth(page, "me", 429, "RATE_LIMITED");
          await page.getByLabel("Password").fill("a made up password");
          await page.getByRole("button", { name: "Sign in" }).click();
          await page.getByRole("button", { name: "Try again" }).waitFor();
        },
        ['button "Try again"'],
      ),
    ],
    exceptions: [],
  },
  {
    id: "sign-up",
    name: "Sign up",
    path: "/sign-up",
    heading: "Create your organisation",
    skipLink: null,
    states: [
      signInState("empty", undefined, signUpStops()),
      signInState("filled-long-names", fillWithLongNames, signUpStops()),
      signInState(
        "field-errors",
        async (page) => {
          await page.getByRole("button", { name: "Create organisation" }).click();
          await page.getByText("Choose a password.").waitFor();
        },
        signUpStops("organisation", "name", "email", "password"),
      ),
      signInState(
        "email-taken",
        async (page) => {
          await fillWithLongNames(page);
          await answerAuth(page, "register", 409, "EMAIL_ALREADY_REGISTERED");
          await page.getByRole("button", { name: "Create organisation" }).click();
          await page.getByText("already has an account").waitFor();
        },
        signUpStops("email"),
      ),
    ],
    exceptions: [],
  },
  // Home opens as First time: the organisation Asha is signed in to has no
  // bid. What each part does, against the real api, is in home.spec.ts. Here
  // the bids are made up (madeUpBids.ts).
  {
    id: "home",
    name: "Home",
    path: "/",
    heading: "Welcome, Asha.",
    skipLink: SKIP_LINK,
    signedInAs: "two organisations",
    states: [
      homeState("first-time-admin", async () => {}, [...FIRST_STEPS, 'link "Open Organisation"']),
      {
        id: "menu-open",
        checkedBy: HARNESS_SPEC,
        reach: openAccountMenu,
        closesOnTab: true,
        floating: [".account__panel"],
        stops: [
          ...HEADER,
          `${ACCOUNT} [expanded]`,
          ORGANISATION_LINK,
          ORGANISATION_LIST,
          ...THEME_STOPS,
          'button "Sign out"',
          ...FIRST_STEPS,
          'link "Open Organisation"',
        ],
      },
      homeState(
        "first-time-with-others",
        async (page) => {
          await showBids(page, { open: [], members: 3 });
          await page.getByRole("heading", { name: "Welcome, Asha." }).waitFor();
        },
        FIRST_STEPS,
      ),
      homeState(
        "first-time-no-steps",
        async (page) => {
          await showBids(page, { open: [], role: "approver" });
          await page.getByText("Konark Infra Systems has no bids yet.").waitFor();
        },
        [],
      ),
      // A talent reviewer adds people, and not the company's own papers.
      homeState(
        "first-time-people-only",
        async (page) => {
          const actions = ["manage_people_records"];
          await showBids(page, { open: [], role: "talent_reviewer", actions });
          await page.getByText("Add your people").waitFor();
        },
        ['link "Add people"'],
      ),
      // The compliance review's card, when two of the four wait for somebody else. Only
      // a solution architect answers others and cannot open the company's money papers.
      homeState(
        "some-wait",
        (page) => {
          const actions = ["approve_compliance", "review_requirements", "upload_client_docs"];
          return homeWith(page, { open: WITH_CLOSED, role: "solution_architect", actions });
        },
        ['link "Open the review"', 'button "browse"', ...WITH_CLOSED.map(row)],
      ),
      // The documents card's drop zone, waiting.
      homeState("canvas", (page) => homeWith(page, { open: CANVAS_BIDS }), [
        'link "Review the four"',
        'button "browse"',
        'link "New bid"',
        ...CANVAS_BIDS.map(row),
      ]),
      // Files held over the window: the zone's drop state, which has no button.
      homeState(
        "drop-dragging",
        async (page) => {
          await homeWith(page, { open: CANVAS_BIDS });
          await dragFilesOver(page, 2);
          await page.getByText("Drop to add them to ").waitFor();
        },
        ['link "Review the four"', 'link "New bid"', ...CANVAS_BIDS.map(row)],
      ),
      // Two files, the first part sent at a slow upload speed: the card's file
      // lines, with no Tab stop. The line under the header leaves the bid to
      // its card, so it is not drawn.
      homeState(
        "drop-sending",
        async (page) => {
          await homeWith(page, { open: CANVAS_BIDS });
          await slowUploads(page, 64 * 1024);
          await chooseOnCard(page, [
            smallPdf("RFP volume 1, technical.pdf", 8 * 1024 * 1024),
            smallPdf("BOQ schedule.pdf"),
          ]);
          await page.getByRole("heading", { name: "Adding 2 documents" }).waitFor();
          await page
            .getByRole("region", { name: "Needs you" })
            .getByText(/^[1-9]\d?% of 8 MB$/)
            .waitFor({ timeout: 30_000 });
        },
        ['link "Review the four"', 'link "New bid"', ...CANVAS_BIDS.map(row)],
      ),
      // A file the api could take if sent again: a 503, and the bid's
      // documents do not have it. On the card, with Try again and the box
      // again; the line under the header leaves it to the card.
      homeState(
        "drop-failed",
        async (page) => {
          await homeWith(page, { open: CANVAS_BIDS });
          await answerSends(page, 503, "SERVICE_UNAVAILABLE", []);
          await chooseOnCard(page, [smallPdf("BOQ schedule.pdf")]);
          await page.getByRole("heading", { name: "No documents added" }).waitFor();
        },
        [
          'link "Review the four"',
          'button "Try again"',
          'button "browse"',
          'link "New bid"',
          ...CANVAS_BIDS.map(row),
        ],
      ),
      homeState("deadlines", (page) => homeWith(page, { open: DEADLINE_BIDS }), [
        'button "browse"',
        'button "browse"',
        'link "Open the bid"',
        'link "Open the bid"',
        'link "New bid"',
        ...DEADLINE_BIDS.map(row),
      ]),
      homeState(
        "all-closed",
        async (page) => {
          await showBids(page, { open: [], closed: CLOSED_BIDS });
          await page.getByText("No open bids").waitFor();
        },
        ['link "New bid"', 'link "See every bid"'],
      ),
      homeState("long-names", (page) => homeWith(page, { open: LONG_NAME_BIDS }), [
        'button "browse"',
        'button "browse"',
        'link "New bid"',
        ...LONG_NAME_BIDS.map(row),
      ]),
      homeState(
        "loading",
        async (page) => {
          await showBids(page, { answers: "never" });
          await page.locator('main[aria-busy="true"]').waitFor();
        },
        [],
      ),
      homeState(
        "not-loaded",
        async (page) => {
          await showBids(page, { answers: "fails" });
          await page.getByRole("button", { name: "Try again" }).waitFor();
        },
        ['button "Try again"'],
      ),
      homeState(
        "in-none",
        async (page) => {
          await showBids(page, { inNone: true });
          await page.getByRole("heading", { name: "You are not in an organisation" }).waitFor();
        },
        ['link "Open Organisation"'],
      ),
    ],
    exceptions: [],
  },
  // Every bid, by chip. The rows are Home's.
  {
    id: "bids",
    name: "Bids",
    path: "/bids",
    heading: "Bids",
    skipLink: SKIP_LINK,
    signedInAs: "one organisation",
    states: [
      bidsState(
        "empty",
        async (page) => {
          await page.getByText("No open bids").waitFor();
        },
        [],
      ),
      bidsState("open", (page) => bidsWith(page), [...CANVAS_BIDS, ...DEADLINE_BIDS].map(row)),
      {
        ...bidsState(
          "closed",
          async (page) => {
            await bidsWith(page);
            await page.getByRole("button", { name: "Closed" }).click();
            await page.getByRole("link", { name: CLOSED_BIDS[0].name }).waitFor();
          },
          CLOSED_ROWS,
        ),
        stops: [...HEADER, ACCOUNT, 'link "New bid"', ...CHIP_STOPS("Closed"), ...CLOSED_ROWS],
      },
      bidsState(
        "loading",
        async (page) => {
          await showBids(page, { answers: "never" });
          await page.locator('[aria-busy="true"]').waitFor();
        },
        [],
      ),
      bidsState(
        "not-loaded",
        async (page) => {
          await showBids(page, { answers: "fails" });
          await page.getByRole("button", { name: "Try again" }).waitFor();
        },
        ['button "Try again"'],
      ),
    ],
    exceptions: [],
  },
  // What creating does, against the real api, is in new-bid.spec.ts. Here
  // nothing is created: a state is the form as a person has it before the
  // press, or the api's answer made up.
  {
    id: "new-bid",
    name: "New bid",
    path: "/tenders/new",
    heading: "New bid",
    skipLink: SKIP_LINK,
    signedInAs: "one organisation",
    states: [
      newBidState("empty", undefined, newBidStops()),
      // Every field read back, and the bid as Home will show it.
      newBidState(
        "filled",
        (page) => fillNewBid(page, { ...PORT_BID, files: THREE_DOCUMENTS }),
        newBidStops({ files: 3, button: SEND_THREE }),
      ),
      // A deadline two days gone is said, and does not stop the form.
      newBidState(
        "date-passed",
        async (page) => {
          await fillNewBid(page, { ...PORT_BID, due: [-2, "15:00"] });
          await page.getByText("Already passed").waitFor();
        },
        newBidStops(),
      ),
      // An amount part way to "3,84,00,000": not refused while it is typed,
      // and the line under it kept, empty and out of a screen reader's way.
      // The accessibility and width checks see it so, focus still in the
      // field. The Tab walk then leaves the field, which is when the amount
      // is refused: so the walk finds its stop marked wrong.
      newBidState(
        "value-part-typed",
        async (page) => {
          await page.getByLabel("Estimated value in rupees").pressSequentially("3,84,0");
          await page
            .locator('.bid-fields__said[aria-hidden="true"]')
            .waitFor({ state: "attached" });
          await page.locator(".form-field__error").waitFor({ state: "detached" });
        },
        newBidStops({ wrong: ["value"] }),
      ),
      // Create bid pressed with no name, a time with no date and an amount
      // with its comma in the wrong place: each field says so.
      newBidState(
        "fields-wrong",
        async (page) => {
          await page.getByLabel("Time, IST").fill("15:00");
          await page.getByLabel("Estimated value in rupees").fill("38,4 crore");
          await page.getByRole("button", { name: "Create bid" }).click();
          await page.getByText("Give the bid a name.").waitFor();
        },
        newBidStops({ wrong: ["name", "date", "value"] }),
      ),
      // One file that will go and two that will not: the button counts one.
      newBidState(
        "files-refused",
        (page) =>
          fillNewBid(page, {
            ...PORT_BID,
            files: [
              THREE_DOCUMENTS[0],
              { name: "notes from the call.txt", mimeType: "text/plain", buffer: Buffer.from("x") },
              { name: "Annexure C.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(0) },
            ],
          }),
        newBidStops({ files: 3, button: 'button "Create bid and send 1 document"' }),
      ),
      // Files held over the window: the zone's drop state, which has no button.
      newBidState(
        "dragging",
        async (page) => {
          await dragFilesOver(page, 2);
          await page.getByText("Drop to add them to ").waitFor();
        },
        newBidStops({ zone: false }),
      ),
      // The create is never answered: the button is busy, and still a Tab stop.
      newBidState(
        "creating",
        async (page) => {
          await page.route(CREATE, (route) =>
            route.request().method() === "POST" ? undefined : route.fallback(),
          );
          await fillNewBid(page, { ...PORT_BID, files: THREE_DOCUMENTS });
          await page.getByRole("button", { name: "Create bid and send 3 documents" }).click();
          await page.getByRole("button", { name: "Creating..." }).waitFor();
        },
        newBidStops({ files: 3, button: 'button "Creating..." [disabled]' }),
      ),
      // The api could not take it: said under the form, with all of it kept.
      newBidState(
        "not-created",
        async (page) => {
          await page.route(CREATE, (route) =>
            route.request().method() === "POST"
              ? route.fulfill({
                  status: 503,
                  json: { error: { code: "SERVICE_UNAVAILABLE", message: "x" } },
                })
              : route.fallback(),
          );
          await fillNewBid(page, { ...PORT_BID, files: THREE_DOCUMENTS });
          await page.getByRole("button", { name: "Create bid and send 3 documents" }).click();
          await page.getByRole("alert").waitFor();
        },
        newBidStops({ files: 3, button: SEND_THREE }),
      ),
      newBidState(
        "long-names",
        (page) =>
          fillNewBid(page, {
            name: LONG_NAME_BIDS[0].name,
            client: LONG_NAME_BIDS[0].client,
            number: "KMRCL/S&T/PH-2/OT/2026-27/0047/Corrigendum-3",
            due: [5, "15:00"],
            value: "1234.5678901 crore",
            files: [
              smallPdf(
                "KMRCL-Phase-2-Signalling-Telecom-PIS-Request-for-Proposal-Volume-1-Technical-Specifications-Corrigendum-3.pdf",
              ),
              smallPdf("Bill of quantities and price schedule, all packages (revised).pdf"),
            ],
          }),
        newBidStops({ files: 2, button: 'button "Create bid and send 2 documents"' }),
      ),
      // A role that may not create a bid: who can, and no form.
      newBidState(
        "may-not-create",
        async (page) => {
          await showBids(page, { open: [], role: "approver" });
          await page.getByText("cannot start a bid").waitFor();
        },
        [...HEADER, ACCOUNT, 'link "Back to Home"'],
      ),
      newBidState(
        "in-none",
        async (page) => {
          await showBids(page, { inNone: true });
          await page.getByText("You are not in an organisation").waitFor();
        },
        [...HEADER, ACCOUNT, 'link "Back to Home"'],
      ),
    ],
    exceptions: [],
  },
  // The page every bid opens on. The api knows no bid by the made-up id, so
  // the screen opens on "This bid is not here": its heading here, and its
  // first state. Every other state answers the page's reads in the browser
  // (madeUpBid.ts) and opens it again. What the page does against the real
  // api is in bid-page.spec.ts and golden-path.spec.ts.
  {
    id: "bid",
    name: "Bid page",
    path: BID_PATH,
    heading: "This bid is not here",
    skipLink: SKIP_LINK,
    signedInAs: "one organisation",
    states: [
      bidState("not-found", undefined, ['link "See your bids"'], "cannot edit"),
      // A compliance review that is this person's, with the tender's sentence
      // for the answer to start with.
      bidState(
        "yours",
        async (page) => {
          await bidWith(page, BID_PAGES.yours);
          await page.getByText("It can stop the sign-off.").waitFor();
          await page.getByText("The Bidder shall name every subcontractor").waitFor();
        },
        ['link "Review the four"', SENTENCE_PAGE, ...steps(...CHECKED_STEPS), ...bidLinks(true)],
      ),
      // The same, with a change to the bid's knowledge that was not applied.
      bidState(
        "check-failed",
        async (page) => {
          await bidWith(page, { ...BID_PAGES.yours, check: "failed" });
          await page.getByText("It blocks the sign-off.").waitFor();
          await page.getByText("The Bidder shall name every subcontractor").waitFor();
        },
        [
          'link "Knowledge for this bid"',
          'link "Review the four"',
          SENTENCE_PAGE,
          ...steps(...CHECKED_STEPS),
          ...bidLinks(true),
        ],
      ),
      // The review of an architect, who may not open the company's accounts.
      // TenderOS read them for two of the four, so it starts with one of theirs.
      bidState(
        "yours-some-closed",
        async (page) => {
          await bidWith(page, BID_PAGES.someClosed, ARCHITECT);
          await page.getByText("The certificate covers two of the three sites.").waitFor();
          await page.getByText("The Bidder shall hold an ISO 27001 certificate").waitFor();
        },
        [
          'link "Review the two"',
          'button "Open p. 29 in the document"',
          ...steps(...ARCHITECTS_STEPS),
          ...bidLinks(true),
        ],
        "cannot edit",
      ),
      // And for all four: it names one that waits for somebody else, and who can
      // answer it.
      bidState(
        "yours-all-closed",
        async (page) => {
          await bidWith(page, BID_PAGES.allClosed, ARCHITECT);
          await page.getByText("This one waits for somebody else.").waitFor();
          await page.getByText("The Bidder shall name every subcontractor").waitFor();
        },
        [
          'link "Review compliance"',
          SENTENCE_PAGE,
          ...steps(...ARCHITECTS_STEPS),
          ...bidLinks(true),
        ],
        "cannot edit",
      ),
      // The other reviews that are this person's, each with what it starts
      // with: a requirement that failed its check, a critical finding, and the
      // first of three things that block the sign-off.
      bidState(
        "requirements-yours",
        async (page) => {
          await bidWith(page, BID_PAGES.requirementsYours);
          await page.getByText("TenderOS could not match it to its page.").waitFor();
          await page.getByText("The Bidder shall keep its bid valid").waitFor();
        },
        [
          'link "Review the requirements"',
          'button "Open p. 41 in the document"',
          ...steps("Documents", "Requirements"),
          ...bidLinks(false),
        ],
      ),
      bidState(
        "pricing-yours",
        async (page) => {
          await bidWith(page, BID_PAGES.pricingYours);
          await page.getByText("'Telecom works, lot 3' is priced in").waitFor();
        },
        ['link "Review pricing"', ...steps(...CHECKED_STEPS), ...bidLinks(true)],
      ),
      bidState(
        "sign-off-yours",
        async (page) => {
          await bidWith(page, BID_PAGES.signOffYours);
          await page.getByText("REQ-014 is mandatory and no evidence was found").waitFor();
        },
        [
          'link "Open the sign-off"',
          'link "Read the proposal"',
          'link "And two more on the sign-off page"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      // The bid has changed since the last report of what blocks the sign-off:
      // nothing is claimed of it, to a person who decides it and to one who
      // does not.
      bidState(
        "sign-off-yours-changed",
        async (page) => {
          await bidWith(page, { ...BID_PAGES.signOffYours, changedSinceReport: true });
          await page.getByText("The bid has changed since TenderOS last worked out").waitFor();
        },
        [
          'link "Open the sign-off"',
          'link "See the final check"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      bidState(
        "theirs-changed",
        async (page) => {
          const made = { ...BID_PAGES.theirs, changedSinceReport: true as const };
          await bidWith(page, made, { role: "bid_manager" });
          await page.getByText("The bid has changed since TenderOS last worked out").waitFor();
        },
        [
          'link "Read the proposal"',
          'link "See the final check"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      // That report cannot be read: what blocked it when it opened.
      bidState(
        "sign-off-unread",
        async (page) => {
          await bidWith(page, BID_PAGES.signOffYours, { reads: "report fails" });
          await page.getByText("When it opened, three things blocked the sign-off.").waitFor();
        },
        [
          'link "Open the sign-off"',
          'link "Read the proposal"',
          'button "Check again"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      // A new deadline saved while the sign-off is open.
      bidState(
        "saved-check-again",
        async (page) => {
          await bidWith(page, structuredClone(BID_PAGES.signOffYours));
          await page.getByRole("link", { name: "Edit details" }).click();
          await page.getByLabel("Due date").fill("2027-01-15");
          await page.getByRole("button", { name: "Save the change" }).click();
          await page.getByRole("link", { name: "Open the final check" }).waitFor();
        },
        [
          'link "Open the final check"',
          'link "Open the sign-off"',
          'link "See the final check"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      // The reviews cannot be read while the rest loads: the line says so, and
      // goes by the run's own step.
      bidState(
        "part-failed",
        async (page) => {
          await bidWith(page, BID_PAGES.yours, { reads: "reviews fail" });
          await page.getByText("The reviews could not be read just now.").waitFor();
          await page.getByText("The Bidder shall name every subcontractor").waitFor();
        },
        [
          'link "Review the four"',
          SENTENCE_PAGE,
          ...steps(...CHECKED_STEPS),
          'button "Check again"',
          ...bidLinks(true),
        ],
      ),
      // The sign-off is with two people, and this person is neither: a bid
      // manager, who sees pricing and cannot sign off.
      bidState(
        "theirs",
        async (page) => {
          await bidWith(page, BID_PAGES.theirs, { role: "bid_manager" });
          await page.getByRole("heading", { name: "has the next move" }).waitFor();
        },
        [
          'link "Read the proposal"',
          'link "See the final check"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      // Pricing is with four people, for a role that does not see pricing; a
      // long name, no value and no deadline.
      bidState(
        "theirs-many-private",
        async (page) => {
          await bidWith(page, BID_PAGES.limited, { role: "proposal_writer" });
          await page.getByRole("heading", { name: "Pricing is waiting for a decision." }).waitFor();
        },
        [
          'link "See the answers"',
          'link "See the team"',
          ...steps("Documents", "Requirements", "Compliance", "Team"),
          ...bidLinks(true),
        ],
        "cannot edit",
      ),
      bidState(
        "empty",
        async (page) => {
          await bidWith(page, BID_PAGES.empty);
          await page.getByText("Or drop them here").waitFor();
        },
        ['button "Choose the documents"', ...steps("Documents"), ...bidLinks(false)],
      ),
      bidState(
        "empty-cannot-add",
        async (page) => {
          await bidWith(page, BID_PAGES.empty, { role: "approver" });
          await page
            .getByRole("heading", { name: "This bid is waiting for its documents." })
            .waitFor();
        },
        [...steps("Documents"), ...bidLinks(false)],
        "cannot edit",
      ),
      // Three files from this tab: the first in, the second part sent at a
      // slow upload speed, the third waiting.
      bidState(
        "sending",
        async (page) => {
          await bidWith(page, BID_PAGES.empty, { sends: "first arrives" });
          await slowUploads(page, 64 * 1024);
          await page
            .locator('main > input[type="file"]')
            .first()
            .setInputFiles([
              smallPdf("KMRC_RFP.pdf"),
              smallPdf("Annexure_A_eligibility.pdf", 19_084_083),
              {
                name: "RateSchedule_2026.xlsx",
                mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                buffer: Buffer.from("PK"),
              },
            ]);
          await page.getByRole("heading", { name: "Adding 3 documents" }).waitFor();
          await page.getByText(/^[1-9]\d?% of 18\.2 MB$/).waitFor({ timeout: 30_000 });
        },
        ['button "Start the run"', ...steps("Documents"), ...bidLinks(false)],
      ),
      bidState(
        "files-being-read",
        async (page) => {
          await bidWith(page, BID_PAGES.reading);
          await page.getByText("Two of three read so far.").waitFor();
        },
        [
          'button "Start the run"',
          'button "Add another document"',
          ...steps("Documents"),
          ...bidLinks(false),
        ],
      ),
      bidState(
        "file-not-read",
        async (page) => {
          await bidWith(page, BID_PAGES.badFile);
          // The panel's own words for the file; the large line has them too,
          // inside a longer sentence.
          await page.getByText("Could not be read", { exact: true }).waitFor();
        },
        [
          'button "Replace the file"',
          'button "Remove it"',
          ...steps("Documents"),
          ...bidLinks(false),
        ],
      ),
      bidState(
        "ready",
        async (page) => {
          await bidWith(page, BID_PAGES.ready);
          await page.getByRole("heading", { name: "Ready when you are" }).waitFor();
        },
        [
          'button "Start the run"',
          'button "Add another document"',
          ...steps("Documents"),
          ...bidLinks(false),
        ],
      ),
      bidState(
        "ready-cannot-start",
        async (page) => {
          await bidWith(page, BID_PAGES.ready, { role: "solution_architect" });
          await page.getByText("A bid manager or an admin starts the run.").waitFor();
        },
        ['button "Add another document"', ...steps("Documents"), ...bidLinks(false)],
        "cannot edit",
      ),
      bidState(
        "deadline-passed",
        async (page) => {
          await bidWith(page, BID_PAGES.deadlinePassed);
          await page.getByText("Deadline passed").waitFor();
        },
        [
          'button "Start the run"',
          'button "Add another document"',
          ...steps("Documents"),
          ...bidLinks(false),
        ],
      ),
      bidState(
        "working",
        async (page) => {
          await bidWith(page, BID_PAGES.working);
          await page.getByRole("progressbar", { name: "Parts of the tender read" }).waitFor();
        },
        ['button "Cancel this run"', ...steps("Documents", "Requirements"), ...bidLinks(false)],
      ),
      bidState(
        "slow",
        async (page) => {
          await bidWith(page, BID_PAGES.slow);
          await page
            .getByRole("heading", { name: "TenderOS is waiting on the AI provider." })
            .waitFor();
        },
        ['button "Cancel this run"', ...steps("Documents", "Requirements"), ...bidLinks(false)],
      ),
      bidState(
        "spend-cap-mine",
        async (page) => {
          await bidWith(page, BID_PAGES.spendMine);
          await page.getByRole("button", { name: "Approve and carry on" }).waitFor();
        },
        [
          'button "Approve and carry on"',
          'button "Stop the bid"',
          ...steps("Documents", "Requirements", "Compliance"),
          ...bidLinks(false),
        ],
      ),
      bidState(
        "spend-cap-theirs",
        async (page) => {
          await bidWith(page, BID_PAGES.spendTheirs, { role: "proposal_writer" });
          await page.getByRole("heading", { name: "has the next move" }).waitFor();
        },
        [...steps("Documents", "Requirements", "Compliance"), ...bidLinks(false)],
        "cannot edit",
      ),
      bidState(
        "failed",
        async (page) => {
          await bidWith(page, BID_PAGES.failed);
          await page.getByText("Run failed").waitFor();
        },
        [
          'button "Start a new run"',
          'link "Check the documents"',
          ...steps("Documents", "Requirements"),
          ...bidLinks(false),
        ],
      ),
      bidState(
        "cancelled",
        async (page) => {
          await bidWith(page, BID_PAGES.cancelled);
          await page.getByRole("heading", { name: "This run was cancelled." }).waitFor();
        },
        [
          'button "Start a new run"',
          'link "Check the documents"',
          // Cancelled while compliance was being checked: no step is now, and
          // compliance has nothing to show yet.
          ...steps("Documents", "Requirements"),
          ...bidLinks(false),
        ],
      ),
      bidState(
        "stopped",
        async (page) => {
          await bidWith(page, BID_PAGES.stopped);
          await page
            .getByRole("heading", { name: "Vikram Menon stopped this bid at the pricing review." })
            .waitFor();
        },
        [
          'button "Start a new run"',
          ...steps("Documents", "Requirements", "Compliance", "Team", "Pricing"),
          ...bidLinks(true),
        ],
      ),
      // The same, to a role that may not read pricing: the reviewer's note is
      // said to be private, and the pricing step is not a link.
      bidState(
        "stopped-note-private",
        async (page) => {
          await bidWith(page, BID_PAGES.stopped, { role: "proposal_writer" });
          await page.getByText("The reason is private to the people who decide pricing.").waitFor();
        },
        [...steps("Documents", "Requirements", "Compliance", "Team"), ...bidLinks(true)],
        "cannot edit",
      ),
      bidState(
        "sent-back",
        async (page) => {
          await bidWith(page, BID_PAGES.sentBack);
          await page
            .getByRole("heading", {
              name: "Vikram Menon asked for changes at the compliance review.",
            })
            .waitFor();
        },
        ['button "Start a new run"', ...steps(...CHECKED_STEPS), ...bidLinks(true)],
      ),
      // The sign-off sent back to compliance, which TenderOS is doing again.
      bidState(
        "sign-off-redo",
        async (page) => {
          await bidWith(page, BID_PAGES.redo);
          await page.getByText("sent this bid back from the sign-off").waitFor();
        },
        ['button "Cancel this run"', ...steps(...EVERY_STEP), ...bidLinks(true)],
      ),
      // Signed off, and this person sends it in: no pack yet, one being made,
      // one that is ready, two that are not what was signed off, and one that
      // could not be made.
      bidState(
        "signed-off",
        async (page) => {
          await bidWith(page, BID_PAGES.signedOff);
          await page.getByText("Approved for submission").waitFor();
          await page.getByText("One zip: the proposal").waitFor();
        },
        [
          'button "Make the pack"',
          'button "Mark as submitted"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      bidState(
        "pack-being-made",
        async (page) => {
          // Its button is busy, so this does not wait for nothing to be.
          await showBid(page, BID_PAGES.packMaking);
          await page.getByText("You can leave this page.").waitFor();
          await page.getByText("Approved for submission").waitFor();
          await page.locator(".who-did-what li").first().waitFor();
        },
        [
          'button "Making the pack" [disabled]',
          'button "Mark as submitted"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      bidState(
        "pack-ready",
        async (page) => {
          await bidWith(page, BID_PAGES.packReady);
          await page.getByText("The pack is ready.").waitFor();
        },
        [
          'button "Download the pack"',
          'button "Mark as submitted"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      bidState(
        "pack-out-of-date",
        async (page) => {
          await bidWith(page, BID_PAGES.packOld);
          await page.getByText("so that one is out of date.").waitFor();
        },
        [
          'button "Make it again"',
          'button "Mark as submitted"',
          'button "Download the old one"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      bidState(
        "pack-changed-since",
        async (page) => {
          await bidWith(page, BID_PAGES.packChanged);
          await page.getByRole("heading", { name: "Against what was signed off" }).waitFor();
        },
        [
          'button "Download the pack"',
          'button "Mark as submitted"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      bidState(
        "pack-not-made",
        async (page) => {
          await bidWith(page, { ...BID_PAGES.signedOff, makes: "fails" });
          await page.getByRole("button", { name: "Make the pack" }).click();
          await page.getByText("The pack was not made.").waitFor();
        },
        [
          'button "Make the pack"',
          'button "Mark as submitted"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      bidState(
        "signed-off-others",
        async (page) => {
          await bidWith(page, BID_PAGES.signedOff, { role: "proposal_writer" });
          await page.getByRole("heading", { name: "This bid is signed off." }).waitFor();
        },
        ['link "Read the proposal"', ...steps(...NOT_PRICING), ...bidLinks(true)],
        "cannot edit",
      ),
      // How a bid ends: sent in, won, lost, stepped back from, and one that
      // was closed while its run still goes.
      bidState(
        "submitted",
        async (page) => {
          await bidWith(page, BID_PAGES.closed);
          await page.getByRole("heading", { name: "This bid is in, Asha." }).waitFor();
        },
        [
          'button "We won"',
          'button "We lost"',
          'button "Marked by mistake? Reopen it"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      bidState(
        "submitted-others",
        async (page) => {
          await bidWith(page, BID_PAGES.closed, { role: "proposal_writer" });
          await page.getByRole("heading", { name: "This bid is in, Asha." }).waitFor();
        },
        [...steps(...NOT_PRICING), ...bidLinks(true)],
        "cannot edit",
      ),
      bidState(
        "won",
        async (page) => {
          await bidWith(page, BID_PAGES.won);
          await page.getByRole("heading", { name: "Your team won this one." }).waitFor();
        },
        [
          'link "Read the proposal"',
          'button "Download the pack"',
          'button "Marked by mistake? Change it"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      bidState(
        "won-change-it",
        async (page) => {
          await bidWith(page, BID_PAGES.won);
          await page.getByRole("button", { name: "Marked by mistake? Change it" }).click();
          await page.getByRole("group", { name: "What should it say instead?" }).waitFor();
        },
        [
          'link "Read the proposal"',
          'button "Download the pack"',
          'button "Marked by mistake? Change it" [expanded]',
          'button "Leave it"',
          'button "Submitted, no answer yet"',
          'button "Lost"',
          'button "Open the bid again"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      bidState(
        "lost",
        async (page) => {
          await bidWith(page, BID_PAGES.lost);
          await page.getByRole("heading", { name: "Not this time, Asha." }).waitFor();
        },
        [
          'link "Read the proposal"',
          'link "See the answers"',
          'button "Marked by mistake? Change it"',
          ...steps(...EVERY_STEP),
          ...bidLinks(true),
        ],
      ),
      bidState(
        "withdrawn",
        async (page) => {
          await bidWith(page, BID_PAGES.withdrawn);
          await page.getByRole("heading", { name: "You stepped back from this one" }).waitFor();
        },
        [
          'button "Open the bid again"',
          'link "See the answers"',
          ...steps(...CHECKED_STEPS),
          ...bidLinks(true),
        ],
      ),
      bidState(
        "closed-run-going",
        async (page) => {
          await bidWith(page, BID_PAGES.closedRunGoing);
          await page.getByText("Its run is still open").waitFor();
        },
        [
          'button "We won"',
          'button "We lost"',
          'button "Marked by mistake? Reopen it"',
          'button "Cancel this run"',
          ...steps(...CHECKED_STEPS),
          ...bidLinks(true),
        ],
      ),
      bidState(
        "loading",
        async (page) => {
          await showBid(page, BID_PAGES.yours, { reads: "never" });
          await page.locator('main[aria-busy="true"]').waitFor();
        },
        [],
        "cannot edit",
      ),
      bidState(
        "not-opened",
        async (page) => {
          await showBid(page, BID_PAGES.yours, { reads: "fails" });
          await page.getByRole("heading", { name: "This bid could not be opened" }).waitFor();
        },
        ['button "Check again"'],
        "cannot edit",
      ),
    ],
    exceptions: [],
  },
  // A bid's details. As the Bid page, it opens on a bid that is not here; what
  // it does against the real api is in bid-ending.spec.ts.
  {
    id: "bid-edit",
    name: "Edit details",
    path: `${BID_PATH}/edit`,
    heading: "This bid is not here",
    skipLink: SKIP_LINK,
    signedInAs: "one organisation",
    states: [
      underBid("open", (page) => bidsOwnPage(page, "Edit details", BID_PAGES.theirs), editStops()),
      // A new deadline while two people have the sign-off open: the final
      // check has to run again.
      underBid(
        "date-changed",
        async (page) => {
          await bidsOwnPage(page, "Edit details", BID_PAGES.theirs);
          await page.getByLabel("Due date").fill("2027-01-15");
          await page.getByText("Seven days more.").waitFor();
          await page.getByRole("heading", { name: "The final check has to run again" }).waitFor();
        },
        // No link in the warning: leaving would lose the change.
        editStops(),
      ),
      underBid(
        "name-refused",
        async (page) => {
          await bidsOwnPage(page, "Edit details", BID_PAGES.theirs);
          await page.getByLabel("Bid name").fill("Signalling ".repeat(32));
          await page.getByRole("button", { name: "Save the change" }).click();
          await page.getByText("This is 351.").waitFor();
        },
        editStops({ name: " [invalid]" }),
      ),
      // Somebody else moved the deadline while this person was moving it.
      underBid(
        "changed-meanwhile",
        async (page) => {
          const made: MadeUpBidPage = structuredClone(BID_PAGES.theirs);
          await bidsOwnPage(page, "Edit details", made);
          await page.getByLabel("Due date").fill("2027-01-15");
          made.stored = {
            submission_due_at: "2027-01-12T15:00:00+05:30",
            submission_due_date: "2027-01-12",
          };
          await page.getByRole("button", { name: "Save the change" }).click();
          await page.getByText("Nothing is saved yet.").waitFor();
        },
        editStops({ more: ['button "Keep 12 Jan 2027"'] }),
      ),
      // The run reached the sign-off while the form was open, so the save would
      // do something that the form had not said.
      underBid(
        "moved-on",
        async (page) => {
          const made: MadeUpBidPage = structuredClone(BID_PAGES.yours);
          await bidsOwnPage(page, "Edit details", made);
          await page.getByLabel("Due date").fill("2027-01-15");
          made.bid.run = { ...BID_PAGES.theirs.bid.run };
          made.reviews = structuredClone(BID_PAGES.theirs.reviews);
          await page.getByRole("button", { name: "Save the change" }).click();
          await page
            .getByText("The bid moved on while you were here. Nothing is saved yet.")
            .waitFor();
        },
        editStops(),
      ),
      // As above, and somebody else moved the deadline as well.
      underBid(
        "moved-on-and-changed",
        async (page) => {
          const made: MadeUpBidPage = structuredClone(BID_PAGES.yours);
          await bidsOwnPage(page, "Edit details", made);
          await page.getByLabel("Due date").fill("2027-01-15");
          made.bid.run = { ...BID_PAGES.theirs.bid.run };
          made.reviews = structuredClone(BID_PAGES.theirs.reviews);
          made.stored = {
            submission_due_at: "2027-01-12T15:00:00+05:30",
            submission_due_date: "2027-01-12",
          };
          await page.getByRole("button", { name: "Save the change" }).click();
          await page.getByText("The bid has moved on too. Nothing is saved yet.").waitFor();
        },
        editStops({ more: ['button "Keep 12 Jan 2027"'] }),
      ),
      underBid(
        "withdraw-asked",
        async (page) => {
          await bidsOwnPage(page, "Edit details", BID_PAGES.yours);
          await page.getByRole("button", { name: "Withdraw the bid" }).click();
          await page.getByRole("group", { name: "Withdraw this bid?" }).waitFor();
        },
        [...editStops(), 'button "Keep going"', 'button "Withdraw it and cancel the run"'],
      ),
      // The run went on to the sign-off while the question was open.
      underBid(
        "withdraw-asked-again",
        async (page) => {
          const made: MadeUpBidPage = structuredClone(BID_PAGES.yours);
          await bidsOwnPage(page, "Edit details", made);
          await page.getByRole("button", { name: "Withdraw the bid" }).click();
          made.bid.run = { ...BID_PAGES.theirs.bid.run };
          made.reviews = structuredClone(BID_PAGES.theirs.reviews);
          await page.getByRole("button", { name: "Withdraw it and cancel the run" }).click();
          await page
            .getByRole("group", { name: "Withdraw this bid?" })
            .getByText("so this is a new question.")
            .waitFor();
        },
        [...editStops(), 'button "Keep going"', 'button "Withdraw it and cancel the run"'],
      ),
      // The run was cancelled and the status was not set: the question stays.
      underBid(
        "half-withdrawn",
        async (page) => {
          const made: MadeUpBidPage = structuredClone(BID_PAGES.yours);
          await bidsOwnPage(page, "Edit details", made, { status: "fails" });
          await page.getByRole("button", { name: "Withdraw the bid" }).click();
          await page.getByRole("button", { name: "Withdraw it and cancel the run" }).click();
          await page.getByText("The run is cancelled, but the bid is not withdrawn yet.").waitFor();
        },
        [...editStops(), 'button "Keep it open"', 'button "Withdraw it"'],
      ),
      underBid(
        "may-not-edit",
        async (page) => {
          await bidsOwnPage(page, "Edit details", BID_PAGES.theirs, { role: "approver" });
          await page.getByText("Only a bid manager or an admin can.").waitFor();
        },
        [],
      ),
    ],
    exceptions: [],
  },
  // Everything people and TenderOS did on a bid.
  {
    id: "bid-history",
    name: "Full history",
    path: `${BID_PATH}/history`,
    heading: "This bid is not here",
    skipLink: SKIP_LINK,
    signedInAs: "one organisation",
    states: [
      underBid("first-page", (page) => bidsOwnPage(page, "Who did what", BID_PAGES.closed), [
        'button "Show earlier"',
      ]),
      underBid(
        "last-page",
        async (page) => {
          await bidsOwnPage(page, "Who did what", BID_PAGES.closed);
          await page.getByRole("button", { name: "Show earlier" }).click();
          await page.getByText("created the bid").waitFor();
        },
        [],
      ),
      underBid(
        "not-read",
        async (page) => {
          await bidsOwnPage(page, "Who did what", BID_PAGES.closed, { reads: "history fails" });
          await page.getByText("This could not be read just now.").waitFor();
        },
        ['button "Check again"'],
      ),
    ],
    exceptions: [],
  },
  // A bid's documents, and what its tender asks the bidder to send. As the Bid
  // page, it opens on a bid that is not here; what it does against the real api
  // is in documents-page.spec.ts.
  {
    id: "documents",
    name: "Documents",
    path: `${BID_PATH}/documents`,
    heading: "This bid is not here",
    skipLink: SKIP_LINK,
    signedInAs: "one organisation",
    states: [
      // Three papers are missing, two are in hand and one is not needed.
      underBid("missing", (page) => documentsWith(page, DOCUMENTS_PAGES.missing), docsStops()),
      underBid(
        "unreadable",
        (page) => documentsWith(page, DOCUMENTS_PAGES.unreadable),
        docsStops({
          title: ['button "Replace the file"', 'button "Remove it"'],
          client: WITH_LATE,
        }),
      ),
      underBid(
        "remove-asked",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.unreadable);
          await page.getByRole("button", { name: "Remove it" }).click();
          await page.getByText("Nothing on the bid came from it.").waitFor();
        },
        docsStops({
          title: [
            'button "Replace the file"',
            'button "Remove it"',
            'button "Keep it"',
            'button "Remove it"',
          ],
          client: WITH_LATE,
        }),
      ),
      // A corrigendum that came in after the run had started, and the run is over.
      underBid(
        "late",
        (page) => documentsWith(page, DOCUMENTS_PAGES.late),
        docsStops({
          title: ['link "Start a new run on the bid\'s page"', 'button "Open the corrigendum"'],
          client: WITH_LATE,
        }),
      ),
      underBid(
        "two-late",
        (page) => documentsWith(page, DOCUMENTS_PAGES.twoLate),
        docsStops({
          title: ['link "Start a new run on the bid\'s page"'],
          client: fileStops("Corrigendum_2.pdf", "Integrity_pact.pdf", ...CLIENT_FILES),
        }),
      ),
      underBid(
        "late-at-a-review",
        (page) => documentsWith(page, DOCUMENTS_PAGES.lateAtReview),
        docsStops({
          title: ['link "See the review"', 'button "Open the corrigendum"'],
          client: WITH_LATE,
        }),
      ),
      underBid(
        "no-text",
        (page) => documentsWith(page, DOCUMENTS_PAGES.noText),
        docsStops({
          title: ['button "Replace the file"', 'button "Say what it is"'],
          client: WITH_LATE,
        }),
      ),
      underBid(
        "partly-read",
        (page) => documentsWith(page, DOCUMENTS_PAGES.partlyRead),
        docsStops({
          title: ['link "Start a new run on the bid\'s page"', 'button "Open the corrigendum"'],
          client: WITH_LATE,
        }),
      ),
      // What Change offers, for a file with an older version.
      underBid(
        "change-open",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.missing);
          await changeFile(page, "Annexure_A_technical.pdf");
        },
        docsStops({
          client: [
            ...fileStops(LOOK_TENDER),
            'button "Annexure_A_technical.pdf"',
            'button "Close Annexure_A_technical.pdf" [expanded]',
            'button "Replace it"',
            'button "Remove it"',
            'button "Say what it is"',
            'button "Open version 1"',
            ...fileStops("Annexure_B_forms.docx", "Corrigendum_1.pdf"),
          ],
        }),
      ),
      underBid(
        "replace-asked",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.missing);
          const choosing = page.waitForEvent("filechooser");
          await changeFile(page, LOOK_TENDER, "Replace it");
          await (await choosing).setFiles(smallPdf("Tender_KMRC_ST_2026_14_revised.pdf"));
          await page.getByText("The 23 requirements TenderOS took from it").waitFor();
        },
        docsStops({
          client: [
            `button "${LOOK_TENDER}"`,
            `button "Close ${LOOK_TENDER}" [expanded]`,
            'button "Keep the old file"',
            'button "Replace it"',
            ...fileStops(...CLIENT_FILES.slice(1)),
          ],
        }),
      ),
      // An Excel file for one of ours that everyone can open: are they our prices?
      underBid(
        "replace-prices-asked",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.openWorkbook);
          await replaceWithWorkbook(page, "Rates_2026.xlsx", "Rates_2026_final.xlsx");
        },
        docsStops({
          ours: [
            ...fileStops(OUR_FILES[0]),
            'button "Rates_2026.xlsx"',
            'button "Close Rates_2026.xlsx" [expanded]',
            'button "Yes. Only pricing roles can open it."',
            'button "No. Everyone in Konark Infra Systems can open it."',
            'button "Keep the old file"',
            ...fileStops(...OUR_FILES.slice(1)),
          ],
        }),
      ),
      // The same for one of the client's, asked of a person who will not be able
      // to open it.
      underBid(
        "client-prices-asked",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.missing, { role: "proposal_writer" });
          await replaceWithWorkbook(page, "Annexure_B_forms.docx", "Annexure_B_prices.xlsx");
          await page.getByText("You will not be able to open it").waitFor();
        },
        docsStops({
          client: [
            ...fileStops(...CLIENT_FILES.slice(0, 2)),
            'button "Annexure_B_forms.docx"',
            'button "Close Annexure_B_forms.docx" [expanded]',
            'button "Yes. Add it under What is ours. Only pricing roles can open it."',
            'button "No. It is the client\'s newer version."',
            'button "Keep the old file"',
            ...fileStops(CLIENT_FILES[3]),
          ],
          ours: fileStops(...OUR_FILES.slice(1)),
        }),
      ),
      underBid(
        "in-use",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.inUse);
          await changeFile(page, LOOK_TENDER, "Remove it");
          const question = page.getByRole("group", { name: `Remove ${LOOK_TENDER}?` });
          await question.getByRole("button", { name: "Remove it" }).click();
          await page.getByRole("heading", { name: "This file has to stay." }).waitFor();
        },
        docsStops({
          client: [
            `button "${LOOK_TENDER}"`,
            `button "Close ${LOOK_TENDER}" [expanded]`,
            'button "Leave it"',
            'button "Replace it"',
            ...fileStops(...CLIENT_FILES.slice(1)),
          ],
        }),
      ),
      // One of the client's files said to be ours: who can open it then, and
      // what becomes of its requirements. The ten kinds are one Tab stop.
      underBid(
        "kind-asked",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.missing);
          await changeFile(page, "Annexure_A_technical.pdf", "Say what it is");
          await page.getByRole("radio", { name: "Another document of ours" }).check();
          await page.getByText("The nine requirements TenderOS took from it").waitFor();
        },
        docsStops({
          client: [
            ...fileStops(LOOK_TENDER),
            'button "Annexure_A_technical.pdf"',
            'button "Close Annexure_A_technical.pdf" [expanded]',
            'radio "Another document of ours" [checked]',
            'button "Save"',
            'button "Leave it as it was"',
            ...fileStops("Annexure_B_forms.docx", "Corrigendum_1.pdf"),
          ],
        }),
      ),
      // Nothing is chosen for a paper that is missing.
      underBid(
        "which-file",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.missing);
          await page.getByRole("button", { name: "Go through them" }).click();
          await whichFile(page, GUARANTEE).waitFor();
        },
        docsStops({
          papers: [
            asksStop(14),
            // The one that no other paper has comes first.
            'radio "Bid_forms_signed.pdf"',
            'button "It is in hand"',
            'button "Not yet"',
            ...TWO_MISSING,
            ...PAPERS_AFTER,
          ],
        }),
      ),
      underBid(
        "prices-asked",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.missing);
          await giveWorkbook(page, "Rates_2026.xlsx");
        },
        docsStops({
          papers: [
            asksStop(14),
            'button "Yes. Only pricing roles can open it."',
            'button "No. Everyone in Konark Infra Systems can open it."',
            'button "Do not add it"',
            ...TWO_MISSING,
            ...PAPERS_AFTER,
          ],
        }),
      ),
      // It was on the bid already, and everyone can open it.
      underBid(
        "keep-to-pricing",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.openWorkbook, { sends: "Rates_2026.xlsx" });
          await giveWorkbook(page, "Rates_2026.xlsx");
          await page.getByRole("button", { name: "Yes. Only pricing roles" }).click();
          await page.getByRole("button", { name: "Keep it to the pricing roles" }).waitFor();
        },
        docsStops({
          ours: fileStops(OUR_FILES[0], "Rates_2026.xlsx", ...OUR_FILES.slice(1)),
          papers: [
            asksStop(14),
            'radio "Rates_2026.xlsx" [checked]',
            'button "Keep it to the pricing roles"',
            'button "It is in hand"',
            'button "Not yet"',
            ...TWO_MISSING,
            ...PAPERS_AFTER,
          ],
        }),
      ),
      // The same file given again to our list: its row says who can open it, and
      // has the button. This person cannot open prices, and is told so.
      underBid(
        "offer-in-row",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.openWorkbook, {
            role: "proposal_writer",
            sends: "Rates_2026.xlsx",
          });
          await page
            .getByRole("region", { name: "What is ours" })
            .locator('input[type="file"]')
            .setInputFiles(smallWorkbook("Rates_2026.xlsx"));
          // Exactly: what is read out has these words too, after others.
          await page
            .getByText("Everyone in Konark Infra Systems can open this file.", { exact: true })
            .waitFor();
        },
        docsStops({
          ours: [
            'button "Rates_2026.xlsx"',
            'button "Keep it to the pricing roles"',
            'button "Change Rates_2026.xlsx"',
            ...fileStops(...OUR_FILES.slice(1)),
            'button "Dismiss Rates_2026.xlsx"',
          ],
        }),
      ),
      underBid(
        "untick",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.missing);
          await page.getByRole("button", { name: changeStop(ATTORNEY).slice(8, -1) }).click();
          await page.getByRole("radio", { name: "It is still missing" }).check();
          await page.getByText("It blocks the sign-off again.").waitFor();
        },
        docsStops({
          papers: [
            ...paperStops(14, GUARANTEE),
            ...TWO_MISSING,
            'button "Power_of_attorney.pdf"',
            'radio "It is still missing" [checked]',
            'button "Save"',
            'button "Leave it as it was"',
            changeStop(ACCOUNTS),
            changeStop(MSME),
          ],
        }),
      ),
      // Its file has a newer version, which is chosen as the question opens.
      underBid(
        "replaced",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.replaced);
          await page.getByRole("button", { name: "Choose its file", exact: true }).click();
          await page.getByText("The new version, added today").waitFor();
        },
        docsStops({
          title: ['button "Choose its file"'],
          ours: fileStops(...OUR_FILES.slice(0, 2), "Power_of_attorney_stamped.pdf"),
          papers: [
            'radio "Power_of_attorney_stamped.pdf The new version, added today" [checked]',
            'button "It is in hand"',
            'button "Leave it as it was"',
            changeStop(GUARANTEE),
            'button "Bid_forms_signed.pdf"',
            changeStop(SIGNED_FORMS),
            changeStop(INCORPORATION),
            changeStop(ACCOUNTS),
            changeStop(MSME),
          ],
        }),
      ),
      underBid(
        "all-in-hand",
        (page) => documentsWith(page, DOCUMENTS_PAGES.allInHand),
        docsStops({
          title: [],
          papers: [
            changeStop(GUARANTEE),
            'button "Bid_forms_signed.pdf"',
            changeStop(SIGNED_FORMS),
            changeStop(INCORPORATION),
            ...PAPERS_AFTER,
          ],
        }),
      ),
      underBid(
        "optional-missing",
        (page) => documentsWith(page, DOCUMENTS_PAGES.optionalMissing),
        docsStops({
          title: [],
          papers: [
            changeStop(GUARANTEE),
            'button "Bid_forms_signed.pdf"',
            changeStop(SIGNED_FORMS),
            changeStop(INCORPORATION),
            ...ATTORNEY_STOPS,
            changeStop(ACCOUNTS),
            ...paperStops(18, MSME),
          ],
        }),
      ),
      underBid("empty", (page) => documentsWith(page, DOCUMENTS_PAGES.empty), [
        'button "browse"',
        BROWSE,
      ]),
      // One being sent at a slow upload speed, and one waiting.
      underBid(
        "sending",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.empty);
          await slowUploads(page, 64 * 1024);
          await page
            .getByRole("region", { name: "What the client sent" })
            .locator('input[type="file"]')
            .setInputFiles([
              smallPdf("Annexure_A_technical.pdf", 19_084_083),
              smallPdf("Corrigendum_1.pdf"),
            ]);
          await page.getByText(/^[1-9]\d?% of 18\.2 MB$/).waitFor({ timeout: 30_000 });
        },
        [BROWSE, BROWSE],
      ),
      // Not taken: the api did not answer, and the bid's files do not have it.
      underBid(
        "not-added",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.missing);
          await answerSends(page, 503, "SERVICE_UNAVAILABLE");
          await page
            .getByRole("region", { name: "What is ours" })
            .locator('input[type="file"]')
            .setInputFiles(smallPdf("GST_certificate.pdf"));
          await page.getByRole("button", { name: "Try again" }).waitFor({ timeout: 30_000 });
        },
        docsStops({
          ours: [
            ...fileStops(...OUR_FILES),
            'button "Try again"',
            'button "Dismiss GST_certificate.pdf"',
          ],
        }),
      ),
      // One of the client's files given to our list.
      underBid(
        "already-there",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.missing, { sends: "Corrigendum_1.pdf" });
          await page
            .getByRole("region", { name: "What is ours" })
            .locator('input[type="file"]')
            .setInputFiles(smallPdf("Corrigendum_1.pdf"));
          await page.getByText("Already on this bid, under What the client sent").waitFor();
        },
        docsStops({
          ours: [...fileStops(...OUR_FILES), 'button "Dismiss Corrigendum_1.pdf"'],
        }),
      ),
      // Files held over the window: neither place has a button then.
      underBid(
        "dragging",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.missing);
          await dragFilesOver(page, 2);
          await page.getByText("Drop here if it is ours.").waitFor();
        },
        docsStops({ browse: [] }),
      ),
      underBid(
        "before-the-run",
        (page) => documentsWith(page, DOCUMENTS_PAGES.beforeRun),
        docsStops({ title: ['link "Go to the bid and start"'], papers: [] }),
      ),
      underBid(
        "run-reading",
        (page) => documentsWith(page, DOCUMENTS_PAGES.runReading),
        docsStops({ title: [], papers: [] }),
      ),
      underBid(
        "signed-off",
        (page) => documentsWith(page, DOCUMENTS_PAGES.signedOff),
        docsStops({
          title: ['link "Start a new run on the bid\'s page"', 'button "Open the corrigendum"'],
          client: WITH_LATE,
        }),
      ),
      // Files can still be added; the list can be read and not ticked.
      underBid(
        "closed",
        (page) => documentsWith(page, DOCUMENTS_PAGES.closed),
        docsStops({
          title: [],
          client: WITH_LATE,
          papers: [asksStop(14), asksStop(31), asksStop(12), ATTORNEY_STOPS[0]],
        }),
      ),
      // A role that only reads, and does not see pricing.
      underBid(
        "reads-only",
        async (page) => {
          await documentsWith(page, DOCUMENTS_PAGES.missing, { role: "talent_reviewer" });
          await page.getByText("can tick them off.").waitFor();
        },
        docsStops({
          title: [],
          client: CLIENT_FILES.map((name) => `button "${name}"`),
          ours: OUR_FILES.slice(1).map((name) => `button "${name}"`),
          papers: [asksStop(14), asksStop(31), asksStop(12), ATTORNEY_STOPS[0]],
          browse: [],
        }),
      ),
      // One that adds files and ticks, and does not see pricing either.
      underBid(
        "locked-to-some",
        (page) => documentsWith(page, DOCUMENTS_PAGES.missing, { role: "proposal_writer" }),
        docsStops({ ours: fileStops(...OUR_FILES.slice(1)) }),
      ),
      underBid(
        "list-not-read",
        (page) => documentsWith(page, DOCUMENTS_PAGES.missing, { list: "fails" }),
        docsStops({ title: ['button "Check again"'], papers: ['button "Check again"'] }),
      ),
      // 60 files, and names as long as people give them.
      underBid(
        "sixty-files",
        (page) => documentsWith(page, DOCUMENTS_PAGES.sixtyFiles),
        docsStops({
          client: DOCUMENTS_PAGES.sixtyFiles.files
            .filter(isClients)
            .flatMap(({ name }) => fileStops(name)),
          ours: DOCUMENTS_PAGES.sixtyFiles.files
            .filter((one) => !isClients(one))
            .flatMap(({ name }) => fileStops(name)),
          papers: DOCUMENTS_PAGES.sixtyFiles.papers.flatMap((paper) =>
            paper.file === undefined
              ? [asksStop(paper.asked[1], paper.asked[0]), `button "We have it: ${paper.name}"`]
              : [`button "${paper.file}"`, changeStop(paper.name)],
          ),
        }),
      ),
    ],
    exceptions: [],
  },
  // What the tender asks of the bidder, and the review that confirms it. As the
  // Bid page, it opens on a bid that is not here; what it does against the real
  // api is in the specs that take a bid through its reviews.
  {
    id: "requirements",
    name: "Requirements",
    path: `${BID_PATH}/requirements`,
    heading: "This bid is not here",
    skipLink: SKIP_LINK,
    signedInAs: "one organisation",
    states: [
      requirementsState(
        "needs-a-look",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.needsALook)),
        LOOKING,
      ),
      requirementsState(
        "correcting",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.needsALook);
          await correctIt(page);
        },
        { ...LOOKING, buttons: FORM_STOPS, under: false },
      ),
      requirementsState(
        "may-be-optional",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.needsALook);
          await openRequirement(page, "COM-002");
        },
        {
          ...LOOKING,
          row: HELD_PRICES,
          buttons: ['button "Make it optional"', 'button "It is mandatory"', CHANGE],
          paper: openAt(3),
        },
      ),
      requirementsState(
        "nothing-left",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.nothingLeft)),
        { ...CALM, bar: BAR_STOPS },
      ),
      // Somebody has looked at every one, so only the review needs a yes.
      requirementsState(
        "all-looked-at",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.allLookedAt)),
        {
          ...CALM,
          row: {
            ...FIRST_ROW,
            at: `${FIRST_ROW.at} · Mandatory`,
            state: "Confirmed by you",
            did: true,
          },
          buttons: SETTLED_STOPS,
          bar: BAR_STOPS,
        },
      ),
      // Both settled in this visit: they stay where they were.
      requirementsState(
        "settled",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.needsALook);
          const settled = page.getByRole("heading", { name: "You settled these" });
          await pressUntil(
            page,
            "It is right as it is",
            page.getByRole("button", { name: "It is mandatory" }),
          );
          await pressUntil(page, "It is mandatory", settled);
        },
        {
          ...LOOKING,
          chips: [38, 0, 24, 14],
          row: {
            ...HELD_PRICES,
            at: `${HELD_PRICES.at} · Mandatory`,
            state: "Confirmed by you",
            did: true,
          },
          buttons: SETTLED_STOPS,
          paper: openAt(3),
        },
      ),
      requirementsState(
        "finish-asked",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.nothingLeft);
          await pressIn(page, "Finish review");
          await page.getByText("Finish the requirements review?").waitFor();
        },
        { ...CALM, bar: ['button "Not yet"', 'button "Finish and move on"'] },
      ),
      requirementsState(
        "finish-asked-with-two-left",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.needsALook);
          await pressIn(page, "Finish review");
          await page.getByText("They are taken as they stand.").waitFor();
        },
        { ...LOOKING, bar: ['button "Not yet"', 'button "Finish and move on"'] },
      ),
      requirementsState(
        "send-back-asked",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.needsALook);
          await askToSendBack(
            page,
            "The general conditions, p. 25 to 127, have rules on subcontracting and labour welfare. None of them are here.",
          );
        },
        { ...LOOKING, bar: SEND_BACK_STOPS },
      ),
      requirementsState(
        "stop-asked",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.needsALook);
          await pressIn(page, "Stop the bid");
          await page.getByText("Stop this bid?").waitFor();
        },
        { ...LOOKING, bar: ['button "Keep working"', 'button "Stop the bid"'] },
      ),
      requirementsState(
        "no-send-backs-left",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.noSendBacksLeft)),
        { ...LOOKING, bar: [BAR_STOPS[0], BAR_STOPS[2]] },
      ),
      requirementsState(
        "finished",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.finished)),
        { ...CALM, title: [BACK_HOME] },
      ),
      requirementsState(
        "finished-with-two-left",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.finishedWithTwoLeft)),
        { ...LOOKING, title: [BACK_HOME], bar: null },
      ),
      requirementsState(
        "sent-back",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.sentBack)),
        READ_ONLY,
      ),
      requirementsState(
        "opened-again",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.openedAgain)),
        {
          ...LOOKING,
          chips: [38, 1, 24, 14],
          row: HELD_PRICES,
          buttons: ['button "Make it optional"', 'button "It is mandatory"', CHANGE],
          paper: openAt(3),
        },
      ),
      requirementsState(
        "stopped-with-two-left",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.stoppedWithTwoLeft)),
        { ...LOOKING, title: ['link "Start again from the bid\'s page"'], bar: null },
      ),
      // A colleague finished it while this person was writing a note to send
      // it back.
      requirementsState(
        "finished-by-a-colleague",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.nothingLeft, {
            first: colleagueFinishes,
          });
          await askToSendBack(page, "The general conditions are missing from the list.");
          await pressUntil(page, "Send back", page.getByText("Your note was not sent:"));
        },
        { ...CALM, title: [BACK_HOME] },
      ),
      requirementsState(
        "file-replaced",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.fileReplaced)),
        {
          chips: [38, 23, 24, 14],
          again: true,
          row: ROUTE_KM,
          buttons: ['button "It still holds"', CHANGE, SET_ASIDE],
          paper: ['button "Open p. 4 of the old version"', 'button "Open the new version"'],
        },
      ),
      requirementsState(
        "file-replaced-run-over",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.fileReplacedRunOver)),
        {
          title: ['link "Start a new run on the bid\'s page"'],
          chips: [38, 23, 24, 14],
          again: true,
          row: ROUTE_KM,
          buttons: ['button "It still holds"', CHANGE, SET_ASIDE],
          paper: ['button "Open p. 4 of the old version"', 'button "Open the new version"'],
        },
      ),
      requirementsState(
        "file-not-read-any-more",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.notASource)),
        {
          chips: [38, 1, 24, 14],
          again: true,
          row: { ...PROJECT_MANAGER, state: "Look again" },
          buttons: ['button "It still holds"', CHANGE, SET_ASIDE],
          paper: openAt(38),
        },
      ),
      requirementsState(
        "text-gone",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.textGone)),
        {
          chips: [38, 1, 24, 14],
          again: true,
          row: { ...PROJECT_MANAGER, state: "Look again" },
          buttons: ['button "It still holds"', CHANGE, SET_ASIDE],
          paper: openAt(38),
        },
      ),
      requirementsState(
        "one-set-aside",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.oneSetAside)),
        { ...LOOKING, chips: [37, 2, 24, 13, 1] },
      ),
      requirementsState(
        "set-aside-just-now",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.needsALook);
          await pressUntil(
            page,
            "Set it aside",
            page.getByRole("button", { name: "Bring it back" }),
          );
        },
        {
          ...LOOKING,
          chips: [37, 1, 23, 14, 1],
          row: { ...THREE_WORKS, state: "Set aside", pill: false },
          buttons: ['button "Bring it back"'],
        },
      ),
      requirementsState(
        "all-set-aside",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.allSetAside)),
        {
          chips: [0, 0, 0, 0, 3],
          row: { ...FIRST_ROW, state: "Set aside" },
          buttons: ['button "Bring it back"'],
          paper: openAt(9),
          bar: BAR_STOPS,
          // All three came from the tender, up to p. 12.
          missed: [
            ...openRuns(13),
            'button "Open the file, Annexure_A_technical.pdf"',
            'button "Download the file, Annexure_B_forms.docx"',
            'button "Open the file, Corrigendum_1.pdf"',
          ],
        },
      ),
      requirementsState(
        "not-checked",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.notChecked)),
        {
          chips: [38, 1, 24, 14],
          row: PROJECT_MANAGER,
          buttons: [IS_RIGHT, CHECK_IT, CHANGE, SET_ASIDE],
          paper: openAt(38),
          bar: BAR_STOPS,
        },
      ),
      requirementsState(
        "checking",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.checking);
          await page.getByText("TenderOS is checking it against its page.").waitFor();
        },
        {
          chips: [38, 1, 24, 14],
          row: { ...PROJECT_MANAGER, state: "Checking" },
          paper: openAt(38),
          bar: BAR_STOPS,
        },
      ),
      requirementsState(
        "check-waiting",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.checkWaiting);
          await page.getByText("This check is waiting its turn.").waitFor();
        },
        {
          chips: [38, 1, 24, 14],
          row: { ...PROJECT_MANAGER, state: "Checking" },
          paper: openAt(38),
          bar: BAR_STOPS,
        },
      ),
      requirementsState(
        "check-failed",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.notChecked, { checks: "failed" });
          await pressUntil(
            page,
            "Check it again",
            page.getByText("The check took too long").first(),
          );
        },
        {
          chips: [38, 1, 24, 14],
          row: PROJECT_MANAGER,
          buttons: [IS_RIGHT, CHECK_IT, CHANGE, SET_ASIDE],
          paper: openAt(38),
          bar: BAR_STOPS,
        },
      ),
      // The review was finished on 19 Dec, and one is being changed now.
      requirementsState(
        "later-step",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.laterStep)),
        { ...CALM, title: ['link "Go to compliance"'] },
      ),
      requirementsState(
        "answer-asked-again",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.laterStep);
          await openRequirement(page, "ELIG-002");
          await pressIn(page, "Change it");
          await page
            .getByLabel("What you have to meet")
            .fill(
              "The bidder must have an average annual turnover of at least ₹48 crore over the last three financial years, certified by a chartered accountant.",
            );
          await page.getByText("Its compliance answer is asked again.").waitFor();
        },
        {
          ...CALM,
          title: ['link "Go to compliance"'],
          row: {
            words:
              "The bidder must have an average annual turnover of at least ₹48 crore over the last three financial years.",
            at: "p. 11 · ELIG-002",
            state: "Mandatory",
          },
          buttons: FORM_STOPS,
          paper: openAt(11),
        },
      ),
      requirementsState(
        "save-refused",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.needsALook, { saves: "fails" });
          await correctIt(page);
          await page
            .getByLabel("What you have to meet")
            .fill(
              "The bidder must have completed at least two similar works in the last seven years.",
            );
          await pressIn(page, "Save");
          await page.getByText("TenderOS could not save it.").waitFor();
        },
        { ...LOOKING, buttons: FORM_STOPS, under: false },
      ),
      // Vikram Menon saved other words a minute before this press.
      requirementsState(
        "changed-by-a-colleague",
        async (page) => {
          const made = await requirementsWith(page, REQUIREMENTS_PAGES.needsALook);
          await correctIt(page);
          await page
            .getByLabel("What you have to meet")
            .fill(
              "The bidder must have completed at least two similar works in the last seven years.",
            );
          colleagueChanges(
            made,
            "EXP-002",
            "The bidder must have completed two similar works in the seven years ending 30 November 2026.",
          );
          // Later than the page's own reading of it can stand for.
          await page.clock.setFixedTime(new Date(LOOK_DAY.getTime() + 60_000));
          await pressIn(page, "Save");
          await page.getByText("changed this while you were writing.").waitFor();
        },
        {
          ...LOOKING,
          chips: [38, 1, 24, 14],
          row: {
            words:
              "The bidder must have completed two similar works in the seven years ending 30 November 2026.",
            at: "p. 17 · EXP-002 · Mandatory",
            state: "Changed by Vikram Menon",
            did: true,
          },
          buttons: [...FORM_FIELDS, 'button "Keep mine and save"', 'button "Use theirs"'],
          under: false,
        },
      ),
      // One made into two, and two into one. What a double click does there is
      // requirements-page.spec.ts's.
      requirementsState("splitting", splitIt, {
        ...CALM,
        row: BID_SECURITY,
        buttons: [
          'textbox "First part"',
          'textbox "Second part"',
          'button "Split it"',
          'button "Add a part"',
          'button "Keep it as one"',
        ],
        paper: openAt(14),
        bar: BAR_STOPS,
        under: false,
      }),
      // One part cut down, one that still says all of it and one that is empty.
      requirementsState(
        "splitting-in-three-refused",
        async (page) => {
          await splitIt(page);
          await page.getByLabel("Second part").fill(BID_SECURITY.words);
          const third = page.getByLabel("Third part", { exact: true });
          await pressUntil(page, "Add a part", third);
          await third.fill("");
          await pressUntil(page, "Split it", page.getByText("Write what this part asks for."));
        },
        {
          ...CALM,
          row: BID_SECURITY,
          buttons: [
            'textbox "First part"',
            'textbox "Second part" [invalid]',
            'textbox "Third part" [invalid]',
            'button "Take it away, the third part"',
            'button "Split it"',
            'button "Add a part"',
            'button "Keep it as one"',
          ],
          paper: openAt(14),
          bar: BAR_STOPS,
          under: false,
        },
      ),
      requirementsState(
        "split",
        async (page) => {
          await splitIt(page);
          await pressUntil(page, "Split it", page.getByText("Split by you today."));
        },
        {
          ...CALM,
          chips: [39, 0, 25, 14],
          row: {
            words: ITS_AMOUNT,
            at: `${BID_SECURITY.at} · Mandatory`,
            state: "Split by you",
            did: true,
          },
          buttons: SETTLED_STOPS,
          paper: openAt(14),
          bar: BAR_STOPS,
        },
      ),
      // As it opens: none is chosen.
      requirementsState("joining", (page) => joinIt(page, REQUIREMENTS_PAGES.nothingLeft), {
        ...CALM,
        row: AVERAGE_TURNOVER,
        buttons: joinStops(`${FIRST_ROW.words} ${FIRST_ROW.at}"`),
        paper: openAt(11),
        bar: BAR_STOPS,
        under: false,
      }),
      // One of another group is chosen, and it is optional where this is not.
      requirementsState(
        "joining-find-another",
        async (page) => {
          await joinIt(page, REQUIREMENTS_PAGES.nothingLeft);
          await page.getByLabel("Find another").fill("bidder");
          await page.getByText("more match").waitFor();
          await page.getByLabel("Find another").fill("COM-003");
          await joinWith(page, "COM-003", "The bidder must have an average turnover of ₹48 crore.");
          await page.getByLabel("Find another").fill("bidder");
          await page.getByText("more match").waitFor();
        },
        {
          ...CALM,
          row: AVERAGE_TURNOVER,
          buttons: joinStops(
            'The bidder may propose payment milestones within the stages given. Annexure A, p. 44 · COM-003" [checked]',
            `textbox "${JOIN_THE_TWO}"`,
          ),
          paper: openAt(11),
          bar: BAR_STOPS,
          under: false,
        },
      ),
      // The two have different compliance answers, so the api does not join them.
      requirementsState(
        "join-refused",
        async (page) => {
          await joinIt(page, REQUIREMENTS_PAGES.laterStep, {
            differing: {
              "ELIG-002": "fully_compliant, decided by reviewer, approved",
              "ELIG-003": "non_compliant, decided by analysis, not approved",
            },
          });
          await joinWith(
            page,
            "ELIG-003",
            "The bidder must have an average annual turnover of ₹48 crore and a positive net worth.",
          );
          await pressUntil(
            page,
            "Join them",
            page.getByText("Their compliance answers differ,").first(),
          );
        },
        {
          ...CALM,
          title: ['link "Go to compliance"'],
          row: AVERAGE_TURNOVER,
          buttons: joinStops(
            'The bidder must have a positive net worth in the last audited balance sheet. p. 12 · ELIG-003" [checked]',
            `textbox "${JOIN_THE_TWO}"`,
            // In what it says: the page where they can be made the same.
            'link "Go to compliance"',
          ),
          paper: openAt(11),
        },
      ),
      requirementsState(
        "no-compliance-answer",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.noAnswer);
          await openRequirement(page, "SUB-002");
        },
        {
          ...CALM,
          title: ['link "Go to compliance"'],
          row: {
            words: "The bid must be submitted by 15 January 2027, 15:00.",
            at: "Corrigendum 1, p. 1 · SUB-002 · Mandatory",
            state: "No compliance answer",
            pill: true,
          },
          buttons: ['button "Check its compliance"', ...SETTLED_STOPS],
          paper: openAt(1),
        },
      ),
      requirementsState(
        "reading",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.reading)),
        {},
      ),
      requirementsState(
        "reading-with-an-older-list",
        async (page) =>
          void (await requirementsWith(page, REQUIREMENTS_PAGES.readingOverAnOlderList)),
        READ_ONLY,
      ),
      requirementsState(
        "before-the-run",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.beforeRun)),
        { title: ['link "Go to the bid and start"'] },
      ),
      requirementsState(
        "run-failed",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.runFailed)),
        { title: [TO_THE_BID] },
      ),
      requirementsState(
        "run-failed-with-an-older-list",
        async (page) =>
          void (await requirementsWith(page, REQUIREMENTS_PAGES.runFailedOverAnOlderList)),
        { ...LOOKING, title: [TO_THE_BID], bar: null },
      ),
      requirementsState(
        "run-ended-after-the-review",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.runEndedAfterwards)),
        { ...CALM, title: [TO_THE_BID] },
      ),
      // A role that only reads.
      requirementsState(
        "limited",
        async (page) =>
          void (await requirementsWith(page, REQUIREMENTS_PAGES.limited, {
            role: "commercial_reviewer",
          })),
        { ...LOOKING, buttons: [], bar: [] },
      ),
      requirementsState(
        "text-withheld",
        async (page) =>
          void (await requirementsWith(page, REQUIREMENTS_PAGES.withheld, {
            role: "talent_reviewer",
          })),
        {
          chips: [38, 1, 24, 14],
          row: {
            words: "Prices must be quoted in Indian Rupees with GST shown separately.",
            at: "Price_schedule.xlsx, sheet Summary · COM-001",
            state: "Does not match",
            pill: true,
          },
          bar: [],
          // It is the one that p. 24 gave.
          missed: openRuns(18, 141),
          under: true,
        },
      ),
      requirementsState(
        "three-places",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.twoPlaces)),
        {
          chips: [38, 1, 24, 14],
          row: {
            ...FIRST_ROW,
            at: "p. 9 and two more · ELIG-001",
            state: "Does not match",
            pill: true,
          },
          buttons: [CORRECT, IS_RIGHT, CHECK_IT, SET_ASIDE],
          paper: ['button "p. 41"', 'button "Corrigendum 1, p. 2"', ...openAt(9)],
          bar: BAR_STOPS,
          missed: openRuns(42, 141),
        },
      ),
      requirementsState(
        "no-line-found",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.noLine)),
        {
          ...LOOKING,
          chips: [38, 1, 24, 14],
          row: {
            words: "The system must be available at least 99.98% of the time in each quarter.",
            at: "Annexure A, p. 9 · TECH-002",
            state: "Does not match",
            pill: true,
          },
          paper: openAt(9),
        },
      ),
      // On paper in both themes, so its button is too.
      requirementsState(
        "page-not-read",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.needsALook, { paper: () => "fails" });
          await page.getByText("The page could not be read.").waitFor();
        },
        { ...LOOKING, paper: ['button "Try again"'] },
      ),
      requirementsState(
        "word-file",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.wordFile)),
        {
          chips: [38, 1, 24, 14],
          row: {
            words:
              "Every form in Annexure B must be signed and stamped by the authorised signatory.",
            at: "Annexure B, Form 2 › Declaration · SUB-001",
            state: "Not checked",
            pill: true,
          },
          buttons: [IS_RIGHT, CHECK_IT, CHANGE, SET_ASIDE],
          paper: ['button "Download the document"'],
          bar: BAR_STOPS,
        },
      ),
      requirementsState(
        "nothing-found",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.nothingFound)),
        {
          bar: BAR_STOPS,
          missed: [
            `button "Open the file, ${TENDER_FILE}"`,
            'button "Open the file, Annexure_A_technical.pdf"',
            'button "Download the file, Annexure_B_forms.docx"',
            'button "Open the file, Corrigendum_1.pdf"',
          ],
        },
      ),
      // The sign-off sent the bid back here, and then it was finished again.
      requirementsState(
        "back-from-the-sign-off",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.backFromSignOff)),
        { ...LOOKING, chips: [38, 1, 24, 14] },
      ),
      requirementsState(
        "finished-again-after-the-sign-off",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.redo)),
        { ...CALM, title: [BACK_HOME] },
      ),
      requirementsState(
        "signed-off",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.signedOff)),
        READ_ONLY,
      ),
      requirementsState(
        "closed",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.closed)),
        READ_ONLY,
      ),
      // A list of 70, which has a search. What a letter does to the place of the
      // page is requirements-find.spec.ts's.
      requirementsState(
        "searching",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.long);
          await findRequirement(page, "turnover", "6 of 70 say “turnover”.");
          await openRequirement(page, "ELIG-002");
        },
        {
          ...FOUND,
          find: { typed: true },
          row: AVERAGE_TURNOVER,
          buttons: CALM_STOPS,
          paper: openAt(11),
        },
      ),
      requirementsState(
        "searching-under-a-filter",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.long);
          await pressIn(page, "Mandatory 46");
          await findRequirement(page, "turnover", "5 of 46 mandatory ones say “turnover”.");
        },
        {
          ...FOUND,
          find: { typed: true, way: "See all 6" },
          chosen: "Mandatory",
          row: { ...AVERAGE_TURNOVER, shut: true },
        },
      ),
      requirementsState(
        "none-under-a-filter",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.long);
          await pressIn(page, "Need a look 2");
          await findRequirement(page, "turnover", "None that need a look say “turnover”.");
        },
        {
          ...FOUND,
          find: { typed: true, jump: "no button" },
          chosen: "Need a look",
          none: ['button "See all 6"', CLEAR_THE_SEARCH],
        },
      ),
      requirementsState(
        "none-found",
        async (page) => {
          await requirementsWith(page, REQUIREMENTS_PAGES.long);
          await findRequirement(page, "annual revenue", "No requirement says “annual revenue”.");
        },
        {
          find: { typed: true, jump: "no button" },
          chips: [0, 0, 0, 0],
          none: [CLEAR_THE_SEARCH],
          bar: BAR_STOPS,
        },
      ),
      requirementsState(
        "jump-open",
        async (page) => {
          // From the top, for the second walk: the first has moved the page.
          await requirementsWith(page, REQUIREMENTS_PAGES.long);
          await pressIn(page, "Jump to");
          await page.locator(".jump-to__panel").waitFor();
        },
        {
          ...LOOKING,
          chips: [70, 2, 46, 24],
          find: {
            jump: [
              "Look at these first 2",
              "Who may bid 9",
              "What you have done before 3",
              "The work itself 39",
              "Your people 4",
              "Money 4",
              "Legal 3",
              "Security 2",
              "How to send it 4",
              "Did TenderOS miss anything?",
            ].map((line) => `button "${line}"`),
          },
        },
      ),
      requirementsState(
        "files-of-every-kind",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.everyKindOfFile)),
        {
          chips: [38, 4, 24, 14],
          again: true,
          // The first of the four that the replaced corrigendum gave.
          row: {
            words: "Platform screen doors must operate within 0.5 seconds of the train doors.",
            at: "Corrigendum 1, p. 2 · TECH-005",
            state: "Look again",
            pill: true,
          },
          buttons: ['button "It still holds"', CHANGE, SET_ASIDE],
          paper: ['button "Open p. 2 of the old version"', 'button "Open the new version"'],
          bar: BAR_STOPS,
          missed: [
            ...LOOK_RUNS,
            'button "Open the file, Corrigendum_2.pdf"',
            'button "Open the file, Corrigendum_3_scanned.pdf"',
            'link "See it in Documents"',
          ],
        },
      ),
      // 300 of them, one with 900 characters and one in Hindi.
      requirementsState(
        "three-hundred",
        async (page) => void (await requirementsWith(page, REQUIREMENTS_PAGES.many)),
        {
          onlyLight: "It is about size and long words, and takes six times as long as another.",
          find: {},
          // The one in Hindi came from p. 31.
          missed: openRuns(32, 141),
          chips: [300, 2, 199, 101],
          row: "too long",
          buttons: [IS_RIGHT, CHECK_IT, CHANGE, SET_ASIDE],
          paper: [
            'button "Annexure B, Part C: Obligations of the Contractor during the Defects Liability Period › Records to be kept at the site"',
            ...openAt(35),
          ],
          bar: BAR_STOPS,
        },
      ),
    ],
    exceptions: [],
  },
  // What the company can show for each of them, and the review that confirms the
  // answers. The answers and their proofs are made up (madeUpCompliance.ts). The
  // moments that are a title and a sentence are in Compliance.test.tsx.
  {
    id: "compliance",
    name: "Compliance",
    path: `${BID_PATH}/compliance`,
    heading: "This bid is not here",
    skipLink: SKIP_LINK,
    signedInAs: "one organisation",
    states: [
      // Nothing in the library shows it: the second sheet is a gap.
      complianceState(
        "no-proof",
        async (page) => void (await complianceWith(page, COMPLIANCE_PAGES.needsYou)),
        ANSWERING,
      ),
      complianceState(
        "not-met",
        async (page) => void (await complianceAt(page, COMPLIANCE_PAGES.needsYou, "SEC-001")),
        NOT_MET,
      ),
      complianceState(
        "ask-the-client",
        async (page) => void (await complianceAt(page, COMPLIANCE_PAGES.needsYou, "TECH-005")),
        ASK_THE_CLIENT,
      ),
      // This browser copies nothing, so the words are selected instead.
      complianceState(
        "question-not-copied",
        async (page) => {
          await complianceAt(page, COMPLIANCE_PAGES.needsYou, "TECH-005");
          await page.evaluate(() => {
            navigator.clipboard.writeText = () => Promise.reject(new Error("refused"));
          });
          await pressUntil(
            page,
            "Copy the question",
            page.getByText("The question is selected.").first(),
          );
        },
        ASK_THE_CLIENT,
      ),
      // It needs a person and blocks nothing.
      complianceState(
        "partly-met",
        async (page) => void (await complianceAt(page, COMPLIANCE_PAGES.needsYou, "EXP-003")),
        PARTLY,
      ),
      // TenderOS lowered its answer, so the row does not say what it found.
      complianceState(
        "proof-ran-out",
        async (page) => void (await complianceAt(page, COMPLIANCE_PAGES.expired, "STAFF-002")),
        {
          chips: [38, 5, 4, 33],
          row: {
            words:
              "The safety manager must have taken a CBTC line through independent safety certification.",
            state: "No proof",
            says: "What TenderOS found as proof has run out.",
            at: "Annexure A, p. 39 · STAFF-002 · Mandatory",
          },
          buttons: [ADD_PROOF, confirms("there is no proof"), CHANGE_ANSWER, CHECK_IT],
          confirmAll: [confirms("all 33")],
          ask: [sheetOpens(39, ANNEXURE_FILE)],
          have: ['button "Download the document, Certificates_2026.xlsx"'],
        },
      ),
      // An approver does not read the employee list, nor open it.
      complianceState(
        "proof-withheld",
        async (page) =>
          void (await complianceAt(page, COMPLIANCE_PAGES.withheld, "STAFF-003", "approver")),
        {
          ...ANSWERING,
          row: {
            words: "Site staff who speak the local language are preferred.",
            state: "Met",
            says: "Eleven of your site staff speak Kannada.",
            at: "Annexure A, p. 40 · STAFF-003 · Optional",
          },
          isMetRow: true,
          buttons: [confirms("it is met"), CHANGE_ANSWER],
          ask: [sheetOpens(40, ANNEXURE_FILE)],
          have: [],
        },
      ),
      // Those that count first: a file that was replaced still does, and a
      // profile nobody has verified does not.
      complianceState(
        "several-proofs",
        async (page) => void (await complianceAt(page, COMPLIANCE_PAGES.severalProofs, "EXP-002")),
        {
          ...ANSWERING,
          row: {
            words:
              "The bidder must have completed at least two similar works in the last seven years.",
            state: "Met",
            says: "You finished two: Nagpur in June 2023 and Kochi in March 2021.",
            at: "p. 17 · EXP-002 · Mandatory",
          },
          isMetRow: true,
          buttons: [confirms("it is met"), CHANGE_ANSWER],
          ask: [sheetOpens(17, LOOK_TENDER)],
          have: [
            sheetOpens(37, STATEMENT_FILE),
            sheetOpens(7, METRO_FILE),
            'button "Download the document, CV_Meenal_Joshi.docx"',
          ],
        },
      ),
      // Both say met, and only one of the two answers has a proof.
      complianceState(
        "both-say-met",
        async (page) => void (await complianceWith(page, COMPLIANCE_PAGES.bothSets)),
        {
          chips: [38, 1, 3, 34],
          row: {
            ...GUARANTEE_ROW,
            state: "Look again",
            says: "You said met on 19 Dec. TenderOS says met now too: Your bank has given a guarantee of ₹96 lakh for 225 days.",
          },
          buttons: [
            'button "Keep my answer, met"',
            `button "Use TenderOS's answer and its proof"`,
            CHANGE_ANSWER,
          ],
          ask: ASK_FOR_GUARANTEE,
          have: [sheetOpens(10, STATEMENT_FILE)],
        },
      ),
      complianceState(
        "reading-the-proof",
        async (page) => {
          await complianceWith(page, COMPLIANCE_PAGES.needsYou, { proof: "never" });
          await page.locator(".have-sheet--wait").waitFor();
          await page.locator(".paper-figure").waitFor();
        },
        { ...ANSWERING, have: [] },
      ),
      complianceState(
        "proof-not-read",
        async (page) => {
          await complianceWith(page, COMPLIANCE_PAGES.needsYou, { proof: "fails" });
          await page.getByText("The proof could not be read.").waitFor();
        },
        // Nobody knows whether the sheet is empty, so the row has it.
        {
          ...ANSWERING,
          buttons: [...ANSWERING.buttons!, CHECK_IT],
          have: ['button "Try again"'],
        },
      ),
      // A person has said yes to the four, and three still block.
      complianceState(
        "settled",
        async (page) => void (await complianceWith(page, COMPLIANCE_PAGES.settled)),
        YES_TO_NO_PROOF,
      ),
      // TenderOS checked it again since, and says something else.
      complianceState(
        "opened-again",
        async (page) => void (await complianceWith(page, COMPLIANCE_PAGES.moved)),
        {
          chips: [38, 1, 4, 33],
          row: {
            words:
              "Each station must have at least eight hours of battery backup for the signalling equipment.",
            state: "Look again",
            says: "You said met on 19 Dec. TenderOS now says partly met: Two of the stations have six hours of battery.",
            at: "Annexure A, p. 19 · TECH-006 · Mandatory",
          },
          buttons: ['button "Keep my answer, met"', 'button "Take partly met"', CHANGE_ANSWER],
          ask: [sheetOpens(19, ANNEXURE_FILE)],
          have: [sheetOpens(24, STATEMENT_FILE), sheetOpens(23, STATEMENT_FILE)],
        },
      ),
      complianceState(
        "words-changed",
        async (page) => void (await complianceWith(page, COMPLIANCE_PAGES.words)),
        {
          chips: [38, 1, 4, 33],
          row: {
            words:
              "The bidder must have an average annual turnover of at least ₹60 crore over the last three financial years.",
            state: "Look again",
            says: "Its words changed after it was answered. Your turnover averaged ₹61 crore over the last three years.",
            at: "Corrigendum 1, p. 2 · ELIG-002 · Mandatory",
          },
          buttons: [CHECK_IT, 'button "It is still met"', CHANGE_ANSWER],
          ask: [sheetOpens(2, "Corrigendum_1.pdf")],
          have: [sheetOpens(8, STATEMENT_FILE)],
        },
      ),
      complianceState(
        "not-checked",
        async (page) => void (await complianceWith(page, COMPLIANCE_PAGES.unchecked)),
        {
          chips: [38, 1, 4, 33],
          row: {
            words:
              "The project manager must have at least 15 years in signalling and live at the site.",
            state: "Not checked",
            says: "TenderOS has not checked it yet.",
            at: "Annexure A, p. 38 · STAFF-001 · Mandatory",
          },
          buttons: ['button "Check it"'],
          ask: [sheetOpens(38, ANNEXURE_FILE)],
        },
      ),
      // TenderOS is at one of them, so nobody answers it now.
      complianceState(
        "checking-one",
        async (page) => {
          await complianceAt(
            page,
            { ...COMPLIANCE_PAGES.needsYou, going: { "SEC-001": "running" } },
            "SEC-001",
          );
          await page.getByText("TenderOS is checking it.").waitFor();
        },
        { ...NOT_MET, row: { ...LOGS_ROW, state: "Checking" }, buttons: [] },
      ),
      // Another answer, whose proof counts.
      complianceState(
        "answering",
        async (page) => {
          await complianceAt(page, COMPLIANCE_PAGES.needsYou, "SEC-001");
          await answerWith(page, "Partly met", YEAR_OF_LOGS);
          await page.getByText("It does not block the sign-off.").waitFor();
        },
        { ...NOT_MET, buttons: formStops("Partly met") },
      ),
      // Met without proof: the form says it before anything is saved.
      complianceState(
        "answering-without-proof",
        async (page) => {
          await complianceWith(page, COMPLIANCE_PAGES.needsYou);
          await answerWith(page, "Met", "The bank sends the guarantee on Monday.");
          await page.getByText("Met without proof that counts still blocks").waitFor();
        },
        { ...ANSWERING, buttons: formStops("Met"), have: [] },
      ),
      // Vikram Menon saved another answer a minute before this press.
      complianceState(
        "changed-by-a-colleague",
        async (page) => {
          const made = await complianceAt(page, COMPLIANCE_PAGES.needsYou, "SEC-001");
          await answerWith(page, "Met", YEAR_OF_LOGS);
          colleagueAnswers(made, "SEC-001", {
            status: "partially_compliant",
            why: "They take 180 days for the depot, and a year for the line.",
          });
          await pressIn(page, "Save the answer");
          await page.getByText("while you were writing.").waitFor();
          await requirementsRead(page);
        },
        {
          ...NOT_MET,
          chips: [38, 3, 2, 34],
          row: {
            ...LOGS_ROW,
            state: "Partly met",
            says: "They take 180 days for the depot, and a year for the line.",
            at: `${LOGS_ROW.at} · changed by Vikram Menon`,
          },
          buttons: formStops("Met", "Keep mine and save"),
        },
      ),
      // One press asks, and only its answer confirms them.
      complianceState(
        "confirm-all-asked",
        async (page) => {
          await complianceWith(page, COMPLIANCE_PAGES.needsYou);
          await pressIn(page, "Confirm all 34");
          await page.getByText("Confirm all 34 as met?").waitFor();
        },
        { ...ANSWERING, confirmAll: ['button "Not yet"', confirms("all 34")] },
      ),
      complianceState(
        "one-left-out",
        async (page) => {
          const made = await complianceWith(page, COMPLIANCE_PAGES.needsYou);
          await pressIn(page, "Confirm all 34");
          colleagueAnswers(made, "ELIG-002", TURNOVER_FELL);
          await pressUntil(
            page,
            "Confirm all 34",
            page.getByText("33 are confirmed. ELIG-002").first(),
          );
          await requirementsRead(page);
        },
        { ...ANSWERING, chips: [38, 4, 3, 33], confirmAll: [] },
      ),
      complianceState(
        "finish-asked",
        async (page) => {
          await complianceWith(page, COMPLIANCE_PAGES.needsYou);
          await pressIn(page, "Finish review");
          await page.clock.fastForward(550);
          await page.getByRole("checkbox").check();
        },
        { ...ANSWERING, bar: [FINISH_BOX, ...FINISH_ASKED] },
      ),
      // One was left out, so nothing is finished, and one more press does it.
      complianceState(
        "not-finished-yet",
        async (page) => {
          const made = await complianceWith(page, COMPLIANCE_PAGES.needsYou);
          await pressIn(page, "Finish review");
          await page.clock.fastForward(550);
          await page.getByRole("checkbox").check();
          colleagueAnswers(made, "ELIG-002", TURNOVER_FELL);
          await pressIn(page, "Finish and move on");
          await page.getByText("The review is not finished yet.").waitFor();
          await requirementsRead(page);
        },
        { ...ANSWERING, chips: [38, 4, 3, 33], confirmAll: [], bar: FINISH_ASKED },
      ),
      complianceState(
        "send-back-asked",
        async (page) => {
          await complianceWith(page, COMPLIANCE_PAGES.needsYou);
          await askToSendBack(
            page,
            "The new statement on access logs is in the library now. Check against that.",
          );
        },
        { ...ANSWERING, bar: SEND_BACK_STOPS },
      ),
      // The same list and sheets for somebody who cannot answer.
      complianceState(
        "can-only-look",
        async (page) =>
          void (await complianceAt(
            page,
            COMPLIANCE_PAGES.limited,
            "SEC-001",
            "commercial_reviewer",
          )),
        { ...NOT_MET, looks: true, buttons: [], confirmAll: [], bar: [] },
      ),
      // TenderOS read the company's accounts for it, which this person may not open.
      // It stands with those that wait for somebody else.
      complianceState(
        "closed",
        async (page) =>
          void (await complianceAt(page, COMPLIANCE_PAGES.closed, "ELIG-002", ARCHITECT.role)),
        CLOSED,
      ),
      // Their own answer, and TenderOS's newer one is closed: they can keep theirs.
      complianceState(
        "closed-newer",
        async (page) =>
          void (await complianceAt(page, COMPLIANCE_PAGES.closedNewer, "ELIG-002", ARCHITECT.role)),
        {
          ...CLOSED,
          chips: [38, 0, 4, 33],
          row: {
            ...CLOSED.row!,
            state: "Look again",
            says: "You said partly met on 19 Dec. TenderOS now says not met. It read Audited accounts 2025-26 for that, and your role cannot open it.",
          },
          buttons: ['button "Keep my answer, partly met"'],
          confirmAll: [],
          have: [sheetOpens(8, STATEMENT_FILE)],
        },
      ),
      // Everything that is theirs is answered, and two wait for somebody else. It opens
      // on one of theirs that still blocks.
      complianceState(
        "closed-left",
        async (page) => void (await complianceWith(page, COMPLIANCE_PAGES.closedLeft, ARCHITECT)),
        {
          ...ASK_BESIDE_CLOSED,
          chips: [38, 0, 4, 33],
          row: { ...ASK_THE_CLIENT.row!, at: `${ASK_THE_CLIENT.row!.at} · confirmed by you` },
          buttons: [CHANGE_ANSWER, CHECK_IT],
        },
      ),
      // The kind of a paper was corrected after the page was read, so the api refuses.
      complianceState(
        "closed-since",
        async (page) => {
          const made = await complianceAt(page, COMPLIANCE_PAGES.closed, "SEC-001", ARCHITECT.role);
          closesNow(made, "SEC-001");
          await pressUntil(
            page,
            "Confirm it is not met",
            page.getByText("Nothing was saved.").first(),
          );
          await requirementsRead(page);
        },
        {
          ...CLOSED,
          chips: [38, 2, 4, 33],
          row: {
            ...LOGS_ROW,
            says: "TenderOS read Audited accounts 2025-26 for this answer, and your role cannot open it.",
          },
          ask: NOT_MET.ask,
          have: NOT_MET.have,
        },
      ),
      // Two of the met ones are closed, so neither question sends them.
      complianceState(
        "confirm-some-asked",
        async (page) => {
          await complianceWith(page, COMPLIANCE_PAGES.closed, ARCHITECT);
          await pressIn(page, "Confirm 31 of these 33");
          await page.getByText("Confirm 31 of these 33 as met?").waitFor();
        },
        { ...ASK_BESIDE_CLOSED, confirmAll: ['button "Not yet"', confirms("31")] },
      ),
      complianceState(
        "finish-with-closed-asked",
        async (page) => {
          await complianceWith(page, COMPLIANCE_PAGES.closed, ARCHITECT);
          await pressIn(page, "Finish review");
          await page.clock.fastForward(550);
          await page.getByRole("checkbox").check();
        },
        {
          ...ASK_BESIDE_CLOSED,
          bar: [
            'checkbox "Confirm 31 of the 33 met ones too. Nobody has yet. The other two wait for somebody else." [checked]',
            ...FINISH_ASKED,
          ],
        },
      ),
      // The same answer for somebody who can read it, and why an architect has left it.
      complianceState(
        "closed-to-a-colleague",
        async (page) => void (await complianceAt(page, COMPLIANCE_PAGES.closed, "ELIG-002")),
        {
          ...CLOSED,
          chips: [38, 5, 4, 33],
          row: { ...CLOSED.row!, says: TURNOVER_TOO_LOW.why },
          buttons: [confirms("it is not met"), CHANGE_ANSWER, CHECK_IT],
          confirmAll: [confirms("all 33")],
          have: [sheetOpens(14, "Audited_accounts_2025_26.pdf")],
        },
      ),
      // The answers can still be read, and changed.
      complianceState(
        "finished",
        async (page) => void (await complianceWith(page, COMPLIANCE_PAGES.finished)),
        { ...YES_TO_NO_PROOF, title: ['link "Go to the team"'], confirmAll: [], bar: null },
      ),
      // Sent back: every answer is being worked out again, so none is shown.
      complianceState(
        "checking-again",
        async (page) => void (await complianceWith(page, COMPLIANCE_PAGES.checkingAgain)),
        { bar: null },
      ),
      // The tender does not name Nagpur: it is in TenderOS's sentences only.
      complianceState(
        "searching",
        async (page) => {
          await complianceWith(page, COMPLIANCE_PAGES.seventy);
          await findRequirement(page, "nagpur", "6 of 70 say “nagpur”.");
          await openRequirement(page, "EXP-003");
        },
        // Who sees five of them must not confirm all.
        { ...PARTLY, find: "typed", chips: [6, 1, 0, 5], confirmAll: [] },
      ),
    ],
    exceptions: [],
  },
  {
    id: "talent",
    name: "Talent",
    path: "/talent",
    heading: "Talent and knowledge library",
    skipLink: SKIP_LINK,
    signedInAs: "one organisation",
    states: [
      {
        id: "menu-closed",
        checkedBy: HARNESS_SPEC,
        stops: [...HEADER, ACCOUNT, ...TALENT_STOPS],
      },
      {
        id: "menu-open",
        checkedBy: HARNESS_SPEC,
        reach: openAccountMenu,
        closesOnTab: true,
        floating: [".account__panel"],
        stops: [
          ...HEADER,
          `${ACCOUNT} [expanded]`,
          ORGANISATION_LINK,
          ...THEME_STOPS,
          'button "Sign out"',
          ...TALENT_STOPS,
        ],
      },
    ],
    exceptions: [emptyTalentTable("menu-closed"), emptyTalentTable("menu-open")],
  },
  // What each control does, and against the real api, is in
  // organisation.spec.ts. Here the members are made up (madeUpMembers.ts),
  // where a state needs more people than one or two.
  {
    id: "organisation",
    name: "Organisation",
    path: "/organisation",
    heading: "Konark Infra Systems",
    skipLink: SKIP_LINK,
    signedInAs: "two organisations",
    states: [
      organisationState("only-you", async () => {}, ADD_STOPS),
      organisationState("only-admin", (page) => showMembers(page), [
        ...COLLEAGUE_NAMES.flatMap(rowStops),
        ...ADD_STOPS,
      ]),
      organisationState(
        "member",
        (page) => showMembers(page, { role: "approver", others: WITH_ANOTHER_ADMIN }),
        [],
      ),
      organisationState(
        "role-not-saved",
        async (page) => {
          await showMembers(page);
          await page.getByLabel("Role of Karan Bhatia").selectOption("approver");
          await page.getByRole("button", { name: "Save role" }).waitFor();
        },
        [
          'combobox "Role of Karan Bhatia"',
          'button "Save role"',
          'button "Remove"',
          ...COLLEAGUE_NAMES.slice(1).flatMap(rowStops),
          ...ADD_STOPS,
        ],
      ),
      organisationState(
        "removing",
        async (page) => {
          await showMembers(page);
          await page
            .getByRole("listitem")
            .filter({ hasText: "Priya Nair" })
            .getByRole("button", { name: "Remove" })
            .click();
          await page.getByRole("group", { name: "Remove Priya Nair?" }).waitFor();
        },
        // The list is off while the question under it is open.
        COLLEAGUE_NAMES.flatMap((name) =>
          name === "Priya Nair"
            ? ['button "Remove"', 'button "Keep them"', 'button "Remove"']
            : rowStops(name),
        ).concat(ADD_STOPS),
      ),
      organisationState(
        "own-role",
        async (page) => {
          await showMembers(page, { others: WITH_ANOTHER_ADMIN });
          await page.getByLabel("Role of Asha Rao").selectOption("bid_manager");
          await page.getByRole("button", { name: "Save role" }).click();
          await page.getByRole("group", { name: "Stop being an admin?" }).waitFor();
        },
        [
          'button "Save role"',
          'button "Leave"',
          'button "Stay admin"',
          'button "Change my role"',
          ...COLLEAGUE_NAMES.flatMap(rowStops),
          ...ADD_STOPS,
        ],
      ),
      organisationState(
        "add-refused",
        async (page) => {
          await page.getByLabel("Email").fill("nobody@example.com");
          await page.getByLabel("Role", { exact: true }).selectOption("approver");
          await page.getByRole("button", { name: "Add", exact: true }).click();
          await page.getByText("No TenderOS account uses this email.").waitFor();
        },
        ['textbox "Email" [invalid]', ...ADD_STOPS.slice(1)],
      ),
      organisationState(
        "added",
        async (page) => {
          const other = await page.context().browser()!.newContext();
          const { email } = await registerPerson(other, {
            name: "Rohan Das",
            organization: "Rohan's own",
          });
          await other.close();
          await page.getByLabel("Email").fill(email);
          await page.getByLabel("Role", { exact: true }).selectOption("approver");
          await page.getByRole("button", { name: "Add", exact: true }).click();
          await page.locator(".notice").getByText("Rohan Das is now here").waitFor();
        },
        [...rowStops("Rohan Das"), ...ADD_STOPS],
      ),
      organisationState("loading", (page) => showMembers(page, { answers: "never" }), ADD_STOPS),
      organisationState("not-loaded", (page) => showMembers(page, { answers: "fails" }), [
        'button "Try again"',
        ...ADD_STOPS,
      ]),
      {
        ...organisationState("in-none", (page) => showMembers(page, { inNone: true }), []),
        stops: [
          ...HEADER,
          ACCOUNT,
          'button "Check again"',
          ...YOUR_ACCOUNT_STOPS,
          'button "Sign out"',
        ],
      },
      organisationState("long-names", (page) => showMembers(page, { others: LONG_NAMES }), [
        ...LONG_NAMES.flatMap((one) => rowStops(one.name)),
        ...ADD_STOPS,
      ]),
    ],
    exceptions: [],
  },
  // The gallery, in the order of kit/parts.ts. A busy button is a Tab stop, and
  // one that is off is not.
  kitPage(
    "button",
    "Buttons",
    [
      'button "Approve"',
      'button "Approving..." [disabled]',
      'button "Add"',
      'button "Adding..." [disabled]',
      'button "Remove"',
      'button "Removing..." [disabled]',
      'button "Keep mine"',
      'button "Keeping..." [disabled]',
      'button "Sign out"',
      'button "Signing out..." [disabled]',
      'button "Review"',
      'link "New bid"',
    ],
    { staysBusy: true },
  ),
  kitPage("pill", "Pills", []),
  kitPage("card", "Cards", [
    'textbox "Email"',
    'button "Add"',
    'button "Review the pricing"',
    'link "Solar rooftops, Jaipur"',
  ]),
  kitPage("field", "Fields", [
    'textbox "Name"',
    'textbox "Organisation"',
    'textbox "Email"',
    'textbox "Work email" [invalid]',
    'textbox "Password"',
    'button "Show"',
    'textbox "New password" [invalid]',
    'button "Show"',
    'combobox "Role"',
    'combobox "Second role"',
    'combobox "Third role" [invalid]',
    'combobox "Role of Priya Nair"',
    'textbox "Their email"',
    'textbox "Their phone" [invalid]',
    'textbox "Note"',
    'textbox "Reason"',
    'textbox "What should change" [invalid]',
  ]),
  kitPage("table", "Table", ['region "People on the bid"']),
  kitPage("chip", "Chips and segmented controls", [
    'button "Open" [pressed]',
    'button "Closed"',
    'button "All"',
    'button "All 38" [pressed]',
    'button "Need a look 2"',
    'button "System" [pressed]',
    'button "Light"',
    'button "Dark"',
  ]),
  kitPage("notice", "Notices", ['link "the compliance matrix"']),
  kitPage("confirm", "Confirm", [], {
    staysBusy: true,
    states: [
      {
        id: "working-and-refused",
        checkedBy: HARNESS_SPEC,
        stops: [...CONFIRMS_SHOWN, 'button "Remove Priya"'],
      },
      {
        id: "asking",
        checkedBy: HARNESS_SPEC,
        reach: async (page) => {
          await page.getByRole("button", { name: "Remove Priya" }).click();
          await page.getByRole("group", { name: "Remove Priya Nair?" }).waitFor();
        },
        stops: [
          ...CONFIRMS_SHOWN,
          'button "Remove Priya"',
          'button "Keep them"',
          'button "Remove"',
        ],
      },
    ],
  }),
  kitPage("empty", "Empty states", ['button "New bid"']),
  kitPage("loading", "Loading", [], { staysBusy: true }),
  kitPage("bar", "Tally and phase bar", []),
  kitPage("progress", "Progress line", ['button "Skip for now"']),
  // A file this role may not see has no button.
  kitPage(
    "paper",
    "Paper",
    [
      'button "Open p. 67 in the document"',
      'button "Corrigendum 1, p. 2"',
      'button "Open p. 67 of the old version"',
      'button "Open the new version"',
      'button "Download the document"',
      'button "Download the document"',
      'button "Open p. 1 in the document"',
      'button "Open the document"',
      'button "Opening..." [disabled]',
      'button "Open p. 4 in the document"',
      'button "Open Metro line 4, signalling"',
      'button "Open ISO 27001 certificate"',
      'button "Open Letter from the auditor"',
      'button "Open मेट्रो लाइन 4, सिग्नलिंग"',
      'button "Open மெட்ரோ பாதை 4, சிக்னலிங்"',
      'button "Open Depot works, Jaipur" [disabled]',
      'button "Open Rate contract"',
      'button "Open p. 3 in the document"',
      'button "Download the document"',
    ],
    { staysBusy: true },
  ),
  // One stop for each queue: its open item, or its first when none is open.
  kitPage("queue", "Queue", [
    LICENCE_ROW,
    PROJECTS_ROW,
    'button "Take R-014 in a moment"',
    'button "Take all in a moment"',
    PROJECTS_ROW,
  ]),
  kitPage("option", "Decision options", [
    'button "Met Suggested"',
    'button "Partly met" [pressed]',
    'button "Not met"',
    'button "Fix it TenderOS drafts the section again." [pressed]',
    'button "Accept it It stays as it is, with your reason."',
    'button "Meets the clause" [pressed]',
    'button "Does not meet it" [pressed]',
  ]),
  kitPage("decision", "Decision panel", [], {
    staysBusy: true,
    states: [
      {
        id: "every-state",
        checkedBy: HARNESS_SPEC,
        stops: [...VERDICT_STOPS, ...FINDING_STOPS, ...DECISION_STOPS_AFTER],
      },
      {
        id: "reason-missing",
        checkedBy: HARNESS_SPEC,
        reach: async (page) => {
          await page.getByRole("button", { name: "Not met", exact: true }).first().click();
          await page.getByRole("button", { name: "Confirm", exact: true }).first().click();
          await page.getByText("Add your reason to change TenderOS's answer.").waitFor();
        },
        stops: [
          'button "Met"',
          'button "Partly met Suggested"',
          'button "Not met" [pressed]',
          'button "No proof"',
          'button "Needs a pre-bid reply"',
          'textbox "Your reason" [invalid]',
          'button "Confirm"',
          ...FINDING_STOPS,
          ...DECISION_STOPS_AFTER,
        ],
      },
      {
        id: "asking",
        checkedBy: HARNESS_SPEC,
        reach: async (page) => {
          await page.getByRole("button", { name: "Accept it" }).click();
          await page.getByRole("button", { name: "Record it" }).click();
          await page.getByRole("group", { name: "Accept this finding?" }).waitFor();
        },
        stops: [
          ...VERDICT_STOPS,
          'button "Fix it TenderOS drafts the section again."',
          'button "Accept it It stays as it is, with your reason." [pressed]',
          'button "Record it"',
          'button "Not yet"',
          'button "Accept it"',
          ...DECISION_STOPS_AFTER,
        ],
      },
    ],
  }),
  kitPage("outcome", "Outcome", [
    'button "Confirm the team"',
    'button "Back to the bid"',
    'button "Back to the bid"',
    'button "Back to Home"',
  ]),
  kitPage("outcome-line", "Outcome lines", [], {
    states: [
      {
        id: "three-lines",
        checkedBy: HARNESS_SPEC,
        floating: [".outcome-lines"],
        stops: [
          'link "Open the review"',
          'button "Dismiss"',
          'link "Open the review"',
          'button "Dismiss"',
          'button "Check again"',
          'link "Open the review"',
          'button "Dismiss"',
          'button "Say them again in a moment"',
          ...Array.from({ length: 14 }, (_, i) => `button "Item ${i + 1} on the page"`),
        ],
      },
    ],
  }),
  kitPage("finish", "Finish bar", [], {
    staysBusy: true,
    states: [
      barState("deciding", "Deciding", BAR_STOPS),
      barState(
        "finishing",
        "Deciding",
        ['button "Not yet"', 'button "Finish and move on"'],
        "Finish review",
      ),
      barState("sending-back", "Deciding", SEND_BACK_STOPS, "Send back"),
      barState(
        "to-a-step",
        "A sign-off, which goes back to a step",
        [
          'button "Requirements"',
          'button "Compliance"',
          'button "Team"',
          'button "Pricing"',
          'button "Proposal Your own edits are kept." [pressed]',
          'textbox "What to look at again"',
          'button "Keep working"',
          'button "Send back to Proposal"',
        ],
        "Send back",
      ),
      barState(
        "stopping",
        "Deciding",
        ['button "Keep working"', 'button "Stop the bid"'],
        "Stop the bid",
      ),
      barState("saving", "Saving", ['button "Sending back..." [disabled]']),
      barState("refused", "Refused", ['button "Not yet"', 'button "Finish and move on"']),
      barState("not-known", "Not known", [
        'button "Check again"',
        'button "Keep working"',
        'button "Stop the bid"',
      ]),
      barState("no-send-backs-left", "No send-backs left", [
        'button "Stop the bid"',
        'button "Finish review"',
      ]),
      barState("many-can-decide", "Many people can decide", BAR_STOPS),
      barState("only-reading", "Only reading", []),
      barState("only-reading-many", "Only reading, and many can decide", []),
    ],
  }),
  kitPage("review", "Review layout", [], {
    states: [
      {
        id: "deciding",
        checkedBy: HARNESS_SPEC,
        floating: [".finish-bar"],
        stops: [...REVIEW_STOPS, ...BAR_STOPS],
      },
      {
        id: "sending-back",
        checkedBy: HARNESS_SPEC,
        floating: [".finish-bar"],
        reach: async (page) => {
          await page.getByRole("button", { name: "Send back" }).click();
          await page.getByLabel("What to look at again").waitFor();
        },
        stops: [...REVIEW_STOPS, ...SEND_BACK_STOPS],
      },
    ],
  }),
];

export function findState(screenId: string, stateId: string): [Screen, ScreenState] {
  const screen = SCREENS.find((candidate) => candidate.id === screenId);
  const state = screen?.states.find((candidate) => candidate.id === stateId);
  if (!screen || !state) {
    throw new Error(`No state "${stateId}" of a screen "${screenId}" in e2e/support/screens.ts`);
  }
  return [screen, state];
}

function repeated(ids: string[]): string[] {
  return [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
}

// What is wrong with a registry, as sentences. readSpec returns a spec's
// source, or null when there is no such file in e2e/.
export function registryProblems(
  screens: readonly Screen[],
  readSpec: (file: string) => string | null,
): string[] {
  const problems = repeated(screens.map((screen) => screen.id)).map(
    (id) => `two screens are called ${id}`,
  );
  for (const screen of screens) {
    for (const id of repeated(screen.states.map((state) => state.id))) {
      problems.push(`${screen.id}: two states are called ${id}`);
    }
    if (screen.states.length === 0) problems.push(`${screen.id}: no states`);

    for (const state of screen.states) {
      const where = `${screen.id}, ${state.id}`;
      if (state.closesOnTab && !state.reach) {
        problems.push(`${where}: closesOnTab needs a reach to open it again`);
      }
      if (state.checkedBy === HARNESS_SPEC) continue;
      if (state.reach) problems.push(`${where}: reach is only for states ${HARNESS_SPEC} checks`);
      const source = readSpec(state.checkedBy);
      // From the start of a line, so a commented-out call does not count.
      const call = new RegExp(
        `^\\s*await checkState\\(\\s*[^,()]+,\\s*[^,()]+,\\s*"${screen.id}",\\s*"${state.id}",?\\s*\\)`,
        "m",
      );
      if (source === null) problems.push(`${where}: there is no e2e/${state.checkedBy}`);
      else if (!call.test(source)) {
        problems.push(`${where}: e2e/${state.checkedBy} never calls checkState for it`);
      }
    }

    for (const exception of screen.exceptions) {
      const where = `${screen.id}, exception for ${exception.rule}`;
      if (!screen.states.some((state) => state.id === exception.state)) {
        problems.push(`${where}: there is no state ${exception.state}`);
      }
      if (exception.reason.trim() === "") problems.push(`${where}: no reason`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(exception.approved)) {
        problems.push(`${where}: no approval date`);
      }
    }
  }
  return problems;
}
