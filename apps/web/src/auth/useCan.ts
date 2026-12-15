import type { PermissionAction } from "../api/client";
import { useAuth } from "./useAuth";

// Whether the person's role in the organisation being shown may take an
// action, from the list /auth/me gives. False until that list is known, when
// signed out and with no membership.
//
// It only decides what a screen shows. The api checks the role on every
// request, and an action the role may take can still be refused for one item:
// that answer is on the item (can_decide, allowed_decisions, can_rerun).
export function useCan(action: PermissionAction): boolean {
  const { meResponse, organizationId } = useAuth();
  const here = meResponse?.memberships.find((m) => m.organization_id === organizationId);
  return here?.actions.includes(action) ?? false;
}
