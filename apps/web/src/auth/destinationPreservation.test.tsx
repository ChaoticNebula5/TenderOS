import { useState } from "react";
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";

import type { MeResponse } from "../api/client";
import { SignInScreens } from "../signin/SignInScreens";
import { AuthContext } from "./authContextValue";
import { RequireAuth } from "./RequireAuth";
import { person } from "./testPeople";

// B17 Phase 1 - see KNOWN_LIMITATIONS.md, "[B16, owner B17] Login.tsx's
// 'already logged in' guard drops the user's original destination on any
// transient /auth/me failure." Deterministic by design: this exercises the
// real RequireAuth.tsx + SignInScreens.tsx contract (both are the actual production
// components, not mocks) against a hand-controlled AuthContext value, so it
// answers "does the destination survive" without depending on retryTransient's
// own timing, a mocked me() HTTP chain, or a live server - the live E2E run
// found this bug once already at real API rate-limit cost; this test is what
// lets the same question be answered in milliseconds from now on.

afterEach(() => {
  cleanup();
});

const MEMBER = person();

// Stands in for the real AuthProvider (AuthContext.tsx) - deliberately not
// used directly here, so this test's own pass/fail is about RequireAuth's and
// the sign-in page's contract with AuthContext, not entangled with its own
// refresh()/retryTransient timing, which useEventStream.test.ts's sibling
// pattern and GateDecisionPanel.test.tsx already exercise separately. The
// button is the test's only hook into the harness - clicking it is what a
// real AuthContext.refresh() success looks like from those two's own point
// of view: meResponse flips from null to a real value, while the page is
// already mounted and showing the form (the exact "transient failure, then
// recovery, mid-flow" shape the real bug needs).
function AuthHarness({ children }: { children: ReactNode }) {
  const [meResponse, setMeResponse] = useState<MeResponse | null>(null);
  return (
    <>
      <button onClick={() => setMeResponse(MEMBER)}>simulate auth/me recovering</button>
      <AuthContext.Provider
        value={{
          meResponse,
          organizationId: meResponse?.memberships[0]?.organization_id ?? null,
          selectOrganization: () => {},
          refresh: async () => setMeResponse(MEMBER),
          logout: async () => setMeResponse(null),
          loggedOut: false,
        }}
      >
        {children}
      </AuthContext.Provider>
    </>
  );
}

// Reads its own useLocation().hash rather than a hardcoded string, so this
// renders proof RequireAuth's redirect state (and the way back from the page)
// actually carried the fragment through, not just that the pathname/search
// matched - the two other routes above don't need this because the fragment
// bug can only show up on the leg that has one to lose.
function ComplianceWithHash() {
  const location = useLocation();
  return <div>Compliance matrix content{location.hash}</div>;
}

function renderAt(initialPath: string) {
  render(
    <MemoryRouter initialEntries={[initialPath]}>
      <AuthHarness>
        <SignInScreens />
        <Routes>
          <Route path="/sign-in" element={null} />
          <Route
            path="/"
            element={
              <RequireAuth>
                <div>Bid dashboard content</div>
              </RequireAuth>
            }
          />
          <Route
            path="/tenders/:tenderId/compliance"
            element={
              <RequireAuth>
                <ComplianceWithHash />
              </RequireAuth>
            }
          />
        </Routes>
      </AuthHarness>
    </MemoryRouter>,
  );
}

describe("destination survives a transient auth failure mid-flow", () => {
  it("a deep link redirected to /sign-in by a not-yet-authenticated RequireAuth lands back on that same link, not /, once meResponse recovers", async () => {
    const user = userEvent.setup();
    renderAt("/tenders/t1/compliance");

    // RequireAuth sees meResponse === null (this harness's initial state,
    // standing in for a transient /auth/me failure that hasn't recovered
    // yet) and redirects - confirmed by the sign-in form actually being on
    // screen, not by reading router internals.
    expect(await screen.findByLabelText("Password")).toBeInTheDocument();
    expect(screen.queryByText("Compliance matrix content")).not.toBeInTheDocument();

    // The recovery: meResponse flips to a real value while the form is
    // still the mounted screen - exactly what a delayed but eventually
    // successful refresh() looks like from here.
    await user.click(screen.getByText("simulate auth/me recovering"));

    // SignInScreen.tsx's guard for somebody already signed in now fires - asserting on the
    // ORIGINAL deep link's content, not a hardcoded "/", is what actually
    // pins the bug fixed: before this fix, this would render the bare "/"
    // route (Home in the real app) instead.
    expect(await screen.findByText("Compliance matrix content")).toBeInTheDocument();
  });

  it("a deep link with a URL fragment lands back with that fragment intact, not just the path and query", async () => {
    // CodeRabbit-caught gap: RequireAuth's redirect state originally carried
    // only pathname + search, silently dropping location.hash - a user who
    // opened a protected URL pointing at a specific in-page section would
    // return to the top of the right page, not the section they linked to.
    const user = userEvent.setup();
    renderAt("/tenders/t1/compliance?tab=findings#findings-section");

    expect(await screen.findByLabelText("Password")).toBeInTheDocument();

    await user.click(screen.getByText("simulate auth/me recovering"));

    expect(
      await screen.findByText("Compliance matrix content#findings-section"),
    ).toBeInTheDocument();
  });

  it("landing on /sign-in directly, with no prior redirect, still defaults to the app root", async () => {
    // Guards the OTHER branch of `from`'s fallback - state.from is only set
    // by RequireAuth's own redirect; arriving at /sign-in directly (a
    // bookmark, a typed URL) has no `from` in history state at all, and
    // `(location.state as ...)?.from ?? "/"` needs to fall through to "/"
    // rather than throwing on the missing state or landing nowhere.
    const user = userEvent.setup();
    renderAt("/sign-in");
    expect(await screen.findByLabelText("Password")).toBeInTheDocument();

    await user.click(screen.getByText("simulate auth/me recovering"));

    expect(await screen.findByText("Bid dashboard content")).toBeInTheDocument();
  });
});
