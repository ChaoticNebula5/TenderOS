import type { PermissionAction, RolePermissionsResponse } from "../api/client";
import { roleWords } from "../format/role";

// What the served role table says, in words. Every fact on the Organisation
// page about what a role may do is worked out here from GET
// /auth/role-permissions, so it changes when the api's table does.

// The review each action decides, in the order a bid comes to them.
const REVIEWS: readonly [PermissionAction, string][] = [
  ["review_requirements", "requirements"],
  ["approve_cost_budget", "cost check"],
  ["approve_compliance", "compliance"],
  ["select_resource", "team"],
  ["resolve_commercial_finding", "pricing"],
  ["decide_finding_resolution_gate", "final check"],
  ["final_readiness_approval", "sign-off"],
];

const startWithCapital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

// "Requirements, compliance", or "Every review, and who is in the organisation".
export function decides({ actions }: RolePermissionsResponse): string {
  const reviews = REVIEWS.filter(([action]) => actions.includes(action)).map(([, name]) => name);
  const all = reviews.length === REVIEWS.length;
  const named = all ? "every review" : reviews.join(", ");
  const people = actions.includes("manage_users_roles") ? "who is in the organisation" : "";
  return startWithCapital([named, people].filter(Boolean).join(", and ") || "nothing");
}

// "an approver", "a bid manager".
export function aRole(role: string): string {
  const words = roleWords(role).toLowerCase();
  return `${/^[aeiou]/.test(words) ? "an" : "a"} ${words}`;
}

// Who may start a bid: "Only a bid manager or an admin can start a bid." Null
// when no role may, which leaves nothing to say.
export function whoStartsABid(roles: readonly RolePermissionsResponse[]): string | null {
  const may = roles.filter((one) => one.actions.includes("create_bid")).map((one) => one.role);
  if (may.length === 0) return null;
  if (may.length === roles.length) return "Everyone can start a bid.";
  const named = may.map(aRole);
  const last = named.pop()!;
  const who = named.length > 0 ? `${named.join(", ")} or ${last}` : last;
  return `Only ${who} can start a bid.`;
}
