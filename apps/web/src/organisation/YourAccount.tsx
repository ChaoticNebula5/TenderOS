import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, updateMyName } from "../api/client";
import type { MeResponse } from "../api/client";
import { useReadAgain } from "../auth/readAgain";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { TextField } from "../components/ui/FormFields";
import { Notice } from "../components/ui/Notice";
import { useAnnounce } from "../shell/announce";
import { OrganizationSwitch } from "../shell/OrganizationSwitch";
import { useSignOut } from "../shell/useSignOut";
import { ThemeControl } from "../theme/ThemeControl";
import { checkName } from "./nameRule";

// The person's own part of the page: their name, the theme, the organisation
// they are working in and Sign out. The last three are the account panel's own
// parts.

const SAVED = "Your name is saved.";

export function YourAccount({ me }: { me: MeResponse }) {
  const signOut = useSignOut();
  return (
    <Card as="section">
      <h2 className="card__title">Your account</h2>
      <div className="your-account">
        <YourName saved={me.user.display_name} />
        <ThemeControl />
      </div>
      <div className="your-account">
        <OrganizationSwitch me={me} />
        <div className="your-account__out">
          <Button {...signOut}>Sign out</Button>
        </div>
      </div>
    </Card>
  );
}

function YourName({ saved }: { saved: string }) {
  const readAgain = useReadAgain();
  const announce = useAnnounce();
  // What is typed, or null while it is the saved name.
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const box = useRef<HTMLInputElement>(null);

  function refuse(words: string) {
    setError(words);
    box.current?.focus();
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setDone(false);
    const checked = checkName(typed ?? saved);
    if (checked.error !== null) return refuse(checked.error);
    setError(null);

    setBusy(true);
    const refusal = await send(checked.name);
    setBusy(false);
    if (refusal !== null) return refuse(refusal);
    setTyped(null);
    setDone(true);
    announce(SAVED);
  }

  // Null once it is saved, else what to say. The session is read again either
  // way: the header shows the name too, and after no answer it is what says
  // whether the name was saved.
  async function send(name: string): Promise<string | null> {
    let refusal: unknown = null;
    try {
      await updateMyName(name);
    } catch (err) {
      refusal = err;
    }
    const now = await readAgain();
    if (refusal === null || now?.meResponse.user.display_name === name) return null;
    if (refusal instanceof ApiError && refusal.status === 422) {
      return "TenderOS cannot use this name. Try it another way.";
    }
    if (refusal instanceof ApiError && refusal.status === 429) {
      return "Too many tries. Wait a minute, then try again.";
    }
    return "Your name was not saved. Try again.";
  }

  return (
    <form className="your-name" noValidate onSubmit={(event) => void save(event)}>
      <TextField
        ref={box}
        label="Your name, as others see it"
        help="It is the same in every organisation you are in."
        error={error}
        autoComplete="name"
        value={typed ?? saved}
        onChange={(event) => {
          setTyped(event.target.value);
          setDone(false);
        }}
      />
      <Button type="submit" busy={busy} busyLabel="Saving...">
        Save name
      </Button>
      {done && <Notice variant="done">{SAVED}</Notice>}
    </form>
  );
}
