import { useState } from "react";
import { useAuth } from "../auth/useAuth";

// What a Sign out button needs. The account panel and the Organisation page
// each have one: <Button {...useSignOut()}>Sign out</Button>.
//
// A hook and not a component, because the account panel goes when it closes and
// the sign-out under way does not: the panel's owner holds this.
//
// logout() can take up to 5 s (client.ts) and resolves whether or not the
// server call worked. It ends the session, and RequireAuth then lands on
// /sign-in: this does not navigate itself, because the router's update would
// race RequireAuth's redirect, and the redirect would win.
export function useSignOut() {
  const { logout } = useAuth();
  const [signingOut, setSigningOut] = useState(false);

  async function signOut() {
    setSigningOut(true);
    await logout();
    setSigningOut(false);
  }

  return { busy: signingOut, busyLabel: "Signing out...", onClick: () => void signOut() };
}
