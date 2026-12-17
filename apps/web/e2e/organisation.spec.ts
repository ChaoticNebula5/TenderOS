import type { Browser, Page } from "@playwright/test";

import { expect, test } from "./support/harnessTest.js";
import type { Trap } from "./support/harnessTest.js";
import { addMember, addPerson, registerPerson } from "./support/people.js";

// The Organisation page against the running stack, with no made-up answers:
//   1. adding, changing a role and removing;
//   2. the two ways an email is refused;
//   3. the only admin, and two admins who both try to go;
//   4. what a member sees;
//   5. an admin giving the role up;
//   6. leaving, with another organisation to go to and without;
//   7. the person's own name.
// How each state looks and its Tab path are in harness.spec.ts, and what the
// page does when an answer is lost in src/routes/Organisation.test.tsx.

const HERE = "Konark Infra Systems";

// Asha Rao, the first admin of an organisation, on its page.
async function open(page: Page): Promise<{ email: string }> {
  const { email } = await registerPerson(page.context(), { name: "Asha Rao", organization: HERE });
  await page.goto("/organisation");
  await expect(row(page, "Asha Rao (you)")).toBeVisible();
  return { email };
}

// Meera Iyer, with an account and in no organisation but their own.
async function meeraSignsUp(browser: Browser, trap: Trap): Promise<{ page: Page; email: string }> {
  const context = await browser.newContext();
  await trap.watch(context);
  const { email } = await registerPerson(context, {
    name: "Meera Iyer",
    organization: "Meera's own",
  });
  return { page: await context.newPage(), email };
}

const row = (page: Page, name: string) => page.getByRole("listitem").filter({ hasText: name });
const roleOf = (page: Page, name: string) => page.getByLabel(`Role of ${name}`);
const count = (page: Page, people: string) =>
  expect(page.getByText(`${people} in this organisation.`)).toBeVisible();
const notice = (page: Page, words: string) => page.locator(".notice").filter({ hasText: words });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const spoken = (page: Page) => page.locator(".visually-hidden[role=status]");

async function add(page: Page, email: string, role: string): Promise<void> {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Role", { exact: true }).selectOption({ label: role });
  await button(page, "Add").click();
}

// Presses the row's own button, then the question's.
async function confirm(page: Page, name: string, press: string, question: string) {
  await row(page, name).getByRole("button", { name: press }).click();
  await page.getByRole("group", { name: question }).getByRole("button", { name: press }).click();
}

test("an admin adds someone, changes their role by keyboard and removes them", async ({
  page,
  browser,
  trap,
}) => {
  await open(page);
  await expect(page).toHaveTitle("Konark Infra Systems, TenderOS");
  const meera = await meeraSignsUp(browser, trap);

  await add(page, meera.email, "Bid manager");
  const added = "Meera Iyer is now here as a bid manager. TenderOS does not email them";
  await expect(notice(page, added)).toBeVisible();
  await expect(spoken(page)).toContainText(added);
  await count(page, "2 people");
  await expect(row(page, "Meera Iyer")).toContainText(meera.email);

  // Two arrow keys pass a role on the way, and nothing is saved until Enter.
  let writes = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH") writes += 1;
  });
  await roleOf(page, "Meera Iyer").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(roleOf(page, "Meera Iyer")).toHaveAccessibleDescription("Not saved yet");
  expect(writes).toBe(0);
  await page.keyboard.press("Tab");
  await expect(button(page, "Save role")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(notice(page, "Meera Iyer is now a talent reviewer.")).toBeVisible();
  await expect(roleOf(page, "Meera Iyer")).toBeFocused();
  expect(writes).toBe(1);

  // They see it on their own page, and lose it at their next request.
  await meera.page.goto("/organisation");
  await meera.page.getByRole("main").getByLabel("Organisation you are working in").selectOption({
    label: HERE,
  });
  await expect(row(meera.page, "Meera Iyer (you)")).toContainText("Talent reviewer");

  await confirm(page, "Meera Iyer", "Remove", "Remove Meera Iyer?");
  await expect(notice(page, "Meera Iyer was removed.")).toBeVisible();
  await expect(row(page, "Meera Iyer")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Members" })).toBeFocused();
  await count(page, "1 person");

  await meera.page.getByRole("link", { name: "Talent", exact: true }).click();
  await meera.page.goto("/organisation");
  await expect(meera.page.getByRole("heading", { level: 1 })).toHaveText("Meera's own");
  await page.reload();
  await count(page, "1 person");
});

test("an email with no account, and someone who is here already", async ({
  page,
  browser,
  trap,
}) => {
  const { email: own } = await open(page);
  const meera = await meeraSignsUp(browser, trap);
  const box = page.getByLabel("Email");

  await add(page, "nobody-has-this-address@example.com", "Approver");
  await expect(box).toHaveAccessibleDescription(
    "No TenderOS account uses this email. Ask them to sign up first. " +
      "If they have, check the spelling and the capital letters.",
  );
  await expect(box).toBeFocused();

  // Not a whole address to the api, though the browser would take it.
  await add(page, "meera@company", "Approver");
  await expect(box).toHaveAccessibleDescription(
    "Enter the whole address, such as name@company.in.",
  );

  await add(page, meera.email, "Approver");
  await expect(notice(page, "Meera Iyer is now here as an approver.")).toBeVisible();
  await add(page, meera.email, "Admin");
  await expect(box).toHaveAccessibleDescription("Meera Iyer is already here, as an approver.");
  await expect(roleOf(page, "Meera Iyer")).toHaveValue("approver");
  await add(page, own, "Approver");
  await expect(box).toHaveAccessibleDescription("That is your own email. You are already here.");
});

test("the only admin cannot go, and is told so when the page was out of date", async ({
  page,
  trap,
}) => {
  await open(page);
  const only = "You are the only admin, so you cannot leave or change your role.";
  const mine = row(page, "Asha Rao (you)");
  await expect(mine).toContainText(only);
  await expect(mine.getByRole("button")).toHaveCount(0);

  const meera = await addPerson(page, trap, { role: "admin", name: "Meera Iyer" });
  await page.reload();
  await expect(button(page, "Leave")).toBeVisible();
  await meera.page.goto("/organisation");
  await confirm(meera.page, "Meera Iyer (you)", "Leave", `Leave ${HERE}?`);
  await expect(meera.page.getByRole("heading", { level: 1 })).not.toHaveText(HERE);

  // Asha's page still shows two admins.
  await confirm(page, "Asha Rao (you)", "Leave", `Leave ${HERE}?`);
  await expect(
    notice(page, "Nothing was changed, because you are now the only admin."),
  ).toBeVisible();
  await expect(mine).toContainText(only);
  await expect(row(page, "Meera Iyer")).toHaveCount(0);
});

test("a member sees who is here and who to ask, and changes nothing", async ({ page, trap }) => {
  const { email } = await open(page);
  const meera = await addPerson(page, trap, { role: "approver", name: "Meera Iyer" });

  // From the account panel, the way a person gets there.
  await button(meera.page, "MI, account: Meera Iyer").click();
  await meera.page.getByRole("link", { name: "Organisation and your account" }).click();
  await expect(meera.page).toHaveURL("/organisation");
  await count(meera.page, "2 people");
  await expect(meera.page.getByText("Ask Asha Rao.")).toBeVisible();
  await expect(row(meera.page, "Asha Rao")).toContainText("Admin");
  await expect(meera.page.getByText(email)).toHaveCount(0);
  await expect(meera.page.getByLabel(/^Role/)).toHaveCount(0);
  for (const name of ["Remove", "Leave", "Add"]) {
    await expect(button(meera.page, name)).toHaveCount(0);
  }
  await expect(meera.page.getByRole("table")).toContainText(
    "ApproverCost check, compliance, team, pricing, final check, sign-off",
  );
  await expect(
    meera.page.getByText("Only a bid manager or an admin can start a bid."),
  ).toBeVisible();
});

test("an admin gives the role up, and sees what a member sees", async ({ page, trap }) => {
  await open(page);
  await addPerson(page, trap, { role: "admin", name: "Meera Iyer" });
  await page.reload();

  await roleOf(page, "Asha Rao").selectOption("approver");
  await button(page, "Save role").click();
  await expect(page.getByRole("group", { name: "Stop being an admin?" })).toBeVisible();
  await button(page, "Change my role").click();

  await expect(notice(page, "You are now an approver here.")).toBeVisible();
  await expect(page.getByText("Ask Meera Iyer.")).toBeVisible();
  await expect(page.getByLabel(/^Role/)).toHaveCount(0);
  await expect(button(page, "Add")).toHaveCount(0);
  await expect(row(page, "Asha Rao (you)")).toContainText("Approver");
});

test("leaving goes to another organisation, and the last one leaves none", async ({
  page,
  browser,
  trap,
}) => {
  const { email } = await open(page);
  await addPerson(page, trap, { role: "admin", name: "Meera Iyer" });

  // A second one, in which Asha is a bid manager.
  const vikram = await browser.newContext();
  await trap.watch(vikram);
  await registerPerson(vikram, { name: "Vikram Menon", organization: "Menon and Sons" });
  const theirs = await vikram.newPage();
  await theirs.goto("/organisation");
  await expect(row(theirs, "Vikram Menon (you)")).toBeVisible();
  await addMember(theirs, { email, role: "bid_manager" });

  await page.reload();
  await confirm(page, "Asha Rao (you)", "Leave", `Leave ${HERE}?`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Menon and Sons");
  await expect(notice(page, `You left ${HERE}. You are now in Menon and Sons.`)).toBeVisible();
  await expect(page).toHaveTitle("Menon and Sons, TenderOS");

  // Removed from that one too, by its admin, and then added again.
  await theirs.reload();
  await confirm(theirs, "Asha Rao", "Remove", "Remove Asha Rao?");
  await expect(notice(theirs, "Asha Rao was removed.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "You are not in an organisation",
  );
  await expect(page.getByText(email)).toBeVisible();
  await expect(page).toHaveTitle("Organisation, TenderOS");
  await button(page, "Check again").click();
  await expect(notice(page, "You are still in none.")).toBeVisible();

  await addMember(theirs, { email, role: "approver" });
  await button(page, "Check again").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Menon and Sons");
});

test("a person's new name is in the header and the list, and stays", async ({ page }) => {
  await open(page);
  const box = page.getByLabel("Your name, as others see it");
  await box.fill("Asha Rao 🇮🇳");
  await button(page, "Save name").click();

  await expect(notice(page, "Your name is saved.")).toBeVisible();
  await expect(row(page, "Asha Rao 🇮🇳 (you)")).toBeVisible();
  await expect(page.getByRole("button", { name: "account: Asha Rao 🇮🇳" })).toBeVisible();

  // 81 characters, as the api counts them. Nothing is sent.
  await box.fill("श".repeat(81));
  await button(page, "Save name").click();
  await expect(box).toHaveAttribute("aria-invalid", "true");
  await expect(box).toBeFocused();
  await page.reload();
  await expect(box).toHaveValue("Asha Rao 🇮🇳");
});
