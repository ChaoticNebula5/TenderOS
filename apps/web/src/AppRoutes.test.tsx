import { useState } from "react";
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "./api/client";
import type { MeResponse } from "./api/client";
import { AppRoutes } from "./App";
import { AuthContext } from "./auth/authContextValue";
import { person } from "./auth/testPeople";
import { bid } from "./home/testBids";

// Restyle batch 2 moved RequireAuth from one wrapper per route to a single
// layout route around the app shell (App.tsx). destinationPreservation.test
// .tsx builds its own per-route tree, so it does not exercise that change;
// this file renders the REAL route tree (AppRoutes) and pins the same
// contract through it: an unauthenticated deep link goes to /sign-in and,
// once signed in, comes back to that link - with the shell and workflow
// nav around it.
//
// The team screen's two load calls are stubbed (it is the deep-link target), the
// compliance page's own two, the bid list's, and the role table Home reads for a
// member with no first step to take; nothing else here reaches the network. The
// bid's own read and its documents are stubbed for the pages at a bid's address.
vi.mock("./api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api/client")>();
  return {
    ...actual,
    listRoles: vi.fn().mockResolvedValue([]),
    listRequirements: vi.fn().mockResolvedValue([]),
    listCompliance: vi.fn().mockResolvedValue([]),
    listWorkflowRuns: vi.fn().mockResolvedValue([]),
    listTenders: vi.fn().mockResolvedValue([]),
    listRolePermissions: vi.fn().mockResolvedValue([]),
    getTender: vi.fn(),
    listDocuments: vi.fn().mockResolvedValue([]),
    listSubmissionItems: vi.fn().mockResolvedValue([]),
  };
});

beforeEach(() => {
  vi.mocked(apiClient.getTender).mockResolvedValue(bid({ id: "t1", name: "Harbour lighting" }));
});

afterEach(() => {
  cleanup();
});

const MEMBER = person();

// Same stand-in for AuthProvider as destinationPreservation.test.tsx: the
// button flips meResponse from null to a member, which is what a successful
// sign-in looks like from RequireAuth's and the sign-in page's point of view.
function AuthHarness({ children }: { children: ReactNode }) {
  const [meResponse, setMeResponse] = useState<MeResponse | null>(null);
  return (
    <>
      <button onClick={() => setMeResponse(MEMBER)}>simulate sign-in</button>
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

describe("AppRoutes: the shell's layout route keeps deep links", () => {
  it("redirects an unauthenticated deep link to the sign-in page, then returns to it after sign-in", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/tenders/t1/team"]}>
        <AuthHarness>
          <AppRoutes />
        </AuthHarness>
      </MemoryRouter>,
    );

    // The sign-in page is showing and the shell is not (it sits outside it).
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Tender workflow" })).toBeNull();

    await user.click(screen.getByText("simulate sign-in"));

    // Back on the team screen, inside the shell, with its step current.
    expect(
      await screen.findByRole("heading", { level: 1, name: "Team workspace" }),
    ).toBeInTheDocument();
    const workflow = screen.getByRole("navigation", { name: "Tender workflow" });
    expect(workflow.querySelector('[aria-current="page"]')).toHaveTextContent("Team");
    expect(screen.getByRole("link", { name: "Team" })).toHaveAttribute("href", "/tenders/t1/team");
  });
});

describe("AppRoutes: signing in and signing up", () => {
  function open(
    entry: string | { pathname: string; search?: string; hash?: string; state?: unknown },
  ) {
    render(
      <MemoryRouter initialEntries={[entry]}>
        <AuthHarness>
          <AppRoutes />
        </AuthHarness>
        <Address />
      </MemoryRouter>,
    );
  }

  function Address() {
    const { pathname, search, hash } = useLocation();
    return <p data-testid="address">{pathname + search + hash}</p>;
  }

  it.each([
    ["/sign-in", "Sign in"],
    ["/sign-up", "Create your organisation"],
  ])("%s has a page of its own", async (path, heading) => {
    open(path);
    expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeInTheDocument();
  });

  it("sends the old address on, with its query, its fragment and the page asked for", async () => {
    const user = userEvent.setup();
    open({
      pathname: "/login",
      search: "?from=mail",
      hash: "#form",
      state: { from: "/tenders/t1/compliance" },
    });
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByTestId("address")).toHaveTextContent("/sign-in?from=mail#form");

    await user.click(screen.getByText("simulate sign-in"));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Nothing is checked yet." }),
    ).toBeInTheDocument();
  });
});

// A bid's address is the Bid page, and nothing else matches it: the layout of
// the bid pages under it has no path of its own (App.tsx).
describe("AppRoutes: a bid's address", () => {
  async function open(path: string) {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={[path]}>
        <AuthHarness>
          <AppRoutes />
        </AuthHarness>
      </MemoryRouter>,
    );
    await user.click(screen.getByText("simulate sign-in"));
  }

  it("opens the Bid page, with no workflow nav around it", async () => {
    await open("/tenders/t1");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Harbour lighting" }),
    ).toBeInTheDocument();
    // The Bid page's own line, and not the documents page.
    expect(
      screen.getByRole("heading", { level: 2, name: "This bid is waiting for its documents." }),
    ).toBeVisible();
    expect(screen.queryByRole("region", { name: "What is ours" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Tender workflow" })).toBeNull();
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });

  it("opens the documents page one step under it, with the way back and no workflow nav", async () => {
    await open("/tenders/t1/documents");
    expect(
      await screen.findByRole("heading", { level: 1, name: "This bid has no documents yet." }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Harbour lighting" })).toHaveAttribute(
      "href",
      "/tenders/t1",
    );
    expect(screen.queryByRole("navigation", { name: "Tender workflow" })).toBeNull();
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });

  it("opens the compliance page one step under it, with the way back and no workflow nav", async () => {
    await open("/tenders/t1/compliance");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Nothing is checked yet." }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Harbour lighting" })).toHaveAttribute(
      "href",
      "/tenders/t1",
    );
    expect(screen.queryByRole("navigation", { name: "Tender workflow" })).toBeNull();
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });

  it("keeps a page not yet rebuilt inside the workflow nav", async () => {
    await open("/tenders/t1/team");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Team workspace" }),
    ).toBeInTheDocument();
    const workflow = screen.getByRole("navigation", { name: "Tender workflow" });
    expect(workflow.querySelector('[aria-current="page"]')).toHaveTextContent("Team");
    // The first link goes back to the bid, and is never the current page.
    const links = [...workflow.querySelectorAll("a")];
    expect(links[0]).toHaveTextContent("The bid");
    expect(links[0]).toHaveAttribute("href", "/tenders/t1");
    expect(links[0]).not.toHaveAttribute("aria-current");
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });
});

// The class is what sets the width and the space above the title
// (styles/layout.css).
describe("AppRoutes: how wide each page is", () => {
  it.each([
    // An organisation with no bid, seen by a member with no action: First time.
    ["/", "Welcome, Pat.", "frame frame--home"],
    ["/bids", "Bids", "frame"],
    ["/tenders/new", "New bid", "frame"],
    // The Bid page and its documents are in the frame; a page that ends in a
    // review's bar puts the frame around what is above it; the bid pages not yet
    // rebuilt keep the old width.
    ["/tenders/t1", "Harbour lighting", "frame"],
    ["/tenders/t1/documents", "This bid has no documents yet.", "frame"],
    ["/tenders/t1/compliance", "Nothing is checked yet.", "frame-window"],
    ["/tenders/t1/team", "Team workspace", "page page--bid"],
  ])("%s", async (path, heading, className) => {
    const user = userEvent.setup();
    const { container } = render(
      <MemoryRouter initialEntries={[path]}>
        <AuthHarness>
          <AppRoutes />
        </AuthHarness>
      </MemoryRouter>,
    );
    await user.click(screen.getByText("simulate sign-in"));

    expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeInTheDocument();
    expect(container.querySelector("#content")).toHaveAttribute("class", className);
  });
});
