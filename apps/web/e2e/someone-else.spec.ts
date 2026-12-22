import type { Page } from "@playwright/test";

import {
  DECISION,
  apiGet,
  approve,
  gatesOf,
  panel,
  startBid,
  waitForReview,
} from "./support/bid.js";
import { expect, settle, test } from "./support/harnessTest.js";
import { addPerson, logInOn, logInUnseen, registerPerson } from "./support/people.js";
import { isLiveProviderRun, newestRun } from "./support/runWait.js";
import type { RunRow } from "./support/runWait.js";

// Two people on one browser, whose tabs share the refresh cookie. A tab acts
// for the person it shows: when somebody else signs in, it signs out and says
// so, and nothing it sends goes out as them.

const SENTENCE = "You were signed out of this tab because someone else signed in on this browser.";
const REFRESH = "/api/auth/refresh";

const account = (page: Page, name: string) =>
  page.getByRole("button", { name: `account: ${name}` });
const pathOf = (url: string) => new URL(url).pathname;

// Whose token this is, as the API reads it. Compared, never printed.
const personIn = (token: string): string =>
  JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).user_id;

// Makes the tab's token one the API refuses, as it does an expired one, and
// still the same person's. Then presses the button, if one is given, before any
// other request of the page can find out.
async function spoilToken(page: Page, press?: ReturnType<typeof approve>): Promise<void> {
  const button = await press?.elementHandle();
  await page.evaluate((pressed) => {
    const key = "tenderos_access_token";
    const [head, claims] = sessionStorage.getItem(key)!.split(".");
    sessionStorage.setItem(key, `${head}.${claims}.refused`);
    (pressed as HTMLElement | null | undefined)?.click();
  }, button);
}

test("a decision is never sent as whoever signed in since", async ({ page, trap }) => {
  test.setTimeout((isLiveProviderRun(process.env) ? 60 : 20) * 60_000);
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto("/");
  await account(page, "Asha Rao").waitFor();
  // A bid manager in Asha's organisation, who may decide the review too. They
  // have a browser of their own, and sign in on Asha's as well.
  const meera = await addPerson(page, trap, { role: "bid_manager", name: "Meera Iyer" });
  const { tenderId } = await startBid(page);
  await waitForReview(page, tenderId, "requirement_review");

  const requirements = `/tenders/${tenderId}/requirements`;
  const theReview = async (from: Page) => {
    const gates = await gatesOf(from, tenderId);
    return gates
      .filter((gate) => gate.gate_type === "requirement_review")
      .map((gate) => [gate.status, gate.decided_by_name]);
  };
  // The people in the run's history.
  const history = async (from: Page) => {
    const run = newestRun(await apiGet<RunRow[]>(from, `/tenders/${tenderId}/workflow-runs`))!;
    const events = await apiGet<{ actor_name: string | null }[]>(
      from,
      `/workflow-runs/${run.id}/events`,
    );
    return events.map((event) => event.actor_name);
  };

  await page.goto(requirements);
  const review = panel(page, "Requirement review gate");
  await review.getByLabel("Notes (optional)").fill("Page 4 reads well.");
  const asha = personIn(
    (await page.evaluate(() => sessionStorage.getItem("tenderos_access_token")))!,
  );
  const decisions: string[] = [];
  page.on("request", (request) => {
    if (!DECISION.test(pathOf(request.url()))) return;
    const token = request.headers().authorization.replace("Bearer ", "");
    decisions.push(personIn(token) === asha ? "Asha Rao" : "somebody else");
  });

  await test.step("Asha's tab signs out, and says why, also after a reload", async () => {
    await logInUnseen(page.context(), meera.email);
    const refreshed = page.waitForResponse((answer) => pathOf(answer.url()) === REFRESH);
    await spoilToken(page, approve(review));
    // The refresh worked, and brought Meera's token.
    expect((await refreshed).status()).toBe(200);
    await expect(page.getByText(SENTENCE)).toBeVisible();
    await expect(page).toHaveURL("/sign-in");

    const asked: string[] = [];
    page.on("request", (request) => asked.push(pathOf(request.url())));
    await page.reload();
    await expect(page.getByText(SENTENCE)).toBeVisible();
    await settle(page);
    expect(asked.filter((at) => at.startsWith("/api/"))).toEqual([]);
  });

  await test.step("Meera stays signed in, with the cookie Asha's tab rotated", async () => {
    const theirs = await page.context().newPage();
    await theirs.goto("/");
    await expect(account(theirs, "Meera Iyer")).toBeVisible();

    const refreshed = theirs.waitForResponse((answer) => pathOf(answer.url()) === REFRESH);
    await spoilToken(theirs);
    await theirs.reload();
    expect((await refreshed).status()).toBe(200);
    await expect(account(theirs, "Meera Iyer")).toBeVisible();
    await expect(page.getByText(SENTENCE)).toBeVisible();
  });

  await test.step("the review is open, and nothing is recorded as Meera", async () => {
    expect(decisions).toEqual(["Asha Rao"]);
    expect(await theReview(meera.page)).toEqual([["pending", null]]);
    expect(await history(meera.page)).not.toContain("Meera Iyer");

    // Had they decided it, both would say so.
    await meera.page.goto(requirements);
    const theirs = panel(meera.page, "Requirement review gate");
    await approve(theirs).click();
    await expect(approve(theirs)).toBeHidden();
    expect(await theReview(meera.page)).toEqual([["approved", "Meera Iyer"]]);
    expect(await history(meera.page)).toContain("Meera Iyer");
  });
});

test("a sign-in by somebody else signs the other tabs out at once", async ({ page, context }) => {
  const elsewhere = await context.browser()!.newContext();
  const register = (name: string) =>
    registerPerson(elsewhere, { name, organization: `${name}'s organisation` });
  const asha = await register("Asha Rao");
  const meera = await register("Meera Iyer");
  await elsewhere.close();

  // Meera's tab is on the sign-in page before Asha signs in. One opened after
  // that would open signed in as Asha.
  const theirs = await context.newPage();
  await theirs.goto("/sign-in");
  await page.goto("/sign-in");
  await logInOn(page, asha.email);
  await expect(account(page, "Asha Rao")).toBeVisible();
  await expect(theirs.getByLabel("Email")).toBeVisible();
  await expect(theirs.getByText(SENTENCE)).toHaveCount(0);

  await page.waitForLoadState("networkidle");
  const asked: string[] = [];
  page.on("request", (request) => asked.push(pathOf(request.url())));
  await logInOn(theirs, meera.email);
  await expect(page.getByText(SENTENCE)).toBeVisible();
  await expect(page).toHaveURL("/sign-in");
  expect(asked).toEqual([]);

  await expect(account(theirs, "Meera Iyer")).toBeVisible();
  // This browser remembers Meera now. Asha's tab does not say so, also when it
  // reads the browser again.
  await page.reload();
  await expect(page.getByText(SENTENCE)).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");
  await expect(page.locator("body")).not.toContainText("Meera");
  const talent = theirs.getByRole("navigation", { name: "Main" }).getByRole("link", {
    name: "Talent",
  });
  await talent.click();
  await expect(theirs).toHaveURL("/talent");
  await expect(theirs.getByRole("heading", { name: "Talent and knowledge library" })).toBeVisible();

  // And back: it is the same for whoever signs in next.
  await logInOn(page, asha.email);
  await expect(account(page, "Asha Rao")).toBeVisible();
  await expect(page.getByText(SENTENCE)).toHaveCount(0);
  await expect(theirs.getByText(SENTENCE)).toBeVisible();
  await expect(theirs).toHaveURL("/sign-in");
});
