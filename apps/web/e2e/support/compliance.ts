import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { apiGet, waitForReview } from "./bid.js";
import {
  HELD_MS,
  askInBar,
  everyOneIsIn,
  openRowIn,
  pageTitle,
  pressInRow,
  requirementsBar,
  rowIn,
} from "./requirements.js";

// The Compliance page of a real bid (routes/Compliance.tsx), as the specs that
// have to get past its review use it: an answer opened and changed, all the met
// ones confirmed, and the review finished. Its list and its bar are the
// Requirements page's own, so what finds a row and what waits out the half second
// after a question opens is requirements.ts's.

// The one bar both pages have, "Finish the review".
export const complianceBar = requirementsBar;

export const answers = (page: Page): Locator =>
  page.getByRole("group", { name: "Requirements and their answers" });
export const answerRow = (page: Page, code: string): Locator => rowIn(answers(page), code);
export const openAnswer = (page: Page, code: string): Promise<Locator> =>
  openRowIn(answers(page), code);
export const everyAnswerIsHere = (page: Page, tenderId: string): Promise<string[]> =>
  everyOneIsIn(answers(page), tenderId);

export const finishButton = (page: Page): Locator =>
  complianceBar(page).getByRole("button", { name: "Finish review" });

// The review is open by the api, and the person on this page can finish it.
export async function openCompliance(page: Page, tenderId: string): Promise<void> {
  await waitForReview(page, tenderId, "compliance_review");
  await page.goto(`/tenders/${tenderId}/compliance`);
  await expect(
    finishButton(page),
    "the API shows the compliance review open, so its page must offer to finish it",
  ).toBeVisible({ timeout: 30_000 });
}

// The sheets of the open row, beside the list on a wide window. The group round
// both, "What they ask, and what you have", has their names in its own.
const sheet = (within: Page | Locator, name: string): Locator =>
  within.getByRole("group", { name, exact: true });
export const theyAsk = (within: Page | Locator): Locator => sheet(within, "They ask");
export const youHave = (within: Page | Locator): Locator => sheet(within, "You have");
export const nothingYet = (within: Page | Locator): Locator =>
  sheet(within, "You have nothing yet");

// The form in the place of an open row's buttons, once it takes a press.
export async function openForm(row: Locator): Promise<Locator> {
  const form = row.getByRole("group", { name: "Change the answer" });
  await pressInRow(row, "Change the answer", form);
  await row.page().waitForTimeout(HELD_MS);
  return form;
}

// The button under the heading of the met ones, and its question.
export const confirmAllButton = (page: Page): Locator =>
  answers(page).getByRole("button", { name: /^Confirm (both|all \w+|the other \w+)$/ });
export async function askToConfirmAll(page: Page): Promise<Locator> {
  await confirmAllButton(page).click();
  const question = answers(page).getByRole("group", { name: /as met\?$/ });
  await expect(question).toBeVisible();
  await page.waitForTimeout(HELD_MS);
  return question;
}
export const yesTo = (question: Locator): Locator =>
  question.getByRole("button", { name: /^Confirm / });

// The codes that this page and the sign-off's own report say block the sign-off,
// each in the order of the alphabet. On the page they are the rows under the chip,
// which is not there while nothing blocks.
export async function codesThatBlock(page: Page, tenderId: string): Promise<string[]> {
  await page.goto(`/tenders/${tenderId}/compliance`);
  const codes = await everyAnswerIsHere(page, tenderId);
  const chip = page.getByRole("button", { name: /^Block the sign-off \d+$/ });
  if ((await chip.count()) === 0) return [];
  const count = Number(/\d+$/.exec((await chip.textContent())!)![0]);
  await chip.click();
  await expect(answers(page).getByRole("listitem")).toHaveCount(count);
  const here: string[] = [];
  for (const code of codes) {
    if ((await answerRow(page, code).count()) > 0) here.push(code);
  }
  return here;
}
// Those of domain/compliance_look.py. The report has others, about other things.
const ABOUT_AN_ANSWER = [
  "unresolved_mandatory_requirement",
  "mandatory_requirement_not_met",
  "compliance_decision_predates_edit",
  "reopened_compliance_decision",
  "compliant_decision_without_valid_evidence",
];
export async function codesInReport(page: Page, tenderId: string): Promise<string[]> {
  type Report = { blockers: { category: string; labels: { requirement_code?: string } }[] };
  const { blockers } = await apiGet<Report>(page, `/tenders/${tenderId}/readiness`);
  const codes = blockers
    .filter(({ category }) => ABOUT_AN_ANSWER.includes(category))
    .map(({ labels }) => labels.requirement_code!);
  return [...new Set(codes)].sort();
}

export const askToFinishCompliance = (page: Page): Promise<Locator> =>
  askInBar(page, "Finish review", "Finish the compliance review?");
export const askToSendComplianceBack = (page: Page): Promise<Locator> =>
  askInBar(page, "Send back", "Send it back for another check?");

// Which of the two depends on whether every answer has somebody's yes.
export const COMPLIANCE_DONE = /^(The compliance review is finished|The answers are confirmed)\.$/;

// The title says so only from the api's answer, so the decision is saved when
// this returns. `says`: words the question must have.
export async function finishCompliance(page: Page, says = ""): Promise<void> {
  const question = await askToFinishCompliance(page);
  await expect(question).toContainText(says);
  await question.getByRole("button", { name: "Finish and move on" }).click();
  await expect(pageTitle(page)).toHaveText(COMPLIANCE_DONE, { timeout: 30_000 });
  await expect(complianceBar(page)).toHaveCount(0);
}
