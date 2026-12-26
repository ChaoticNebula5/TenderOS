import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Page, Request } from "@playwright/test";

import { apiGet } from "./support/bid.js";
import { expect, test } from "./support/harnessTest.js";
import { addPerson, registerPerson } from "./support/people.js";

// New bid, against the running stack: a bid made on the page is the api's
// bid, and its files are the api's documents. Arranged here, in the browser:
// how fast a file is sent, one file's refusal on its way, and a create whose
// answer never comes back. How each state looks, and its Tab path, are
// harness.spec.ts's (support/screens.ts).

const SYNTHETIC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../data/synthetic/tender_a",
);
const RFP = "rfp.pdf";
const AMENDMENT = "amendment_1.pdf";
const ANNEXURE = "technical_annexure.docx";
const SHEET = "pricing_schedule_1.xlsx";
const from = (...names: string[]) => names.map((name) => path.join(SYNTHETIC_DIR, name));

const BID_PAGE = /\/tenders\/[0-9a-f-]{36}$/;
const SEND = /\/api\/tenders\/[^/]+\/documents$/;
const CREATE = /\/api\/organizations\/[^/]+\/tenders$/;
const isSend = (request: Request) => request.method() === "POST" && SEND.test(request.url());
const isCreate = (request: Request) => request.method() === "POST" && CREATE.test(request.url());

type Bid = {
  id: string;
  name: string;
  client_name: string | null;
  tender_number: string | null;
  estimated_value: string | null;
  submission_due_at: string | null;
  due_time_set: boolean;
};

const held = (page: Page) => page.locator(".held-list").getByRole("listitem");
// The bid's files on its own page: one line each in "What is on the bid",
// which takes the place of this tab's uploads once they are all in.
const fileLines = (page: Page) => page.locator(".bid-panel__files").getByRole("listitem");
const startTheRun = (page: Page) => page.getByRole("button", { name: "Start the run" });

// A new organisation's admin, on New bid by Home's own link.
async function onNewBid(page: Page): Promise<{ organizationId: string }> {
  const { organizationId } = await registerPerson(page.context(), {
    name: "Asha Rao",
    organization: "Konark Infra Systems",
  });
  await page.goto("/");
  await page.getByRole("link", { name: "New bid" }).click();
  await expect(page).toHaveURL("/tenders/new");
  await expect(page.getByRole("heading", { name: "New bid" })).toBeVisible();
  return { organizationId };
}

// Files chosen in the drop zone: all by path, or all made here.
type MadeFile = { name: string; mimeType: string; buffer: Buffer };
const addFiles = (page: Page, files: string[] | MadeFile[]) =>
  page.locator('.new-bid__docs input[type="file"]').setInputFiles(files);
const madeFrom = (name: string): MadeFile => ({
  name,
  mimeType: "application/pdf",
  buffer: readFileSync(path.join(SYNTHETIC_DIR, name)),
});

// What the page tells a screen reader, in the shell's one status region.
const said = (page: Page) => page.getByRole("status");

// The bid's page, opened in place of New bid: its first heading is the bid's
// name.
async function onTheBidPage(page: Page, name: string): Promise<string> {
  await expect(page).toHaveURL(BID_PAGE);
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  return page.url().split("/tenders/")[1];
}

const documentNames = async (page: Page, tenderId: string) =>
  (await apiGet<{ filename: string }[]>(page, `/tenders/${tenderId}/documents`))
    .map((one) => one.filename)
    .sort();

const bidsCalled = async (page: Page, organizationId: string, name: string) =>
  (await apiGet<Bid[]>(page, `/organizations/${organizationId}/tenders?state=all`)).filter(
    (bid) => bid.name === name,
  );

// A day some days from today, as IST has it and as a date field takes it.
function istDay(daysFromToday: number): string {
  const ist = new Date(Date.now() + 330 * 60_000);
  ist.setUTCDate(ist.getUTCDate() + daysFromToday);
  return ist.toISOString().slice(0, 10);
}

test("a bid with no files is created as it was read back, and its page opens in place of the form", async ({
  page,
}) => {
  await onNewBid(page);
  const name = `Port operations ${Date.now()}`;
  const day = istDay(12);

  await page.getByLabel("Bid name").fill(name);
  await page.getByLabel("Client").fill("Coastal Ports Authority");
  await page.getByLabel("Tender number").fill("CPA/IT/2026/114");
  await page.getByLabel("Due date").fill(day);
  await page.getByLabel("Time, IST").fill("15:00");
  await page.getByLabel("Estimated value in rupees").fill("38.4 crore");

  // What was understood, before anything is sent: under each field, and its
  // description for a screen reader.
  const readBack = /^12 days from now [A-Z][a-z]+day, \d{1,2} [A-Z][a-z]{2} \d{4}, 15:00 IST$/;
  await expect(page.getByLabel("Due date")).toHaveAccessibleDescription(readBack);
  await expect(page.getByLabel("Time, IST")).toHaveAccessibleDescription(readBack);
  await expect(page.getByLabel("Estimated value in rupees")).toHaveAccessibleDescription(
    "₹38,40,00,000 thirty-eight crore forty lakh rupees",
  );
  await expect(page.locator(".bid-fields__figure")).toHaveText([
    "12 days from now",
    "₹38,40,00,000",
  ]);
  // The bid as Home will show it, which is no link.
  const preview = page.getByRole("group", { name: "How it will look on Home" });
  await expect(preview).toContainText(name);
  await expect(preview).toContainText("Coastal Ports Authority · ₹38.4 crore");
  await expect(preview.getByRole("link")).toHaveCount(0);

  await page.getByRole("button", { name: "Create bid", exact: true }).click();
  const tenderId = await onTheBidPage(page, name);

  const bid = await apiGet<Bid>(page, `/tenders/${tenderId}`);
  expect(bid).toMatchObject({
    name,
    client_name: "Coastal Ports Authority",
    tender_number: "CPA/IT/2026/114",
    estimated_value: "384000000.00",
    due_time_set: true,
  });
  expect(new Date(bid.submission_due_at!).getTime()).toBe(
    new Date(`${day}T15:00:00+05:30`).getTime(),
  );

  // Back from the bid is Home, not the form filled in again.
  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect(
    page.getByRole("region", { name: "Your bids" }).getByRole("link", { name }),
  ).toBeVisible();
});

test("three files are sent once the bid exists, and its page holds Start the run until they are in and read", async ({
  page,
}) => {
  await onNewBid(page);
  const name = `Canal automation ${Date.now()}`;
  // In order: the create's answer, then each send as it leaves.
  const order: string[] = [];
  const runs: string[] = [];
  page.on("request", (request) => {
    if (isSend(request)) order.push("a file is sent");
    if (request.method() === "POST" && request.url().endsWith("/workflow-runs")) {
      runs.push(request.url());
    }
  });
  page.on("response", (response) => {
    if (isCreate(response.request())) order.push(`the create answered ${response.status()}`);
  });
  // Each send is held a little, so the bid's page is seen with files on their way.
  await page.route(SEND, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await new Promise((wait) => setTimeout(wait, 2_500));
    await route.continue();
  });

  await page.getByLabel("Bid name").fill(name);
  await addFiles(page, from(RFP, AMENDMENT, ANNEXURE));
  await expect(held(page)).toHaveCount(3);
  await expect(held(page).nth(0)).toContainText(RFP);
  expect(order).toEqual([]);

  await page.getByRole("button", { name: "Create bid and send 3 documents" }).click();
  const tenderId = await onTheBidPage(page, name);

  // On their way: the panel lists them, and the reason is beside the button.
  await expect(page.getByRole("heading", { name: "Adding 3 documents" })).toBeVisible();
  const stillGoing = "You can start once all three have been read.";
  const reason = page.locator(".bid-now__held");
  await expect(reason).toHaveText(stillGoing);
  await expect(startTheRun(page)).toHaveAccessibleDescription(stillGoing);
  // A press now starts no run: it says why, and the reason stays.
  await startTheRun(page).click();
  await expect(said(page)).toContainText(stillGoing);
  await expect(reason).toHaveText(stillGoing);

  // All three in, with no reload: the bid's own files take the panel.
  await expect(fileLines(page)).toHaveCount(3, { timeout: 60_000 });
  // The start is then held until TenderOS has read them, and no longer.
  await expect(reason).toHaveCount(0, { timeout: 300_000 });
  await expect(startTheRun(page)).toHaveAccessibleDescription("");
  expect(runs).toEqual([]);
  expect(order).toEqual([
    "the create answered 201",
    "a file is sent",
    "a file is sent",
    "a file is sent",
  ]);
  expect(await documentNames(page, tenderId)).toEqual([AMENDMENT, RFP, ANNEXURE].sort());
});

test("a file refused on the page says why, is not counted on the button, and is never sent", async ({
  page,
}) => {
  await onNewBid(page);
  const sends: string[] = [];
  page.on("request", (request) => {
    if (isSend(request)) sends.push(request.url());
  });

  const name = `Depot energy audit ${Date.now()}`;
  await page.getByLabel("Bid name").fill(name);
  await addFiles(page, [
    madeFrom(RFP),
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a tender") },
    madeFrom(AMENDMENT),
  ]);

  await expect(held(page)).toHaveCount(3);
  const refused = held(page).nth(1);
  await expect(refused).toContainText("Will not be sent notes.txt");
  await expect(refused).toContainText(
    "TenderOS takes PDF, Word (.docx) and Excel (.xlsx) files. This one will not be sent.",
  );
  await expect(held(page).nth(0)).not.toContainText("Will not be sent");
  // The preview counts what will go, as the button does.
  await expect(page.getByRole("group", { name: "How it will look on Home" })).toContainText(
    "0 of 2 done",
  );

  await page.getByRole("button", { name: "Create bid and send 2 documents" }).click();
  const tenderId = await onTheBidPage(page, name);
  await expect(fileLines(page)).toHaveCount(2, { timeout: 60_000 });
  expect(sends).toHaveLength(2);
  expect(await documentNames(page, tenderId)).toEqual([AMENDMENT, RFP]);
});

test("a file that fails on its way is named beside Start the run, and does not hold it", async ({
  page,
}) => {
  await onNewBid(page);
  const name = `Harbour crane telemetry ${Date.now()}`;
  // The api would take this file: here its send is answered as one it would not.
  await page.route(SEND, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataBuffer()?.toString("latin1") ?? "";
    if (!body.includes(`filename="${SHEET}"`)) return route.fallback();
    await route.fulfill({
      status: 415,
      json: { error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "Unsupported file type" } },
    });
  });

  await page.getByLabel("Bid name").fill(name);
  await addFiles(page, from(RFP, SHEET, ANNEXURE));
  await page.getByRole("button", { name: "Create bid and send 3 documents" }).click();
  const tenderId = await onTheBidPage(page, name);

  await expect(fileLines(page)).toHaveCount(2, { timeout: 60_000 });
  const notAdded = `${SHEET} was not added to this bid. A run started now will not read it.`;
  await expect(page.locator("#bid-now-not-added")).toHaveText(notAdded);
  // Once the two that arrived are read, nothing holds the button: it says
  // only this.
  await expect(page.locator(".bid-now__held")).toHaveCount(0, { timeout: 300_000 });
  await expect(startTheRun(page)).toHaveAccessibleDescription(notAdded);
  await expect(page.getByRole("region", { name: "Files you are adding" })).toContainText(
    `Not added ${SHEET}`,
  );
  expect(await documentNames(page, tenderId)).toEqual([RFP, ANNEXURE].sort());
});

test("while the bid is being created: a file removed is not sent, one added is, and no field takes typing", async ({
  page,
}) => {
  await onNewBid(page);
  const name = `Lighthouse refit ${Date.now()}`;
  // The create waits at the browser's edge until the test lets it go.
  let letGo!: () => void;
  const waiting = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  await page.route(CREATE, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await waiting;
    await route.fallback();
  });

  await page.getByLabel("Bid name").fill(name);
  await page.getByLabel("Due date").fill(istDay(12));
  await page.getByLabel("Time, IST").fill("15:00");
  await addFiles(page, from(RFP, AMENDMENT));
  await page.getByRole("button", { name: "Create bid and send 2 documents" }).click();
  await expect(page.getByRole("button", { name: "Creating..." })).toBeVisible();

  // One file out and another in, while the button says so.
  await held(page).nth(0).getByRole("button", { name: "Remove" }).click();
  await addFiles(page, from(ANNEXURE));
  await expect(held(page)).toHaveCount(2);
  await expect(held(page).nth(0)).toContainText(AMENDMENT);
  await expect(held(page).nth(1)).toContainText(ANNEXURE);

  // Every field can be focused and none can be changed, by typing or by the
  // date field's own keys.
  for (const label of ["Bid name", "Client", "Tender number", "Estimated value in rupees"]) {
    const field = page.getByLabel(label);
    const before = await field.inputValue();
    await field.focus();
    await expect(field).toBeFocused();
    await page.keyboard.type("x");
    await expect(field).toHaveValue(before);
  }
  for (const label of ["Due date", "Time, IST"]) {
    const field = page.getByLabel(label);
    const before = await field.inputValue();
    await field.focus();
    await expect(field).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.type("1");
    await expect(field).toHaveValue(before);
  }

  letGo();
  const tenderId = await onTheBidPage(page, name);
  await expect(fileLines(page)).toHaveCount(2, { timeout: 60_000 });
  expect(await documentNames(page, tenderId)).toEqual([AMENDMENT, ANNEXURE].sort());
  expect(await apiGet<Bid>(page, `/tenders/${tenderId}`)).toMatchObject({ name });
});

test("an amount is not refused while it is typed, and nothing under it moves", async ({ page }) => {
  await onNewBid(page);
  const value = page.getByLabel("Estimated value in rupees");
  const preview = page.getByRole("group", { name: "How it will look on Home" });
  const refusal = page.locator(".form-field__error");
  const top = async () => (await preview.boundingBox())!.y;

  // Key by key. Nine of these eleven are not yet an amount.
  await value.focus();
  const tops: number[] = [];
  for (const key of "3,84,00,000") {
    await page.keyboard.type(key);
    await expect(refusal).toHaveCount(0);
    await expect(value).not.toHaveAttribute("aria-invalid", "true");
    tops.push(await top());
  }
  // From the first key to the last, the row under the form stays where it is.
  expect(new Set(tops).size).toBe(1);
  await expect(value).toHaveAccessibleDescription(
    "₹3,84,00,000 three crore eighty-four lakh rupees",
  );

  // Left part way through, it is refused then, as the field's error.
  await value.fill("");
  await value.pressSequentially("3,84,0");
  await expect(refusal).toHaveCount(0);
  await expect(value).toHaveAccessibleDescription("");
  await page.keyboard.press("Tab");
  await expect(refusal).toHaveText(
    "The commas are not where an amount has them. Write it like 3,84,00,000, or leave the commas out.",
  );
  await expect(value).toHaveAttribute("aria-invalid", "true");

  // Typed on, the refusal stays until the amount can be read, then goes.
  await value.focus();
  await page.keyboard.press("End");
  await page.keyboard.type("0");
  await expect(refusal).toHaveCount(1);
  await page.keyboard.type(",000");
  await expect(refusal).toHaveCount(0);
  await expect(value).toHaveAccessibleDescription(
    "₹3,84,00,000 three crore eighty-four lakh rupees",
  );
});

test("no answer, then a second try: one bid, not two, and nothing typed is lost", async ({
  page,
}) => {
  const { organizationId } = await onNewBid(page);
  const name = `Ring road toll system ${Date.now()}`;
  // The first create reaches the api, and its answer is lost on the way back.
  const keys: (string | undefined)[] = [];
  await page.route(CREATE, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length > 1) return route.fallback();
    expect((await route.fetch()).status()).toBe(201);
    await route.abort();
  });

  await page.getByLabel("Bid name").fill(name);
  await page.getByLabel("Client").fill("Highways Authority");
  await page.getByLabel("Estimated value in rupees").fill("5.2 crore");
  await addFiles(page, from(RFP));
  const create = page.getByRole("button", { name: "Create bid and send 1 document" });
  await create.click();

  await expect(page.getByRole("alert")).toHaveText(
    "TenderOS did not answer, so it is not known whether the bid was created. " +
      "What you typed and the files you added are still here. " +
      "Try again: the same details will not make a second bid.",
  );
  await expect(page).toHaveURL("/tenders/new");
  await expect(page.getByLabel("Bid name")).toHaveValue(name);
  await expect(page.getByLabel("Client")).toHaveValue("Highways Authority");
  await expect(page.getByLabel("Estimated value in rupees")).toHaveValue("5.2 crore");
  await expect(held(page)).toHaveCount(1);
  // The api has the bid already, and nothing was sent to it.
  expect(await bidsCalled(page, organizationId, name)).toHaveLength(1);

  await create.click();
  const tenderId = await onTheBidPage(page, name);

  // The same key both times, so the api answered with the first bid.
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  const made = await bidsCalled(page, organizationId, name);
  expect(made.map((bid) => bid.id)).toEqual([tenderId]);
  // And the file went to that bid.
  await expect(fileLines(page)).toHaveCount(1, { timeout: 60_000 });
  expect(await documentNames(page, tenderId)).toEqual([RFP]);
});

test("a try after something typed has changed carries a new key", async ({ page }) => {
  const { organizationId } = await onNewBid(page);
  const name = `School meals logistics ${Date.now()}`;
  // The first create never reaches the api.
  const keys: (string | undefined)[] = [];
  await page.route(CREATE, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length > 1) return route.fallback();
    await route.fulfill({
      status: 503,
      json: { error: { code: "SERVICE_UNAVAILABLE", message: "x" } },
    });
  });

  await page.getByLabel("Bid name").fill(name);
  await page.getByLabel("Client").fill("Education Departmnet");
  await page.getByRole("button", { name: "Create bid", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "TenderOS had a problem creating the bid (503). What you typed is still here. " +
      "Try again: the same details will not make a second bid.",
  );

  await page.getByLabel("Client").fill("Education Department");
  await page.getByRole("button", { name: "Create bid", exact: true }).click();
  const tenderId = await onTheBidPage(page, name);

  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBeTruthy();
  expect(keys[1]).not.toBe(keys[0]);
  const made = await bidsCalled(page, organizationId, name);
  expect(made.map((bid) => [bid.id, bid.client_name])).toEqual([
    [tenderId, "Education Department"],
  ]);
});

test.describe("by keyboard alone", () => {
  // Presses a key until focus is on the control with this role and name.
  async function keyTo(page: Page, stop: string, key = "Tab"): Promise<void> {
    for (let presses = 0; presses < 40; presses += 1) {
      await page.keyboard.press(key);
      const focused = page.locator(":focus");
      // On a date field's calendar button nothing matches :focus.
      if ((await focused.count()) !== 1) continue;
      if ((await focused.ariaSnapshot()).startsWith(`- ${stop}`)) return;
    }
    throw new Error(`${key} never reached ${stop}`);
  }

  // Opens the file chooser from the drop zone's button, as Enter does.
  async function chooseByKey(page: Page, files: string[]): Promise<void> {
    const chooser = page.waitForEvent("filechooser");
    await page.keyboard.press("Enter");
    await (await chooser).setFiles(files);
  }

  test("a bid is typed, its files added and removed, and it is created with no pointer", async ({
    page,
  }) => {
    await onNewBid(page);
    const name = `Museum ticketing ${Date.now()}`;

    await keyTo(page, 'textbox "Bid name"');
    await page.keyboard.type(name);
    await keyTo(page, 'textbox "Due date (optional)"');
    // The day and the month are equal, because a date field takes them in the
    // order of the computer's settings, which differs between a laptop in
    // India and CI.
    await page.keyboard.type("12122030");
    await expect(page.getByLabel("Due date")).toHaveAccessibleDescription(
      /days from now Thursday, 12 Dec 2030, time not set$/,
    );
    await keyTo(page, 'textbox "Estimated value in rupees (optional)"');
    await page.keyboard.type("50 lakh");
    await expect(page.getByLabel("Estimated value in rupees")).toHaveAccessibleDescription(
      "₹50,00,000 fifty lakh rupees",
    );
    // Leaving the date said it once, in words.
    await expect(said(page)).toContainText("Thursday, 12 Dec 2030, time not set.");

    await keyTo(page, 'button "browse"');
    await chooseByKey(page, from(RFP, AMENDMENT));
    await expect(held(page)).toHaveCount(2);

    // Remove, from the last file back: focus goes to the file that is left,
    // then to the drop zone once there is none.
    await keyTo(page, 'button "Remove"', "Shift+Tab");
    await expect(page.locator(":focus")).toHaveAccessibleDescription(AMENDMENT);
    await page.keyboard.press("Enter");
    await expect(held(page)).toHaveCount(1);
    await expect(page.locator(":focus")).toHaveAccessibleDescription(RFP);
    await page.keyboard.press("Enter");
    await expect(held(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "browse" })).toBeFocused();

    await chooseByKey(page, from(RFP));
    await expect(held(page)).toHaveCount(1);
    await keyTo(page, 'button "Create bid and send 1 document"');
    await page.keyboard.press("Enter");

    const tenderId = await onTheBidPage(page, name);
    await expect(fileLines(page)).toHaveCount(1, { timeout: 60_000 });
    const bid = await apiGet<Bid>(page, `/tenders/${tenderId}`);
    expect(bid).toMatchObject({ name, estimated_value: "5000000.00", due_time_set: false });
  });

  test("Enter with no name creates nothing, says so, and puts focus in the name", async ({
    page,
  }) => {
    await onNewBid(page);
    const creates: string[] = [];
    page.on("request", (request) => {
      if (isCreate(request)) creates.push(request.url());
    });

    await keyTo(page, 'textbox "Client (optional)"');
    await page.keyboard.type("City Transport");
    await page.keyboard.press("Enter");

    await expect(page.getByText("Give the bid a name.")).toBeVisible();
    await expect(page.getByLabel("Bid name")).toBeFocused();
    await expect(page.getByLabel("Client")).toHaveValue("City Transport");
    await expect(page).toHaveURL("/tenders/new");
    expect(creates).toEqual([]);
  });
});

test("a role that may not create a bid sees who can, and no form", async ({ page, trap }) => {
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Welcome, Asha." })).toBeVisible();
  const approver = await addPerson(page, trap, { role: "approver", name: "Meera Iyer" });
  const creates: string[] = [];
  approver.page.on("request", (request) => {
    if (isCreate(request)) creates.push(request.url());
  });

  await approver.page.goto("/tenders/new");
  await expect(approver.page.getByRole("heading", { name: "New bid" })).toBeVisible();
  await expect(
    approver.page.getByText(
      "Your role in Konark Infra Systems cannot start a bid. " +
        "Only a bid manager or an admin can start a bid. Ask one of them to start it. " +
        "Once it is created, it is on Home for you too.",
    ),
  ).toBeVisible();
  await expect(approver.page.getByLabel("Bid name")).toHaveCount(0);
  await expect(approver.page.getByRole("button", { name: /Create bid/ })).toHaveCount(0);
  await expect(approver.page.locator('input[type="file"]')).toHaveCount(0);

  await approver.page.getByRole("link", { name: "Back to Home" }).click();
  await expect(approver.page).toHaveURL("/");
  expect(creates).toEqual([]);
});
