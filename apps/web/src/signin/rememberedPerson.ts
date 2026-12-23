import type { MeResponse } from "../api/client";
import { signatory } from "./signatory";

// Who last signed in on this browser, so the sign-in page can greet them and
// draw their letter: display name, email and organisation name. Nothing else,
// and never a token, a bid or a price.
//
// - Written only once a sign-in or a sign-up has been accepted and the account
//   has been read, from the account and not from what was typed.
// - Sign out keeps it. A session lasts 7 days, so without it the page would
//   greet almost no one. "Not you?" on the page clears it.
// - The next person to sign in replaces it.
// - A tab that was signed out because somebody else signed in does not use it
//   (SignInScreen.tsx): it may be theirs by then, and the page would say who.
//
// Storage can be missing, full or blocked, and what is in it can be anything.
// Every read and write is wrapped, and an entry of another shape is no entry.

const KEY = "tenderos.last_person";

export interface RememberedPerson {
  email: string;
  // Null when the account's name is not one a person gave (signatory.ts).
  name: string | null;
  // Null for a person who belongs to no organisation.
  organisation: string | null;
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value);

export function readRememberedPerson(): RememberedPerson | null {
  try {
    const found: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "null");
    if (typeof found !== "object" || found === null) return null;
    const { email, name, organisation } = found as Record<string, unknown>;
    if (!isText(email) || !isTextOrNull(name) || !isTextOrNull(organisation)) return null;
    return { email, name, organisation };
  } catch {
    return null;
  }
}

export function rememberPerson({ email, name, organisation }: RememberedPerson): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ email, name, organisation }));
  } catch {
    // Not remembered; the next sign-in on this browser asks for the email.
  }
}

export function forgetPerson(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing can be read from it either.
  }
}

// The name of the organisation shown, or null for a person in none.
export function organisationShown(me: MeResponse, organizationId: string | null): string | null {
  const here = me.memberships.find((m) => m.organization_id === organizationId);
  // An older organisation may have a blank name: the api had no rule for it.
  return here?.organization_name.trim() || null;
}

// While a person is signed in, their entry follows a changed name and the
// organisation they moved to (useRememberedPersonFollows.ts). It changes an
// entry that is theirs and never makes one: that takes a sign-in.
//
// A name that differs from the one remembered was typed since, by the person,
// so it counts whatever it is. One that was not known at the sign-in is still
// not known while it is the same.
export function followAccount(me: MeResponse, organizationId: string | null): void {
  const entry = readRememberedPerson();
  if (entry === null || entry.email !== me.user.email) return;
  const next = {
    email: entry.email,
    name: entry.name === null ? signatory(me.user, entry) : me.user.display_name,
    organisation: organisationShown(me, organizationId),
  };
  if (next.name === entry.name && next.organisation === entry.organisation) return;
  rememberPerson(next);
}
