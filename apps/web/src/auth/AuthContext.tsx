import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  ApiError,
  LOGOUT_MARKER_KEY,
  SIGNED_IN_USER_KEY,
  clearTokens,
  currentSession,
  currentUserId,
  endIfSomeoneElseSignedIn,
  getAccessToken,
  isLoggingOut,
  logout as endSession,
  logoutPending,
  me,
  removeLegacyTokens,
  restoreSession,
  setForbiddenHandler,
  setSessionExpiredHandler,
  signedOutForSomeoneElse,
} from "../api/client";
import type { MeResponse } from "../api/client";
import { retryTransient } from "../api/retryTransient";
import { AuthContext } from "./authContextValue";
import {
  pickOrganization,
  readRememberedOrganization,
  rememberOrganization,
} from "./organizationChoice";
import { ReadAgainContext } from "./readAgain";
import type { WhoAndWhere } from "./readAgain";

// PR 69: when /auth/me is read again while a person works, so a role an admin
// changed reaches this tab. Coming back to the window reads it when the last
// read is older than the first; a screen that polls into a 403 reads it at
// once and then no more often than the second. Design numbers, not measured.
const FOCUS_READ_AFTER_MS = 60_000;
const FORBIDDEN_READ_EVERY_MS = 30_000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [meResponse, setMeResponse] = useState<MeResponse | null | undefined>(undefined);
  const [loggedOut, setLoggedOut] = useState(false);
  // PR 48: the organisation picked in this page load, with the user who
  // picked it, or null to use the remembered one (organizationChoice.ts).
  // AuthProvider stays mounted across a log out and the next sign-in in the
  // same tab, so a pick counts only for the user who made it.
  const [picked, setPicked] = useState<{ userId: string; organizationId: string } | null>(null);
  // When /auth/me was last read, and last read because of a 403 (null: not in
  // this session). Date.now(), because performance.now() may stop while the
  // computer sleeps.
  const lastRead = useRef(0);
  const lastForbiddenRead = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    // Plan item 34, option 2: tokens from before the cookie are never read.
    removeLegacyTokens();

    // A log out whose call never answered (a closed tab, a network failure):
    // send it again, and show the sign-in page whatever it answers. The
    // marker is cleared only once the api has revoked the family (client.ts,
    // logout()), so this repeats on every load until it has.
    if (logoutPending()) {
      void endSession();
      setLoggedOut(true);
      setMeResponse(null);
      return;
    }

    // This tab was signed out because somebody else signed in: before this
    // load, or while the browser had put the tab to sleep and it heard nothing.
    // Restoring would sign that person in here, so it waits for a sign-in.
    if (signedOutForSomeoneElse() || endIfSomeoneElseSignedIn()) {
      setLoggedOut(true);
      setMeResponse(null);
      return;
    }

    // Signed in over somebody this tab was still showing (the login form was
    // sent while the tab was being restored): their screens go at once, and not
    // when /auth/me answers, because what they send is already the new person's.
    const userId = currentUserId();
    setMeResponse((last) => (last && last.user.id !== userId ? undefined : last));

    // The session this read belongs to. Once it has ended, nothing more is
    // asked for it and no answer of it is used: whatever ended it has already
    // said what the screen shows.
    const session = currentSession();
    const ended = () => session !== currentSession();
    const ask = <T,>(read: () => Promise<T>) =>
      retryTransient(() => {
        if (ended()) throw new ApiError(401, null);
        return read();
      });

    // No access token in this tab (a new tab, or a tab whose token was
    // cleared): the refresh cookie, if the browser holds a live one, gets a
    // new access token. A 401 is no session; a network failure or a 5xx,
    // once retryTransient gives up, keeps the cookie and shows the sign-in
    // page, as a failed /auth/me below does.
    if (!getAccessToken()) {
      try {
        await ask(restoreSession);
      } catch {
        if (!ended()) setMeResponse(null);
        return;
      }
    }

    try {
      // retryTransient absorbs a network blip or a brief backend restart
      // (not a 429: Phase 4 blocker 1 made rate limits terminal, see
      // retryTransient.ts) before this falls through to "treat as logged
      // out" below - previously ANY me() failure nulled meResponse on the
      // first try (KNOWN_LIMITATIONS.md, "[B16, owner B17] Login.tsx's
      // 'already logged in' guard drops the user's original destination"),
      // which is what made a single transient failure look identical to a
      // real session rejection to every consumer of meResponse.
      const answer = await ask(me);
      if (ended()) return;
      setMeResponse(answer);
      setLoggedOut(false);
      lastRead.current = Date.now();
      lastForbiddenRead.current = null;
    } catch (err) {
      if (ended()) return;
      // Only a real auth rejection (401/403) means the token itself is
      // bad - clear it and treat as logged out. Any other failure
      // (network drop, a 500), now only reached after retryTransient's
      // own retries are exhausted, keeps the token, so a later retry/
      // refresh can still succeed instead of forcing a re-login for an
      // outage that had nothing to do with the session.
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        clearTokens();
      }
      setMeResponse(null);
    }
  }, []);

  // Plan item 34, options 3 and 2: marks the log out, clears this tab's
  // access token, then revokes the session on the server, whether or not
  // that call works (client.ts, logout()). Sign out in the account menu calls
  // it (plan item 39).
  //
  // An access token after the wait means a poll landed the user on /sign-in
  // during it and they signed in again: that new session is theirs to keep.
  const logout = useCallback(async () => {
    await endSession();
    if (getAccessToken()) return;
    setLoggedOut(true);
    setMeResponse(null);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Phase 4 plan item 34: client.ts refreshes an expired access token on
  // its own; this runs only when that fails (the refresh token rejected, or
  // a 401 again with the new token). client.ts has already cleared the
  // tokens; nulling meResponse makes RequireAuth redirect to /sign-in with
  // the current location as `from`, so the user returns to it. Not while
  // logout() runs: a screen polling during its wait lands here too, and that
  // is a deliberate log out, with no page to return to (plan item 39). Nor when
  // somebody else signed in: the next person on this tab may not be this one.
  useEffect(() => {
    setSessionExpiredHandler(() => {
      setLoggedOut(isLoggingOut() || signedOutForSomeoneElse());
      setMeResponse(null);
    });
    return () => setSessionExpiredHandler(null);
  }, []);

  // Plan item 34, option 2: a log out in another tab of this browser. Each tab
  // holds its own access token, so without this the others would carry on
  // until theirs expired. The `storage` event fires only in the OTHER tabs,
  // and only when the marker is set; its removal (newValue null) and a
  // localStorage.clear() (key null) mean nothing here.
  //
  // A sign-in in another tab comes the same way. If it is another person's, it
  // ends the session here, through the handler above.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === SIGNED_IN_USER_KEY) endIfSomeoneElseSignedIn();
      if (event.key !== LOGOUT_MARKER_KEY || event.newValue === null) return;
      clearTokens();
      setLoggedOut(true);
      setMeResponse(null);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // PR 48 (decision 0144): the organisation the app shows. What was picked in
  // this page load, else what this browser remembers for this person, while
  // they still belong to it; else their first membership. Before, always the
  // first membership /auth/me listed.
  const userId = meResponse?.user.id ?? null;
  const memberships = useMemo(() => meResponse?.memberships ?? [], [meResponse]);
  const organizationId = useMemo(() => {
    if (userId === null) return null;
    const pickedByThisUser = picked?.userId === userId ? picked.organizationId : null;
    return pickOrganization(memberships, pickedByThisUser ?? readRememberedOrganization(userId));
  }, [userId, memberships, picked]);

  // With nothing remembered, or an organisation the person no longer belongs to
  // (they were removed from it), the one now shown is remembered, so the next
  // load does not try that one again. One they do belong to is left alone: it
  // is a pick made after this render, which writing here would undo.
  useEffect(() => {
    if (userId === null || organizationId === null) return;
    const remembered = readRememberedOrganization(userId);
    if (memberships.some((m) => m.organization_id === remembered)) return;
    rememberOrganization(userId, organizationId);
  }, [userId, organizationId, memberships]);

  // PR 69: reads /auth/me again without the person noticing. Unlike refresh(),
  // a failure keeps the list this tab has; only a 401 that cannot be refreshed
  // ends the session, as for any request. An answer for a session that has
  // since ended is dropped, or it would sign the person back in on screen.
  //
  // shown is what is on screen. A layout effect, so it is never behind it.
  const shown = useRef({ meResponse, organizationId });
  useLayoutEffect(() => {
    shown.current = { meResponse, organizationId };
  }, [meResponse, organizationId]);
  const readQuietly = useCallback(async (): Promise<WhoAndWhere | null> => {
    // Not before the first read has answered, and not while signing out.
    if (!shown.current.meResponse || !getAccessToken()) return null;
    lastRead.current = Date.now();
    const session = currentSession();
    try {
      const fresh = await me();
      if (session !== currentSession()) return null;
      const before = shown.current;
      const now = {
        meResponse: fresh,
        organizationId: pickOrganization(fresh.memberships, before.organizationId),
      };
      // The same answer changes nothing, so no screen reloads.
      if (JSON.stringify(before.meResponse) === JSON.stringify(fresh)) return now;
      setMeResponse((last) => (last ? fresh : last));
      // This tab stays in the organisation it shows while the person belongs
      // to it. Matched against what the browser remembers, it would move when
      // another tab had picked a different one since.
      setPicked((last) => {
        const mine = last?.userId === fresh.user.id ? last : before;
        const organizationId = pickOrganization(fresh.memberships, mine.organizationId);
        return organizationId === null ? null : { userId: fresh.user.id, organizationId };
      });
      return now;
    } catch {
      // Tried again on the next focus or 403.
      return null;
    }
  }, []);

  // One read at a time. A focus or a 403 that comes while one is out starts no
  // second one.
  const reading = useRef<Promise<WhoAndWhere | null> | null>(null);
  const start = useCallback((): Promise<WhoAndWhere | null> => {
    const read = readQuietly().finally(() => {
      reading.current = null;
    });
    reading.current = read;
    return read;
  }, [readQuietly]);

  // For a screen, after an action of its own (readAgain.ts). A read that is
  // already out may have been answered before the action, so this waits for it
  // and then reads.
  const readAgain = useCallback(async (): Promise<WhoAndWhere | null> => {
    while (reading.current !== null) await reading.current;
    return start();
  }, [start]);

  useEffect(() => {
    const onFocus = () => {
      if (reading.current !== null) return;
      if (Date.now() - lastRead.current > FOCUS_READ_AFTER_MS) void start();
    };
    window.addEventListener("focus", onFocus);
    setForbiddenHandler(() => {
      const last = lastForbiddenRead.current;
      if (last !== null && Date.now() - last < FORBIDDEN_READ_EVERY_MS) return;
      lastForbiddenRead.current = Date.now();
      if (reading.current === null) void start();
    });
    return () => {
      window.removeEventListener("focus", onFocus);
      setForbiddenHandler(null);
    };
  }, [start]);

  // Picks one of the person's organisations and remembers it. Any other id is
  // ignored, so a caller can pass a bid's organisation without checking first.
  const selectOrganization = useCallback(
    (organizationIdToShow: string) => {
      if (userId === null) return;
      if (!memberships.some((m) => m.organization_id === organizationIdToShow)) return;
      rememberOrganization(userId, organizationIdToShow);
      setPicked({ userId, organizationId: organizationIdToShow });
    },
    [userId, memberships],
  );

  return (
    <AuthContext.Provider
      value={{ meResponse, organizationId, selectOrganization, refresh, logout, loggedOut }}
    >
      <ReadAgainContext.Provider value={readAgain}>{children}</ReadAgainContext.Provider>
    </AuthContext.Provider>
  );
}
