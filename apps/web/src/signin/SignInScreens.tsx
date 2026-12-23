import { useCallback, useEffect, useState } from "react";
import { useMatch } from "react-router-dom";
import { useAuth } from "../auth/useAuth";
import { CEREMONY_MS } from "./ceremony";
import type { SignInPage } from "./refusal";
import { SignInScreen } from "./SignInScreen";

// The sign-in and sign-up pages, drawn beside the app's routes and not inside
// one (App.tsx). A route's element goes the moment the address changes, and the
// letter has to outlive that: once the password is accepted the address changes
// at once, the page asked for opens and loads as it always does, and the letter
// is signed and leaves over it.
//
// While it does, it is a picture. It is inert and hidden from a screen reader
// from just before the address changes (SignInScreen.tsx changes it only once
// that has been drawn), so the keyboard and a screen reader meet only the page
// under it. It stands before that page in the document, so Tab starts at the
// page's own first stop.
//
// A key or a click ends it at once. The key still does its work on the page.
// The click does not: the page could not be seen, so nobody aimed at it.

export function SignInScreens() {
  const { meResponse } = useAuth();
  const signIn = useMatch("/sign-in");
  const signUp = useMatch("/sign-up");
  const [leaving, setLeaving] = useState<SignInPage | null>(null);
  // A new number for each letter that has left, so the next visit starts afresh.
  const [visit, setVisit] = useState(0);

  const page = leaving ?? (signIn ? "sign-in" : signUp ? "sign-up" : null);
  const gone = useCallback(() => {
    setLeaving(null);
    setVisit((number) => number + 1);
  }, []);

  useEffect(() => {
    if (leaving === null) return;
    const timer = window.setTimeout(gone, CEREMONY_MS);
    // A key held down since the form was sent says nothing.
    const onKey = (event: KeyboardEvent) => {
      if (!event.repeat) gone();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [leaving, gone]);

  // The session ended meanwhile: the sign-in page is what there is to see.
  useEffect(() => {
    if (leaving !== null && meResponse === null) gone();
  }, [leaving, meResponse, gone]);

  if (page === null) return null;
  return (
    <div
      className={leaving === null ? "sign-in" : "sign-in sign-in--leaving"}
      aria-hidden={leaving === null ? undefined : true}
      onClick={leaving === null ? undefined : gone}
    >
      <SignInScreen
        key={`${page} ${visit}`}
        page={page}
        leaving={leaving !== null}
        onLeaving={() => setLeaving(page)}
      />
    </div>
  );
}
