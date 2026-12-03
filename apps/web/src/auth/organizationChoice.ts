import type { MeMembership } from "../api/client";

// PR 48 (decision 0144, user Q1: remembered in the browser). Which of the
// person's organisations the app shows. Signing up always creates an
// organisation, so a colleague an admin adds belongs to two; before this the
// app showed whichever membership /auth/me listed first.
//
// The pick is remembered per browser and per person (the key holds the user
// id, so two people sharing a browser keep their own). A new browser starts
// at the first membership, the organisation the person joined first
// (/auth/me lists them in that order). Storage can be unavailable (a private
// window, blocked site data): every read and write is wrapped, and the app
// then simply starts at the first membership each time.

const KEY_PREFIX = "tenderos.organization.";

export function organizationKey(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

export function readRememberedOrganization(userId: string): string | null {
  try {
    return window.localStorage.getItem(organizationKey(userId));
  } catch {
    return null;
  }
}

export function rememberOrganization(userId: string, organizationId: string): void {
  try {
    window.localStorage.setItem(organizationKey(userId), organizationId);
  } catch {
    // Not remembered; the choice still holds for this page load.
  }
}

// The remembered organisation while the person still belongs to it, else the
// first membership (null with none). A removed member's remembered
// organisation is no longer one of theirs, so they land in their first.
export function pickOrganization(
  memberships: readonly MeMembership[],
  remembered: string | null,
): string | null {
  if (remembered !== null && memberships.some((m) => m.organization_id === remembered)) {
    return remembered;
  }
  return memberships[0]?.organization_id ?? null;
}
