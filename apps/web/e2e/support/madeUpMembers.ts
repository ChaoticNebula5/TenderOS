import type { Page } from "@playwright/test";

import type { Role } from "./people.js";

// The members of an organisation, made up in this browser, so that a state of
// the Organisation page does not need six people signed up on the server. Who
// is signed in, the roles and everything else are the real api's.
// organisation.spec.ts uses no made-up answer.

type Someone = { name: string; role: Role; email?: string };

// In the order the api gives, which is by name. The person signed in is Asha
// Rao, and comes first.
const COLLEAGUES: Someone[] = [
  { name: "Karan Bhatia", role: "talent_reviewer" },
  { name: "Meera Iyer", role: "approver" },
  { name: "Neha Joshi", role: "proposal_writer" },
  { name: "Priya Nair", role: "commercial_reviewer" },
  { name: "Sunil Kapoor", role: "bid_manager" },
  { name: "Vikram Menon", role: "solution_architect" },
];
export const WITH_ANOTHER_ADMIN = COLLEAGUES.map((one) =>
  one.name === "Sunil Kapoor" ? { ...one, role: "admin" as const } : one,
);

// A name may have 80 characters, and an address 64 before its @. The second
// name has no space in it.
export const LONG_NAMES: Someone[] = [
  {
    name: "प्रौद्योगिकी विश्वविद्यालय क्षेत्रीय कार्यालय श्रीमती लक्ष्मीनारायण कृष्णमूर्ति",
    role: "approver",
    email: "lakshmi.narayan@example.com",
  },
  {
    name: "சுப்பிரமணியன்வேங்கடராமன்கிருஷ்ணமூர்த்திஇராமச்சந்திரன்பாலசுப்பிரமணியம்கோபாலன்ராமன",
    role: "commercial_reviewer",
    email: `${"one-address-with-no-space-in-it-".repeat(2)}@example.com`,
  },
];

type Me = {
  user: { id: string; display_name: string; email: string };
  memberships: { role: Role; actions: string[] }[];
};

// Opens the page again with these people beside Asha.
export async function showMembers(
  page: Page,
  {
    others = COLLEAGUES,
    role = "admin",
    inNone = false,
    answers = "members",
  }: {
    others?: Someone[];
    // Asha's own.
    role?: Role;
    // Asha is in no organisation.
    inNone?: boolean;
    // What reading the list comes to. "never" leaves it loading.
    answers?: "members" | "never" | "fails";
  } = {},
): Promise<void> {
  let asha: Me["user"];
  await page.route("**/api/auth/me", async (route) => {
    const response = await route.fetch();
    const me = (await response.json()) as Me;
    asha = me.user;
    const [here, ...more] = me.memberships;
    const mine = { ...here, role, actions: role === "admin" ? here.actions : [] };
    await route.fulfill({ response, json: { ...me, memberships: inNone ? [] : [mine, ...more] } });
  });
  await page.route("**/api/organizations/*/members", async (route) => {
    if (answers === "never") return;
    if (answers === "fails") return route.fulfill({ status: 500, json: {} });
    const everyone: Someone[] = [{ name: asha.display_name, role }, ...others];
    const json = everyone.map((one, i) => ({
      user_id: i === 0 ? asha.id : `made-up-${i}`,
      display_name: one.name,
      role: one.role,
      // For an admin only, as the api has it.
      email:
        role === "admin"
          ? (one.email ?? `${one.name.toLowerCase().replace(" ", ".")}@konarkinfra.in`)
          : null,
    }));
    await route.fulfill({ json });
  });

  await page.reload();
  if (inNone) return page.getByRole("button", { name: "Check again" }).waitFor();
  await page.getByRole("region", { name: "What each role can do" }).waitFor();
  if (answers === "members") {
    await page.getByText(`${others.length + 1} people in this organisation.`).waitFor();
  }
}
