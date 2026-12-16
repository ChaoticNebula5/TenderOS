import type { MeMembership, MeResponse, UserResponse } from "../api/client";

// Tests only: the signed-in person /auth/me answers with, so a field the API
// adds to it is added to the tests in one place. Every value is made up.
// `actions` is empty unless a test is about what a role may do.

export function membership(overrides: Partial<MeMembership> = {}): MeMembership {
  return {
    organization_id: "org-1",
    organization_name: "Example Org",
    role: "bid_manager",
    actions: [],
    ...overrides,
  };
}

const base64url = (claims: object) =>
  btoa(JSON.stringify(claims)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// An access token shaped as the api's are, signed by nobody. For
// client.startSession(), where a test needs somebody to be signed in. Another
// `issued` is another token for the same person, as a refresh gives.
export function accessTokenOf(userId: string, issued = 0): string {
  const claims = { user_id: userId, token_type: "access", iat: issued };
  return `${base64url({ alg: "none" })}.${base64url(claims)}.unsigned`;
}

// With no memberships given, the person belongs to one organisation.
export function person(
  user: Partial<UserResponse> = {},
  memberships: MeMembership[] = [membership()],
): MeResponse {
  return {
    user: {
      id: "u1",
      email: "person@example.com",
      display_name: "Pat Person",
      is_active: true,
      ...user,
    },
    memberships,
  };
}
