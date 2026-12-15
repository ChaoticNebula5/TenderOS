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
