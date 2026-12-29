import { expect } from "@playwright/test";
import type { APIResponse, BrowserContext, Page } from "@playwright/test";

import type { Trap } from "./harnessTest.js";

// People for the specs, made through the API: the first person of an
// organization, and a second one added to it with a role, for the states a
// screen shows to someone who may look but not decide.

export type Role =
  | "admin"
  | "approver"
  | "bid_manager"
  | "commercial_reviewer"
  | "proposal_writer"
  | "solution_architect"
  | "talent_reviewer";

export type Person = { page: Page; name: string; email: string };

// Already an audited value in .secrets.baseline (golden-path.spec.ts's).
const TEST_USER_PHRASE = "correct horse battery staple 1";

async function answered(response: APIResponse, what: string): Promise<unknown> {
  if (!response.ok()) {
    throw new Error(`${what} answered ${response.status()}: ${await response.text()}`);
  }
  return response.json();
}

type Registered = { email: string; token: string; userId: string; organizationId: string };

// The key the app keeps a person's chosen organization under
// (src/auth/organizationChoice.ts).
const organizationKey = (userId: string) => `tenderos.organization.${userId}`;

// Registers a person, with an organization of their own as sign-up always
// makes one, and leaves this browser context signed in by its cookie.
export async function registerPerson(
  context: BrowserContext,
  { name, organization }: { name: string; organization: string },
): Promise<Registered> {
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `e2e-person-${unique}@example.com`;
  const response = await context.request.post("/api/auth/register", {
    headers: { "X-TenderOS-Client": "web" },
    data: {
      email,
      password: TEST_USER_PHRASE,
      organization_name: organization,
      display_name: name,
    },
  });
  const {
    access_token: token,
    organization_id: organizationId,
    user: { id: userId },
  } = (await answered(response, "Registering")) as {
    access_token: string;
    organization_id: string;
    user: { id: string };
  };
  return { email, token, userId, organizationId };
}

// Makes this context open on an organization while the person has not chosen
// one. The app opens on the remembered choice, else on the first membership
// /auth/me lists, which is ordered by when each was made, and the Docker VM's
// clock can step back between two of them. Every page of the context gets the
// script, before the app runs; it writes only when nothing is remembered, so a
// choice made in a test still holds after a reload.
async function startIn(context: BrowserContext, userId: string, organizationId: string) {
  await context.addInitScript(
    ({ key, value }) => {
      try {
        if (window.localStorage.getItem(key) === null) window.localStorage.setItem(key, value);
      } catch {
        // A page with no storage, such as about:blank, is not the app.
      }
    },
    { key: organizationKey(userId), value: organizationId },
  );
}

// Signs a registered person in to this browser without a page of the app: its
// cookie is theirs from here on, and no open tab has been told.
export async function logInUnseen(context: BrowserContext, email: string): Promise<void> {
  const response = await context.request.post("/api/auth/login", {
    headers: { "X-TenderOS-Client": "web" },
    data: { email, password: TEST_USER_PHRASE },
  });
  await answered(response, "Logging in");
}

// Signs them in on the sign-in page this tab shows. It asks for no email when
// this browser remembers whoever signed in last.
export async function logInOn(page: Page, email: string): Promise<void> {
  const password = page.getByLabel("Password");
  await password.waitFor();
  const notYou = page.getByRole("button", { name: "Not you?" });
  if (await notYou.isVisible()) await notYou.click();
  await page.getByLabel("Email").fill(email);
  await password.fill(TEST_USER_PHRASE);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

// Signs a new person up on the page itself, and waits for their Home.
export async function signUpOn(
  page: Page,
  { email, name, organization }: { email: string; name: string; organization: string },
): Promise<void> {
  await page.goto("/sign-up");
  await page.getByLabel("Organisation name").fill(organization);
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(TEST_USER_PHRASE);
  await page.getByRole("button", { name: "Create organisation" }).click();
  await expect(page).toHaveURL("/");
}

export type SignedInAs = "one organisation" | "two organisations";

// Signs a new person in to this browser context, for harness.spec.ts: Asha
// Rao, an admin of their own organisation, and in the other case a bid manager
// in a second one as well. Both are empty, and the app opens on their own.
export async function signInAs(context: BrowserContext, who: SignedInAs): Promise<void> {
  const {
    email,
    userId,
    organizationId: konark,
  } = await registerPerson(context, {
    name: "Asha Rao",
    organization: "Konark Infra Systems",
  });
  if (who === "one organisation") return;

  const other = await context.browser()!.newContext();
  const { token, organizationId } = await registerPerson(other, {
    name: "Vikram Menon",
    organization: "Vikram Menon's organisation",
  });
  const response = await other.request.post(`/api/organizations/${organizationId}/memberships`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { email, role: "bid_manager" },
  });
  await answered(response, "Adding a person to a second organisation");
  await other.close();
  await startIn(context, userId, konark);
}

type Me = {
  user: { id: string };
  memberships: { organization_id: string; organization_name: string; role: Role }[];
};

// The access token a signed-in page holds, and who it belongs to.
async function signedInAs(page: Page): Promise<{ token: string; me: Me }> {
  const token = await page.evaluate(() => sessionStorage.getItem("tenderos_access_token"));
  if (token === null) throw new Error("No one is signed in on this page.");
  const response = await page.request.get("/api/auth/me", {
    headers: { Authorization: `Bearer ${token}` },
  });
  return { token, me: (await answered(response, "Reading who is signed in")) as Me };
}

// The organization the page shows, with the token of the person on it.
async function organizationShown(page: Page) {
  const { token, me } = await signedInAs(page);
  const shown = await page.evaluate(
    (key) => localStorage.getItem(key),
    organizationKey(me.user.id),
  );
  const organization =
    me.memberships.find((membership) => membership.organization_id === shown) ?? me.memberships[0];
  return { token, organization };
}

// Gives a person another role in the organization the page shows. The person on
// the page has to be one of its admins.
export async function changeRole(page: Page, person: Person, role: Role): Promise<void> {
  const { token, organization } = await organizationShown(page);
  const { me } = await signedInAs(person.page);
  const response = await page.request.patch(
    `/api/organizations/${organization.organization_id}/members/${me.user.id}`,
    { headers: { Authorization: `Bearer ${token}` }, data: { role } },
  );
  await answered(response, `Changing a person's role to ${role}`);
}

// Adds an already registered person to the organization the page shows. The
// person on the page has to be one of its admins.
export async function addMember(
  page: Page,
  { email, role }: { email: string; role: Role },
): Promise<{ organizationName: string }> {
  const { token, organization } = await organizationShown(page);
  const response = await page.request.post(
    `/api/organizations/${organization.organization_id}/memberships`,
    { headers: { Authorization: `Bearer ${token}` }, data: { email, role } },
  );
  await answered(response, `Adding a person as ${role}`);
  return { organizationName: organization.organization_name };
}

// A second person in their own browser, added to the first person's
// organization with the role and looking at it. The trap watches their
// browser too, and closes it at the end of the test.
export async function addPerson(
  page: Page,
  trap: Trap,
  { role, name = "Second Person" }: { role: Role; name?: string },
): Promise<Person> {
  // Playwright gives it the config's settings, reduced motion among them.
  const context = await page.context().browser()!.newContext();
  await trap.watch(context);

  const { email } = await registerPerson(context, {
    name,
    organization: `${name}'s own organization`,
  });
  const { organizationName } = await addMember(page, { email, role });

  // They now belong to two organizations and the app opens on their own. The
  // role line changes with the pick, and the menu is closed again after it.
  const theirs = await context.newPage();
  await theirs.goto("/");
  const account = theirs.getByRole("button", { name: `account: ${name}` });
  await account.click();
  await theirs
    .getByLabel("Organisation you are working in")
    .selectOption({ label: organizationName });
  await expect(theirs.getByText(`at ${organizationName}`)).toBeVisible();
  await expect(theirs).toHaveURL("/");
  await account.click();
  return { page: theirs, name, email };
}
