import { useLocation, useNavigate } from "react-router-dom";
import type { MeResponse } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { SelectField } from "../components/ui/FormFields";
import { useAnnounce } from "./announce";

// The list of the person's organisations, in the account panel and on the
// Organisation page. A person in one organisation has nothing to choose, so it
// is not there.
//
// Choosing one opens its Home, so no screen of the last one stays open under it
// (PR 48). On the Organisation page it stays: that page is about whichever
// organisation is chosen. Either way focus stays on the list: on a closed list
// each arrow key chooses, and a person may be on their way to the next one.

const ORGANISATION_PAGE = "/organisation";

interface OrganizationSwitchProps {
  me: MeResponse;
  // Called just before the page changes, and not when it stays.
  onLeavePage?: () => void;
}

export function OrganizationSwitch({ me, onLeavePage }: OrganizationSwitchProps) {
  const { organizationId, selectOrganization } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const announce = useAnnounce();
  const stays = pathname === ORGANISATION_PAGE;

  if (me.memberships.length < 2) return null;

  function choose(nextId: string) {
    selectOrganization(nextId);
    if (!stays) {
      onLeavePage?.();
      // From Home it replaces the entry, so Back still goes back.
      navigate("/", { replace: pathname === "/" });
    }
    const next = me.memberships.find((m) => m.organization_id === nextId);
    if (next) announce(`Now in ${next.organization_name}`);
  }

  return (
    <SelectField
      label="Organisation you are working in"
      help={`Choosing one ${stays ? "shows it here" : "opens its Home page"}. TenderOS remembers the one you last picked.`}
      value={organizationId ?? ""}
      onChange={(event) => choose(event.target.value)}
    >
      {me.memberships.map((m) => (
        <option key={m.organization_id} value={m.organization_id}>
          {m.organization_name}
        </option>
      ))}
    </SelectField>
  );
}
