import { useEffect, useMemo } from "react";
import type { MeMembership } from "../api/client";
import { useAuth } from "../auth/useAuth";
import type { Actions } from "../home/bidState";

// A bid's address shows the bid's own organisation. A colleague's link to a
// bid in the person's other organisation switches the shell to it and
// remembers it, so the Bids list behind the page is that organisation's.
// selectOrganization ignores an organisation the person is not in; the bid's
// own read has answered 403 for them by then.
//
// What the person may do is read from their membership of the bid's
// organisation, not from the organisation the shell has selected (useCan):
// the switch takes a render to land, and for that render useCan would answer
// for the wrong organisation. Read this way there is no such moment.
//
// One hook, for the Bid page and for the bar of the bid pages not yet rebuilt
// (shell/TenderLayout.tsx).

const NOTHING: Actions = new Set();

export interface InBidOrganisation {
  // Null until the bid is read, and when the person is not in its organisation.
  membership: MeMembership | null;
  actions: Actions;
}

export function useBidOrganisation(organizationId: string | null): InBidOrganisation {
  const { meResponse, selectOrganization } = useAuth();
  useEffect(() => {
    if (organizationId !== null) selectOrganization(organizationId);
  }, [organizationId, selectOrganization]);

  const membership =
    meResponse?.memberships.find((one) => one.organization_id === organizationId) ?? null;
  const actions: Actions = useMemo(
    () => (membership === null ? NOTHING : new Set(membership.actions)),
    [membership],
  );
  return { membership, actions };
}
