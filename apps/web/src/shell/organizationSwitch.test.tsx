import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UserEvent } from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import type { BidListItemResponse, MeResponse } from "../api/client";
import { AuthProvider } from "../auth/AuthContext";
import { organizationKey } from "../auth/organizationChoice";
import { membership, person } from "../auth/testPeople";
import { useAuth } from "../auth/useAuth";
import { AppShell, PageContent } from "./AppShell";
import { TenderLayout } from "./TenderLayout";

// PR 48 (decision 0144): which organisation the app shows. The real
// AuthProvider, the real header and the real TenderLayout; only the api
// calls are stand-ins (fake data).

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    me: vi.fn(),
    logout: vi.fn(),
    getTender: vi.fn(),
    listWorkflowRuns: vi.fn(),
    listGates: vi.fn(),
  };
});

const me = vi.mocked(apiClient.me);
const getTender = vi.mocked(apiClient.getTender);

const USER_ID = "u1";

function personAs(
  userId: string,
  displayName: string,
  ...organizations: [string, string][]
): MeResponse {
  return person(
    { id: userId, email: `${userId}@example.com`, display_name: displayName },
    organizations.map(([organization_id, organization_name]) =>
      membership({ organization_id, organization_name }),
    ),
  );
}

const TWO = personAs(USER_ID, "Pat Person", ["org-1", "First Org"], ["org-2", "Second Org"]);

function tender(organizationId: string): BidListItemResponse {
  return {
    id: "t9",
    organization_id: organizationId,
    name: "Shared bid",
    client_name: null,
    submission_due_at: null,
    due_time_set: false,
    status: "created",
    state_version: 1,
    created_by: null,
    created_at: "2026-12-02T00:00:00Z",
    updated_at: "2026-12-02T00:00:00Z",
    // PR 51: getTender serves the bid list's item.
    phase: { number: 1, label: "The tender" },
    documents: { total: 0, parsed: 0, failed: 0 },
    run: null,
    open_gate: null,
    outcome: null,
  };
}

// Shows what the app would scope every screen to, and where it is.
function Shown() {
  const { organizationId } = useAuth();
  const { pathname } = useLocation();
  return (
    <p>
      showing {organizationId ?? "none"} at {pathname}
    </p>
  );
}

// Signs the next person in the way SignInScreen.tsx does: a new access token, then
// the context reads /auth/me again. The same AuthProvider stays mounted.
function SignIn() {
  const { refresh } = useAuth();
  return (
    <button
      type="button"
      onClick={() => {
        apiClient.startSession("fake-access-token-next");
        void refresh();
      }}
    >
      Sign in
    </button>
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <Shown />
        <SignIn />
        <Routes>
          <Route element={<AppShell />}>
            <Route element={<PageContent />}>
              <Route path="/" element={<main>bids</main>} />
              <Route path="/talent" element={<main>talent</main>} />
            </Route>
            <Route path="/tenders/:tenderId" element={<TenderLayout />}>
              <Route index element={<main>documents</main>} />
            </Route>
          </Route>
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
}

function remembered(): string | null {
  return localStorage.getItem(organizationKey(USER_ID));
}

const LIST = "Organisation you are working in";

// Picks an organisation in the account menu, and leaves the menu open.
async function pickOrganizationInMenu(user: UserEvent, organizationId: string) {
  await user.click(screen.getByRole("button", { name: "PP, account: Pat Person" }));
  await user.selectOptions(screen.getByRole("combobox", { name: LIST }), organizationId);
}

beforeEach(() => {
  apiClient.startSession("fake-access-token");
  vi.mocked(apiClient.listWorkflowRuns).mockResolvedValue([]);
  vi.mocked(apiClient.listGates).mockResolvedValue([]);
  // A stand-in for the api's log out: it ends this tab's session.
  vi.mocked(apiClient.logout).mockImplementation(async () => {
    apiClient.clearTokens();
  });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  apiClient.clearTokens();
  localStorage.clear();
});

describe("the organisation the app shows", () => {
  it("is the remembered one while the person still belongs to it", async () => {
    localStorage.setItem(organizationKey(USER_ID), "org-2");
    me.mockResolvedValue(TWO);

    renderAt("/");

    expect(await screen.findByText("showing org-2 at /")).toBeInTheDocument();
  });

  it("falls back to the first membership, and remembers it, when the remembered one is gone", async () => {
    localStorage.setItem(organizationKey(USER_ID), "org-removed");
    me.mockResolvedValue(TWO);

    renderAt("/");

    expect(await screen.findByText("showing org-1 at /")).toBeInTheDocument();
    // Written after the screen is drawn, so a moment after the text is there.
    await waitFor(() => expect(remembered()).toBe("org-1"));
  });

  it("is picked in the account menu, remembered, and opens that organisation's Home", async () => {
    me.mockResolvedValue(TWO);
    const user = userEvent.setup();
    renderAt("/talent");
    expect(await screen.findByText("showing org-1 at /talent")).toBeInTheDocument();

    await pickOrganizationInMenu(user, "org-2");

    expect(await screen.findByText("showing org-2 at /")).toBeInTheDocument();
    expect(remembered()).toBe("org-2");
    expect(screen.getByRole("combobox", { name: LIST })).toHaveDisplayValue("Second Org");
    expect(screen.getByText("Bid manager at Second Org")).toBeInTheDocument();
  });
});

describe("the next person to sign in, in the same tab", () => {
  const PERSON_B = "u2";

  it.each([
    // B's first membership is not org-3 in either case, so landing in it
    // (what the last person's pick fell back to) shows.
    [
      "the second person does not share it",
      personAs(PERSON_B, "Bo Person", ["org-1", "First Org"], ["org-3", "Third Org"]),
    ],
    [
      "the second person also belongs to it",
      personAs(PERSON_B, "Bo Person", ["org-2", "Second Org"], ["org-3", "Third Org"]),
    ],
  ])(
    "lands in their own remembered organisation, not the one the last person picked, when %s",
    async (_case, personB) => {
      localStorage.setItem(organizationKey(PERSON_B), "org-3");
      me.mockResolvedValue(TWO);
      const user = userEvent.setup();
      renderAt("/");
      expect(await screen.findByText("showing org-1 at /")).toBeInTheDocument();

      await pickOrganizationInMenu(user, "org-2");
      expect(await screen.findByText("showing org-2 at /")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Sign out" }));
      expect(await screen.findByText("showing none at /")).toBeInTheDocument();

      me.mockResolvedValue(personB);
      await user.click(screen.getByRole("button", { name: "Sign in" }));

      expect(await screen.findByText("showing org-3 at /")).toBeInTheDocument();
      expect(localStorage.getItem(organizationKey(PERSON_B))).toBe("org-3");
      expect(remembered()).toBe("org-2");
    },
  );
});

describe("a bid's URL", () => {
  it("switches to the bid's organisation when the person belongs to it, and remembers it", async () => {
    me.mockResolvedValue(TWO);
    getTender.mockResolvedValue(tender("org-2"));
    const written = vi.spyOn(Storage.prototype, "setItem");

    renderAt("/tenders/t9");

    expect(await screen.findByText("showing org-2 at /tenders/t9")).toBeInTheDocument();
    expect(remembered()).toBe("org-2");
    // Once the bid's organisation is remembered, the last one is never written
    // back over it, not even for a moment: another tab could read it then.
    const writes = written.mock.calls
      .filter(([key]) => key === organizationKey(USER_ID))
      .map(([, value]) => value);
    expect(writes.slice(writes.indexOf("org-2"))).toEqual(["org-2"]);
  });

  it("leaves the selection alone when the person does not belong to the bid's organisation", async () => {
    localStorage.setItem(organizationKey(USER_ID), "org-1");
    me.mockResolvedValue(TWO);
    // The bid's read answers after /auth/me, as it does when the session is
    // already loaded: nothing else re-reads what was remembered after it.
    let answer: (value: BidListItemResponse) => void = () => {};
    getTender.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    renderAt("/tenders/t9");
    expect(await screen.findByText("showing org-1 at /tenders/t9")).toBeInTheDocument();
    answer(tender("org-elsewhere"));

    // The tender bar shows the bid's name from the same read that carries its
    // organisation, so by now TenderLayout has asked to switch to it.
    expect(await screen.findByText("Shared bid")).toBeInTheDocument();
    expect(screen.getByText("showing org-1 at /tenders/t9")).toBeInTheDocument();
    expect(remembered()).toBe("org-1");
  });
});
