import { useEffect, useRef } from "react";
import { NavLink, useLocation } from "react-router-dom";
import type { MeResponse } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { Button } from "../components/ui/Button";
import { useDisclosure } from "../components/ui/useDisclosure";
import { initials } from "../format/initials";
import { roleWords } from "../format/role";
import { ThemeControl } from "../theme/ThemeControl";
import { OrganizationSwitch } from "./OrganizationSwitch";
import { useSignOut } from "./useSignOut";
import "./AccountMenu.css";

// The person's circle in the header, and the panel it opens: who they are, the
// way to the Organisation page, which organisation they are working in, the
// theme and Sign out. The last three are on that page too, the same parts.
//
// A disclosure, not an ARIA menu: a menu may hold only menu items, and this
// holds a list, three theme buttons and text. What opens and closes it is
// components/ui/useDisclosure.ts.

export function AccountMenu({ me }: { me: MeResponse }) {
  const { organizationId } = useAuth();
  const signOut = useSignOut();
  const { open, setOpen, button, hasFocus, wholeProps, buttonProps, panelId } = useDisclosure();
  const choosing = useRef(false);
  const { key: page } = useLocation();

  const name = me.user.display_name;
  const letters = initials(name);
  const here = me.memberships.find((m) => m.organization_id === organizationId);

  // The page under it changed, by Back or Forward for one: left open, the
  // panel would cover the new page. Focus inside it goes to the button, or it
  // would go with the panel. Choosing an organisation also changes the page,
  // and is the one change that leaves the panel open.
  useEffect(() => {
    if (choosing.current) {
      choosing.current = false;
      return;
    }
    if (hasFocus()) button.current?.focus();
    setOpen(false);
  }, [page, button, hasFocus, setOpen]);

  return (
    <div className="account" {...wholeProps}>
      <button
        {...buttonProps}
        className="account__button"
        // Starts with the letters it shows (WCAG 2.5.3, label in name).
        aria-label={`${letters}, account: ${name}`}
      >
        {letters}
      </button>

      {open && (
        <div id={panelId} className="account__panel">
          <div>
            <p className="account__name">{name}</p>
            {here && (
              <p className="account__role">
                {roleWords(here.role)} at {here.organization_name}
              </p>
            )}
          </div>

          {/* Marks itself as the current page when it is. */}
          <NavLink to="/organisation" className="account__link">
            Organisation and your account
          </NavLink>

          <OrganizationSwitch
            me={me}
            onLeavePage={() => {
              choosing.current = true;
            }}
          />

          <ThemeControl />

          <Button {...signOut}>Sign out</Button>
        </div>
      )}
    </div>
  );
}
