import type { Page } from "@playwright/test";

import type { ScreenException } from "./findings.js";
import { BID_PAGES, BID_PATH, showBid } from "./madeUpBid.js";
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
import { LONG_NAMES, showMembers, WITH_ANOTHER_ADMIN } from "./madeUpMembers.js";
import {
  answerSends,
  chooseOnCard,
  dragFilesOver,
  slowUploads,
  smallPdf,
} from "./madeUpUploads.js";
import { registerPerson, signInAs } from "./people.js";
import type { SignedInAs } from "./people.js";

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
  // The selector of what lies over the page: an open panel, a finish bar.
  // Contrast is then also checked on the text under it, with it hidden.
  floating?: string;
  // Every Tab stop after the skip link, in reading order: role, name and
  // state as Playwright's aria snapshot writes them. This list is what says
  // the order is right, so read it against the screen in review.
  stops: string[];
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
  'button "No evidence"',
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
        floating: ".account__panel",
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
        floating: ".account__panel",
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
          'button "No evidence"',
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
        floating: ".outcome-lines",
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
        floating: ".finish-bar",
        stops: [...REVIEW_STOPS, ...BAR_STOPS],
      },
      {
        id: "sending-back",
        checkedBy: HARNESS_SPEC,
        floating: ".finish-bar",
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
