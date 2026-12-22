import type { RememberedPerson } from "./rememberedPerson";

// The name the letter is signed with, that greets the person, and that this
// browser remembers.
//
// It is the account's display name, but for one case. Migration 052 gave each
// older account with no name the part of its email before the "@", and nothing
// records which. Such a name was never given by anyone, so a letter is not
// signed with it: a display name that is exactly that part counts as not known
// (null). A name somebody typed always counts, also when it happens to be the
// same: at sign-up it was typed a moment ago (SignInScreen.tsx uses it as it
// is), and later this browser remembers that it was.

// What the migration wrote: left(split_part(email, '@', 1), 80).
const LONGEST = 80;

function isFromEmail(displayName: string, email: string): boolean {
  const local = [...email.split("@")[0]].slice(0, LONGEST).join("");
  return displayName === local;
}

export function signatory(
  account: { display_name: string; email: string },
  remembered: RememberedPerson | null,
): string | null {
  const { display_name: name, email } = account;
  if (!isFromEmail(name, email)) return name;
  return remembered?.email === email && remembered.name === name ? name : null;
}
