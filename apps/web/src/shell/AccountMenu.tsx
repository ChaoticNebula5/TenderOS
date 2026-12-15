import { useEffect, useId, useRef, useState } from "react";
import type { FocusEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { MeResponse } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { Button } from "../components/ui/Button";
import { SelectField } from "../components/ui/FormFields";
import { initials } from "../format/initials";
import { roleWords } from "../format/role";
import { ThemeControl } from "../theme/ThemeControl";
import { useAnnounce } from "./announce";
import "./AccountMenu.css";

// The person's circle in the header, and the panel it opens: who they are,
// which organisation they are working in, the theme and Sign out.
//
// A disclosure, not an ARIA menu: a menu may hold only menu items, and this
// holds a list, three theme buttons and text. The panel comes right after its
// button and is on the page only while open, so Tab walks into it and on.

export function AccountMenu({ me }: { me: MeResponse }) {
  const { organizationId, selectOrganization, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const account = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const choosing = useRef(false);
  const id = useId();
  const navigate = useNavigate();
  const { pathname, key: page } = useLocation();
  const announce = useAnnounce();

  const name = me.user.display_name;
  const letters = initials(name);
  const here = me.memberships.find((m) => m.organization_id === organizationId);

  // Escape, and a press anywhere else. A list that is itself open keeps its
  // first Escape to close with: the browser sends the page no key then.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!account.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  // The page under it changed, by Back or Forward for one: left open, the
  // panel would cover the new page. Focus inside it goes to the button, or it
  // would go with the panel. Choosing an organisation also changes the page,
  // and is the one change that leaves the panel open.
  useEffect(() => {
    if (choosing.current) {
      choosing.current = false;
      return;
    }
    if (account.current?.contains(document.activeElement)) button.current?.focus();
    setOpen(false);
  }, [page]);

  // Focus moved to another control: left open, the panel would cover it.
  // Focus that went nowhere (another window, the page body) leaves it open.
  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    const next = event.relatedTarget;
    if (next === null || next === document.body || event.currentTarget.contains(next)) return;
    setOpen(false);
  }

  // Opens the other organisation's Home, so no screen of the last one stays
  // open under it (PR 48). The panel stays open and focus stays on the list: on
  // a closed list each arrow key chooses, and a person may be on their way to
  // the next one. From Home it replaces the entry, so Back still goes back.
  function handleOrganizationChange(nextId: string) {
    selectOrganization(nextId);
    choosing.current = true;
    navigate("/", { replace: pathname === "/" });
    const next = me.memberships.find((m) => m.organization_id === nextId);
    if (next) announce(`Now in ${next.organization_name}`);
  }

  // logout() can take up to 5 s (client.ts) and resolves whether or not the
  // server call worked. It ends the session, and RequireAuth then lands on
  // /login: this does not navigate itself, because the router's update would
  // race RequireAuth's redirect, and the redirect would win (plan item 39).
  async function handleSignOut() {
    setSigningOut(true);
    await logout();
    setSigningOut(false);
  }

  return (
    <div className="account" ref={account} onBlur={handleBlur}>
      <button
        ref={button}
        type="button"
        className="account__button"
        aria-expanded={open}
        aria-controls={open ? `${id}-panel` : undefined}
        // Starts with the letters it shows (WCAG 2.5.3, label in name).
        aria-label={`${letters}, account: ${name}`}
        onClick={() => setOpen(!open)}
      >
        {letters}
      </button>

      {open && (
        <div id={`${id}-panel`} className="account__panel">
          <div>
            <p className="account__name">{name}</p>
            {here && (
              <p className="account__role">
                {roleWords(here.role)} at {here.organization_name}
              </p>
            )}
          </div>

          {me.memberships.length >= 2 && (
            <SelectField
              label="Organisation you are working in"
              help="Choosing one opens its Home page. TenderOS remembers the one you last picked."
              value={organizationId ?? ""}
              onChange={(event) => handleOrganizationChange(event.target.value)}
            >
              {me.memberships.map((m) => (
                <option key={m.organization_id} value={m.organization_id}>
                  {m.organization_name}
                </option>
              ))}
            </SelectField>
          )}

          <ThemeControl />

          <Button busy={signingOut} busyLabel="Signing out..." onClick={() => void handleSignOut()}>
            Sign out
          </Button>
        </div>
      )}
    </div>
  );
}
