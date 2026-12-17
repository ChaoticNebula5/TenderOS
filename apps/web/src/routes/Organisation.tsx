import { useEffect, useState } from "react";
import type { MeResponse } from "../api/client";
import { useReadAgain } from "../auth/readAgain";
import { useAuth } from "../auth/useAuth";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import { MembersSection } from "../organisation/MembersSection";
import { PageNotice } from "../organisation/PageNotice";
import { RolesSection } from "../organisation/RolesSection";
import { useRoleTable } from "../organisation/useRoleTable";
import { YourAccount } from "../organisation/YourAccount";
import { useAnnounce } from "../shell/announce";
import { usePageTitle } from "../shell/usePageTitle";
import "./Organisation.css";

// The organisation and the person's own account: who is here and in what role,
// what each role can do, and the person's name, theme, organisation and Sign
// out. For every member; the controls that change who is here are an admin's.

export function Organisation() {
  const { meResponse, organizationId } = useAuth();
  // Signing out: RequireAuth is about to leave for the login page.
  return meResponse ? <Page me={meResponse} organizationId={organizationId} /> : null;
}

function Page({ me, organizationId }: { me: MeResponse; organizationId: string | null }) {
  const here = me.memberships.find((m) => m.organization_id === organizationId);
  const roleTable = useRoleTable();
  usePageTitle(here?.organization_name ?? "Organisation");

  // About the person themself, and the organisation it was said in. It is kept
  // here because leaving one takes the members' part away with it. Switching to
  // another takes it off the page.
  const [moved, setMoved] = useState<{ words: string; at: string | null } | null>(null);
  useEffect(() => {
    setMoved((last) => (last?.at === organizationId ? last : null));
  }, [organizationId]);
  const words = moved?.at === organizationId ? moved.words : null;

  return (
    <main className="organisation">
      {here ? (
        <>
          <MembersSection
            key={here.organization_id}
            me={me}
            here={here}
            roleTable={roleTable}
            moved={words}
            onMoved={(words, at) => setMoved(words === null ? null : { words, at })}
          />
          <RolesSection table={roleTable} />
        </>
      ) : (
        <InNone me={me} moved={words} />
      )}
      <YourAccount me={me} />
    </main>
  );
}

// An admin can leave their only organisation when another admin is there, and
// anyone can be removed from theirs. They stay signed in, and may be added to
// one while this page is open.
function InNone({ me, moved }: { me: MeResponse; moved: string | null }) {
  const readAgain = useReadAgain();
  const announce = useAnnounce();
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<string | null>(null);

  async function check() {
    setBusy(true);
    const now = await readAgain();
    setBusy(false);
    // In one now: the page shows it.
    if (now !== null && now.organizationId !== null) return;
    const words =
      now === null ? "TenderOS could not be reached. Try again." : "You are still in none.";
    setFound(words);
    announce(words);
  }

  return (
    <header className="organisation__head">
      <h1>You are not in an organisation</h1>
      <p className="organisation__lead">
        Ask an admin of one to add you, with the email you signed up with:{" "}
        <b className="organisation__email">{me.user.email}</b>
      </p>
      <PageNotice words={moved} />
      {found !== null && <Notice variant="info">{found}</Notice>}
      <div>
        <Button busy={busy} busyLabel="Checking..." onClick={() => void check()}>
          Check again
        </Button>
      </div>
    </header>
  );
}
