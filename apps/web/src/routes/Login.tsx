import { useState } from "react";
import type { FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { login, register, signedOutForSomeoneElse, startSession } from "../api/client";
import { formatErrorDetail } from "../api/formatErrorDetail";
import { useAuth } from "../auth/useAuth";
import { Button } from "../components/ui/Button";
import { Field } from "../components/ui/Field";
import { Notice } from "../components/ui/Notice";
import { useLeftBehind } from "../uploads/leftBehind";
import { leftBehindWords } from "../uploads/uploadWords";
import "./Login.css";

// Screen 1 (Part J). Covers both login and signup - auth_service.register
// creates the organization+user+membership together (organization_name is
// a body field on /auth/register), so no separate "create organization"
// screen exists among the 17, and none is needed.
export function Login() {
  const { meResponse, refresh } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const leftWords = leftBehindWords(useLeftBehind());

  // RequireAuth.tsx sets this when it redirects here - the path a user was
  // actually trying to reach, whether they arrived here genuinely logged
  // out or via a transient /auth/me failure that temporarily (and
  // incorrectly, per AuthContext.tsx's own refresh()) nulled meResponse.
  // Read once, used in both branches below, so a real login and an
  // auth-recovery bounce land the user in the same place instead of two
  // different fixes for the same underlying "where was I going" question.
  const from = (location.state as { from?: string } | null)?.from ?? "/";

  // Already logged in - don't show the login form again.
  if (meResponse) {
    return <Navigate to={from} replace />;
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === "login") {
        // Deliberately not wrapped in retryTransient: a 503 LOGIN_UNAVAILABLE
        // (decision 0041) says when to try again, and its Retry-After is
        // longer than retryTransient's backoff, so an automatic retry would
        // only meet the same outage. A 429 would spend more of the login
        // limit. The user sees the wait and decides (Login.test.tsx).
        const tokens = await login({ email, password });
        // Plan item 34, option 2: the api set the refresh cookie; this tab
        // keeps only the access token.
        startSession(tokens.access_token);
      } else {
        const result = await register({
          email,
          password,
          organization_name: organizationName,
          // PR 48: required; the api trims it and refuses a blank name.
          display_name: displayName,
        });
        startSession(result.access_token);
      }
      await refresh();
      navigate(from, { replace: true });
    } catch (err) {
      setError(formatErrorDetail(err));
    } finally {
      setSubmitting(false);
    }
  }

  // Login sits outside the app shell (no account yet), so it brings its own
  // gutter (.page) and width (.login, --width-auth, plan item 13).
  //
  // The mode switch is two toggle buttons with aria-pressed (plan item 6),
  // replacing `disabled` as a selected-tab marker: a disabled control is
  // skipped by Tab and announced as unavailable, not as selected. They stay
  // role="button", so full-flow.spec.ts (setup's register)'s getByRole("button",
  // { name: "Create organization" }) still finds the switch, and setup's register still
  // scopes the submit to <form>. Clicking the already-pressed one sets the
  // same mode again - a no-op, as clicking a disabled one was.
  return (
    <div className="page">
      <main className="old-density login">
        <h1>TenderOS</h1>
        {/* Read from the tab, so a reload still says it. It does not say who. */}
        {signedOutForSomeoneElse() && (
          <Notice variant="info" status>
            You were signed out of this tab because someone else signed in on this browser.
          </Notice>
        )}
        {/* The files the session's end stopped (uploads/leftBehind.ts). */}
        {leftWords.length > 0 && (
          <Notice variant="info" status>
            {leftWords.join(" ")}
          </Notice>
        )}
        <div className="action-row login__modes">
          <Button
            variant="quiet"
            className="login__mode"
            aria-pressed={mode === "login"}
            onClick={() => setMode("login")}
          >
            Log in
          </Button>
          <Button
            variant="quiet"
            className="login__mode"
            aria-pressed={mode === "register"}
            onClick={() => setMode("register")}
          >
            Create organization
          </Button>
        </div>

        <form onSubmit={handleSubmit}>
          {/* autocomplete: "username" lets a password manager pair the
              email with the saved password on login; "email" when it is a
              new account's address. current-/new-password tells it whether
              to fill or to offer to generate and save. */}
          <Field label="Email">
            <input
              type="email"
              required
              autoComplete={mode === "login" ? "username" : "email"}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <Field label="Password">
            <input
              type="password"
              required
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>

          {mode === "register" && (
            <>
              <Field label="Organization name">
                <input
                  type="text"
                  required
                  autoComplete="organization"
                  value={organizationName}
                  onChange={(e) => setOrganizationName(e.target.value)}
                />
              </Field>
              <Field label="Your display name">
                <input
                  type="text"
                  autoComplete="name"
                  required
                  maxLength={80}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </Field>
            </>
          )}

          {error && (
            <Notice variant="failed" alert>
              {error}
            </Notice>
          )}

          <Button type="submit" variant="primary" busy={submitting} busyLabel="Please wait...">
            {mode === "login" ? "Log in" : "Create organization"}
          </Button>
        </form>
      </main>
    </div>
  );
}
