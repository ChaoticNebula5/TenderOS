import type { Page } from "@playwright/test";

import { apiGet, approve, panel, startBid, waitForReview } from "./support/bid.js";
import { expect, test } from "./support/harnessTest.js";
import { registerPerson } from "./support/people.js";
import { isLiveProviderRun, newestRun } from "./support/runWait.js";
import type { RunRow } from "./support/runWait.js";

// What a person changes on a real bid, and how a real bid ends, against the
// api on the stack. The words of every other case, and each way it can fail,
// are unit tests; how the pages look is harness.spec.ts's.

const largeLine = (page: Page) => page.locator("#bid-now-line");
const editDetails = (page: Page) => page.getByRole("link", { name: "Edit details" }).click();

test("a real bid: its deadline changed, withdrawn with its run going, opened again, sent in, and all of it in its history", async ({
  page,
}) => {
  test.setTimeout((isLiveProviderRun(process.env) ? 60 : 20) * 60_000);
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto("/");
  const { tenderId } = await startBid(page);
  const bid = `/tenders/${tenderId}`;
  // The run waits for a person now, so what the question says about it cannot
  // change under the test.
  await waitForReview(page, tenderId, "requirement_review");
  await page.goto(bid);

  await test.step("a deadline, typed", async () => {
    await editDetails(page);
    // The same day whichever of the two the computer reads first.
    await page.getByLabel("Due date").focus();
    await page.keyboard.type("12122030");
    const changing = page.getByRole("region", { name: "You are changing one thing" });
    await expect(changing).toContainText("12 Dec 2030, time not set");
    // The final check has not run yet, and reads the bid as it is by then.
    await expect(page.getByText("The final check")).toHaveCount(0);
    await page.getByRole("button", { name: "Save the change" }).click();
    await expect(page).toHaveURL(bid);
    await expect(largeLine(page)).toBeFocused();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toHaveCount(1);
    await expect(page.locator(".bid-head")).toContainText("12 Dec 2030");
  });

  await test.step("withdrawn: its run is cancelled first", async () => {
    await editDetails(page);
    await page.getByRole("button", { name: "Withdraw the bid" }).click();
    await expect(page.getByRole("group", { name: "Withdraw this bid?" })).toContainText(
      "Its run is waiting at the requirements review, so this cancels the run and closes that review.",
    );
    await page.getByRole("button", { name: "Withdraw it and cancel the run" }).click();
    await expect(page).toHaveURL(bid);
    await expect(largeLine(page)).toHaveText("You stepped back from this one, Asha.");
    await expect(largeLine(page)).toBeFocused();
    const run = newestRun(await apiGet<RunRow[]>(page, `${bid}/workflow-runs`))!;
    expect(run.status).toBe("cancelled");
  });

  await test.step("opened again, and marked submitted", async () => {
    await page.getByRole("button", { name: "Open the bid again" }).click();
    await expect(largeLine(page)).toHaveText("This run was cancelled.");
    await expect(largeLine(page)).toBeFocused();

    // No run is going and nothing is typed, so it asks nothing.
    await editDetails(page);
    await page.getByRole("button", { name: "We already sent it in" }).click();
    await expect(page).toHaveURL(bid);
    await expect(largeLine(page)).toHaveText("This bid is in, Asha.");
    await expect(page.locator(".bid-now")).toContainText("You marked it submitted");
  });

  await test.step("each of these is in the full history", async () => {
    await page.getByRole("link", { name: "Full history" }).click();
    await expect(page).toHaveURL(`${bid}/history`);
    // Rows a few minutes apart share an entry, and its sentence has the two
    // large ones: the rest are under it.
    const history = page.getByRole("main");
    for (const did of [
      "marked the bid submitted",
      "opened the bid again",
      "withdrew the bid",
      "cancelled the run",
      "edited the bid's details",
      "started a run",
      "added 5 documents",
      "created the bid",
    ]) {
      await expect(history).toContainText(did);
    }
    // Three of the five files by name, whichever three the api gave.
    await expect(history.getByText(/^\S+, \S+, \S+ and 2 more$/)).toBeVisible();
  });
});

const OLD_CHECK = "Run the final check again.";
// The Bid page's own words at the open sign-off.
const HAS_CHANGED = "The bid has changed since TenderOS last worked out what blocks the sign-off.";
const NOTHING_BLOCKS = "Nothing blocks the sign-off.";

// The reviews before the sign-off, each on its own page.
const REVIEWS = [
  ["requirement_review", "requirements", "Requirement review gate"],
  ["compliance_review", "compliance", "Compliance review gate"],
  ["resource_selection", "team", "Resource selection gate"],
  ["commercial_approval", "commercial", "Commercial approval gate"],
] as const;

// The final check's page, its check run again to its end.
async function checkAgain(page: Page, bid: string): Promise<void> {
  await page.goto(`${bid}/redteam`);
  const run = page.getByRole("button", { name: "Run red team" });
  await run.click();
  await expect(page.getByRole("button", { name: "Running..." })).toBeVisible();
  await expect(run).toBeVisible({ timeout: 120_000 });
}

// Whether the open sign-off says that the check is from before a change. That
// page opens on the report that was stored last, so a new one is asked for:
// what stands in the way of the sign-off now.
async function signOffSays(page: Page, bid: string, old: "old check" | "nothing"): Promise<void> {
  await page.goto(`${bid}/readiness`);
  await expect(approve(panel(page, "Final readiness gate"))).toBeVisible();
  await page.getByRole("button", { name: "Generate readiness report" }).click();
  await expect(page.getByText(/^Report for state version \d+/)).toBeVisible();
  const blocker = page.getByRole("main").getByText(OLD_CHECK);
  if (old === "old check") await expect(blocker.first()).toBeVisible();
  else await expect(blocker).toHaveCount(0);
}

// The two mandatory requirements this bid has no evidence for, and a role with
// nobody in it with the first. Left out, so that nothing but the final check
// can stand in the way of the sign-off.
async function leaveOutWhatHasNoEvidence(page: Page): Promise<void> {
  for (const code of ["STAFF-001", "TECH-001"]) {
    const row = page.getByRole("row").filter({ hasText: code });
    await row.getByRole("button", { name: "Reject" }).click();
    await expect(row.getByRole("button", { name: "Reject" })).toHaveCount(0);
  }
}

// The Bid page, by a report about the bid as it is.
async function readyToSignOff(page: Page, bid: string): Promise<void> {
  await page.goto(bid);
  await expect(largeLine(page)).toHaveText("Asha, the bid is ready to sign off.");
  await expect(page.locator(".bid-now")).toContainText(NOTHING_BLOCKS);
}

test("a new deadline during the final check, and after it: the sign-off is blocked until the check has run again", async ({
  page,
}) => {
  test.setTimeout((isLiveProviderRun(process.env) ? 120 : 45) * 60_000);
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto("/");
  const { tenderId } = await startBid(page);
  const bid = `/tenders/${tenderId}`;
  for (const [type, at, heading] of REVIEWS) {
    await waitForReview(page, tenderId, type);
    await page.goto(`${bid}/${at}`);
    if (at === "requirements") await leaveOutWhatHasNoEvidence(page);
    const review = panel(page, heading);
    await approve(review).click();
    await expect(approve(review)).toBeHidden({ timeout: 30_000 });
  }

  await test.step("typed while the check runs: it may not count", async () => {
    // Edit details reads the bid at the moment the check is running. Its own
    // read is made again until the api's answer says so, and gets that answer:
    // the check is short, and one more read could come after it.
    type WithRun = { run: { step: string } };
    const checking = async () => (await apiGet<WithRun>(page, bid)).run.step === "red_teaming";
    await page.route(
      (url) => url.pathname === `/api${bid}`,
      async (route) => {
        let answer = await route.fetch();
        const step = async () => {
          answer = await route.fetch();
          return ((await answer.json()) as WithRun).run.step;
        };
        await expect.poll(step, { intervals: [50], timeout: 120_000 }).toBe("red_teaming");
        await route.fulfill({ response: answer });
      },
      { times: 1 },
    );
    await page.goto(`${bid}/edit`);
    await page.getByLabel("Due date").fill("2030-12-12", { timeout: 130_000 });
    await expect(
      page.getByRole("heading", { name: "The final check may have to run again" }),
    ).toBeVisible();
    // Saved once the check is over. A save before the check has read the bid
    // would be counted, and which of the two comes first is not the test's.
    await expect.poll(checking, { timeout: 120_000 }).toBe(false);
    await page.getByRole("button", { name: "Save the change" }).click();
    await expect(page).toHaveURL(bid);
  });

  await waitForReview(page, tenderId, "final_readiness");
  await signOffSays(page, bid, "old check");
  await checkAgain(page, bid);
  await signOffSays(page, bid, "nothing");
  await readyToSignOff(page, bid);

  await test.step("changed at the open sign-off: it does not count any more", async () => {
    await page.goto(`${bid}/edit`);
    await page.getByLabel("Due date").fill("2030-12-13");
    await expect(
      page.getByRole("heading", { name: "The final check has to run again" }),
    ).toBeVisible();
    await expect(page.getByText("it blocks the sign-off that you have open.")).toBeVisible();
    await page.getByRole("button", { name: "Save the change" }).click();
    await expect(page).toHaveURL(bid);

    // The Bid page says so once aloud, and keeps it there with the way to the
    // check. It claims nothing of what blocks the sign-off now.
    const saved = "Saved. The final check has to run again before the sign-off.";
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toHaveText(saved);
    await expect(page.locator(".bid-notice")).toContainText(saved);
    await expect(largeLine(page)).toHaveText("Asha, the sign-off needs you.");
    await expect(largeLine(page)).toBeFocused();
    await expect(page.locator(".bid-now")).toContainText(HAS_CHANGED);
    await expect(page.getByText(NOTHING_BLOCKS)).toHaveCount(0);
    await page.reload();
    await expect(page.locator(".bid-now")).toContainText(HAS_CHANGED);
    await expect(page.getByText(saved)).toHaveCount(0);
  });

  await signOffSays(page, bid, "old check");
  await test.step("a report that counts the change: the Bid page has its blocker", async () => {
    await page.goto(bid);
    await expect(largeLine(page)).toHaveText("Asha, the sign-off needs you.");
    await expect(page.locator(".bid-now")).toContainText(OLD_CHECK);
    await expect(page.getByText(NOTHING_BLOCKS)).toHaveCount(0);
  });
  await checkAgain(page, bid);
  await signOffSays(page, bid, "nothing");
  await readyToSignOff(page, bid);
});
