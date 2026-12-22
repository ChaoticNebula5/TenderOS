// The small line under the letterhead: the domain of a work email, and nothing
// else is ever read from one. A person's or an organisation's name never comes
// from an email address, because an email often does not hold it.
//
// A public mail host says nothing about the bidder, so it is not shown. Whole
// hosts, not their first word: "live.someone.example" is a company's.

const PUBLIC_MAIL_HOSTS = new Set([
  "aol.com",
  "fastmail.com",
  "gmail.com",
  "gmx.com",
  "googlemail.com",
  "hotmail.co.in",
  "hotmail.com",
  "icloud.com",
  "live.com",
  "live.in",
  "mail.com",
  "me.com",
  "msn.com",
  "outlook.com",
  "outlook.in",
  "pm.me",
  "proton.me",
  "protonmail.com",
  "rediff.com",
  "rediffmail.com",
  "sify.com",
  "yahoo.co.in",
  "yahoo.com",
  "yahoo.in",
  "yandex.com",
  "ymail.com",
  "zoho.com",
  "zohomail.com",
  "zohomail.in",
]);

// Only a whole domain, so the line does not flicker while one is typed.
const DOMAIN = /^[^\s@.]+(\.[^\s@.]+)+$/;

// "gmail.c" and "gmail.co" on the way to gmail.com are whole domains too, and
// would be shown for two keys. So the start of a public host is not shown
// either, which a bidder whose own domain is one ("mail.co") pays for.
const mayBecomePublic = (domain: string) =>
  [...PUBLIC_MAIL_HOSTS].some((host) => host.startsWith(domain));

export function companyDomain(email: string): string | null {
  const parts = email.trim().toLowerCase().split("@");
  if (parts.length !== 2 || parts[0] === "") return null;
  const domain = parts[1];
  return DOMAIN.test(domain) && !mayBecomePublic(domain) ? domain : null;
}
