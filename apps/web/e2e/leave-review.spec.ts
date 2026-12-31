import type { Page, Route } from "@playwright/test";

import { DECISION, approve, gatesOf, panel, startBid, waitForReview } from "./support/bid.js";
import {
  COMPLIANCE_DONE,
  askToFinishCompliance,
  complianceBar,
  openCompliance,
} from "./support/compliance.js";
import { expect, test } from "./support/harnessTest.js";
import { addPerson, changeRole, registerPerson } from "./support/people.js";
import {
  HELD_MS,
  askToSendBack,
  finishRequirements,
  openRequirements,
  pageTitle,
  requirementsBar,
} from "./support/requirements.js";
import { isLiveProviderRun } from "./support/runWait.js";

// How a review's decision ends for the person who made it, whatever happened
// on the way (src/gates/): they left the page, somebody else was first, their
// role may not decide, or no answer came back. One bid on the fake stack,
// through its first three reviews, with three people.

const STREAM = /\/events\/stream/;

const line = (page: Page) => page.getByRole("region", { name: "How your decision ended" });
const goHome = async (page: Page) => {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL("/");
};

// Holds every decision this page sends until the test lets it go.
async function holdDecisions(page: Page) {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => (letGo = resolve));
  let sent = 0;
  await page.route(DECISION, async (route) => {
    sent += 1;
    await held;
    await route.continue();
  });
  return { letGo, sent: () => sent };
}

test("a person always learns how their decision on a review ended", async ({ page, trap }) => {
  test.setTimeout((isLiveProviderRun(process.env) ? 120 : 45) * 60_000);
  await registerPerson(page.context(), { name: "Asha Rao", organization: "Konark Infra Systems" });
  await page.goto("/");
  await page.getByRole("button", { name: "account: Asha Rao" }).waitFor();
  const meera = await addPerson(page, trap, { role: "bid_manager", name: "Meera Iyer" });
  const karan = await addPerson(page, trap, { role: "bid_manager", name: "Karan Bhatia" });
  const { name, tenderId } = await startBid(page);
  const bid = `/tenders/${tenderId}`;

  await waitForReview(page, tenderId, "requirement_review");

  // The bar has no buttons for a person who may not decide, so Karan may as they
  // press, and may not by the time the api is asked.
  await test.step("refused, after they left: the line says who can, and the note is kept", async () => {
    await openRequirements(karan.page, tenderId);
    const question = await askToSendBack(karan.page);
    await question.getByLabel("What to look at again").fill("Page 4 reads oddly.");
    const decisions = await holdDecisions(karan.page);
    await question.getByRole("button", { name: "Send back" }).click();
    await goHome(karan.page);
    await expect(line(karan.page)).toHaveCount(0);
    await changeRole(page, karan, "talent_reviewer");

    decisions.letGo();
    const refusal = "Your role cannot decide this review. Asha Rao or Meera Iyer can.";
    const words = `Requirement review on ${name}: ${refusal}`;
    await expect(line(karan.page)).toContainText(words);
    await expect(karan.page.getByRole("status").filter({ hasText: words })).toHaveCount(1);

    await line(karan.page).getByRole("link", { name: "Open the review" }).click();
    const theirs = requirementsBar(karan.page);
    await expect(theirs.getByRole("alert")).toHaveText(refusal);
    await expect(theirs).toContainText("Your note was not sent: Page 4 reads oddly.");
    await expect(theirs.getByRole("button")).toHaveCount(0);
    await expect(line(karan.page)).toHaveCount(0);
  });

  await test.step("no answer came back: it is shown as saved, and it is, once", async () => {
    // Without the stream, which would show the decision on its own.
    await page.route(STREAM, (route) => route.abort());
    await openRequirements(page, tenderId);
    const question = await askToSendBack(page);
    await question.getByLabel("What to look at again").fill("As discussed.");
    const keys: string[] = [];
    const loseAnswer = async (route: Route) => {
      keys.push(route.request().headers()["idempotency-key"]);
      await route.fetch();
      await route.abort("connectionreset");
    };
    await page.route(DECISION, loseAnswer);
    await question.getByRole("button", { name: "Send back" }).click();
    // The page reads its reviews on its own too, and may show this one decided
    // before the last attempt. What the page says counts after that.
    await expect.poll(() => keys.length, { timeout: 30_000 }).toBe(3);
    expect(new Set(keys).size).toBe(1);
    // The note stands in the page now, whether TenderOS still reads the tender
    // again or the review is open again already.
    await expect(question).toHaveCount(0);
    await expect(page.locator(".outcome__note")).toHaveText("As discussed.");
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);

    const theReviews = async () =>
      (await gatesOf(page, tenderId))
        .filter((gate) => gate.gate_type === "requirement_review")
        .map((gate) => [gate.status, gate.decided_by_name])
        .sort();
    await waitForReview(page, tenderId, "requirement_review");
    expect(await theReviews()).toEqual([
      ["changes_requested", "Asha Rao"],
      ["pending", null],
    ]);
    await page.unroute(DECISION, loseAnswer);
    await page.unroute(STREAM);

    await openRequirements(page, tenderId);
    const sentBack = "You sent this review back with this note:";
    await expect(page.getByRole("main")).toContainText(sentBack);
    await finishRequirements(page);
    expect(await theReviews()).toEqual([
      ["approved", "Asha Rao"],
      ["changes_requested", "Asha Rao"],
    ]);
  });

  await waitForReview(page, tenderId, "compliance_review");

  await test.step("left, came back, left again: one decision, and the line when it is saved", async () => {
    await openCompliance(page, tenderId);
    const question = await askToFinishCompliance(page);
    const decisions = await holdDecisions(page);
    await question.getByRole("button", { name: "Finish and move on" }).click();
    await goHome(page);

    // The Bid page has no tab strip: the step in its start-to-finish line is
    // the way to the review, and still a move inside the app.
    await page.getByRole("link", { name }).click();
    await page
      .getByRole("region", { name: "The bid, start to finish" })
      .getByRole("link", { name: "Compliance" })
      .click();
    // The bar opens on the question they answered.
    const finishing = question.getByRole("button", { name: "Finishing..." });
    await expect(finishing).toHaveAttribute("aria-busy", "true");
    await expect(question.getByRole("button", { name: "Not yet" })).toBeDisabled();
    // Longer than the bar takes no press for as a question opens, so that this one
    // is stopped by the decision that is on its way.
    await page.waitForTimeout(HELD_MS);
    await finishing.click({ force: true });
    await goHome(page);

    decisions.letGo();
    await expect(line(page)).toContainText(`Compliance review approved on ${name}.`);
    expect(decisions.sent()).toBe(1);

    await line(page).getByRole("link", { name: "Open the review" }).click();
    await expect(page).toHaveURL(`${bid}/compliance`);
    await expect(pageTitle(page)).toHaveText(COMPLIANCE_DONE);
    await expect(page.getByRole("main")).toContainText("You finished it today.");
    await expect(complianceBar(page)).toHaveCount(0);
    await expect(line(page)).toHaveCount(0);
    await page.unroute(DECISION);
  });

  await waitForReview(page, tenderId, "resource_selection");

  await test.step("two people at once: the second reads who was first, and goes on reading it", async () => {
    // Meera's page has not heard that the review is decided.
    await meera.page.route(STREAM, (route) => route.abort());
    await meera.page.goto(`${bid}/team`);
    const theirs = panel(meera.page, "Resource selection gate");
    await theirs.getByLabel("Notes (optional)").fill("The signalling lead is booked.");
    await page.goto(`${bid}/team`);
    const review = panel(page, "Resource selection gate");
    await approve(review).click();
    await expect(approve(review)).toBeHidden();

    await approve(theirs).click();
    const message = theirs.getByRole("alert");
    const words = /^Asha Rao had already approved this review, .+\. Your decision was not saved\.$/;
    await expect(message).toHaveText(words);
    await expect(theirs).toContainText("Your note was not sent: The signalling lead is booked.");
    await meera.page.waitForTimeout(10_000);
    await expect(message).toHaveText(words);
  });
});
