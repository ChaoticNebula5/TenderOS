import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { listTenders } from "../api/client";
import type { BidListItemResponse, BidListState, MeResponse } from "../api/client";
import { AuthContext } from "../auth/authContextValue";
import { membership, person } from "../auth/testPeople";
import { actionsOf, bid } from "../home/testBids";
import { Bids } from "./Bids";

// The Bids page: the chip in the address, the read it makes, and what each
// chip shows when it has no bid. The rows are Home's (BidRow).

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, listTenders: vi.fn() };
});

const BY_CHIP: Record<BidListState, BidListItemResponse[]> = { open: [], closed: [], all: [] };

function Address() {
  const location = useLocation();
  return <output aria-label="address">{location.pathname + location.search}</output>;
}

function renderBids(path = "/bids", role: Parameters<typeof actionsOf>[0] = "admin") {
  const me: MeResponse = person({}, [membership({ role, actions: actionsOf(role) })]);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthContext.Provider
        value={{
          meResponse: me,
          organizationId: "org-1",
          selectOrganization: () => {},
          refresh: async () => {},
          logout: async () => {},
          loggedOut: false,
        }}
      >
        <Bids />
        <Address />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

const chip = (name: string) =>
  within(screen.getByRole("group", { name: "Which bids" })).getByRole("button", { name });

beforeEach(() => {
  BY_CHIP.open = [bid({ name: "Kaveri Metro" }), bid({ name: "Port Trust" })];
  BY_CHIP.closed = [bid({ name: "Mill Road", status: "won" })];
  BY_CHIP.all = [...BY_CHIP.open, ...BY_CHIP.closed];
  vi.mocked(listTenders).mockImplementation(
    async (_org: string, state: BidListState = "open") => BY_CHIP[state],
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Bids", () => {
  it("opens on the open bids, with no parameter in the address", async () => {
    renderBids();
    expect(await screen.findByRole("link", { name: /Kaveri Metro/ })).toBeInTheDocument();
    expect(listTenders).toHaveBeenCalledWith("org-1", "open");
    expect(chip("Open")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("2 bids, closest deadline first")).toBeInTheDocument();
  });

  it("shows Closed latest deadline first, and All in the server's order", async () => {
    // As the server sends them: earliest first, no deadline last.
    const early = bid({
      name: "Water meter rollout",
      status: "won",
      submission_due_at: "2026-11-10T15:00:00+05:30",
    });
    const late = bid({
      name: "Bus shelter displays",
      status: "submitted",
      submission_due_at: "2026-11-24T17:00:00+05:30",
    });
    const none = bid({ name: "Archive scanning", status: "lost" });
    BY_CHIP.closed = [early, late, none];
    BY_CHIP.all = [early, late, none];
    // Each row's link, by the bid name its words start with.
    const names = [early, late, none].map((one) => one.name);
    const rows = () =>
      within(screen.getByRole("list"))
        .getAllByRole("link")
        .map((row) => names.find((name) => row.textContent?.startsWith(name)));
    renderBids("/bids?state=closed");
    await screen.findByRole("link", { name: /Water meter rollout/ });
    expect(screen.getByText("3 bids, latest deadline first")).toBeInTheDocument();
    expect(rows()).toEqual(["Bus shelter displays", "Water meter rollout", "Archive scanning"]);
    cleanup();
    renderBids("/bids?state=all");
    await screen.findByRole("link", { name: /Water meter rollout/ });
    expect(screen.getByText("3 bids, earliest deadline first")).toBeInTheDocument();
    expect(rows()).toEqual(["Water meter rollout", "Bus shelter displays", "Archive scanning"]);
  });

  it("keeps the figure's size for days left: a deadline passed or not set reads as a date does", async () => {
    BY_CHIP.open = [
      bid({ name: "Port Trust", submission_due_at: "2020-01-10T15:00:00+05:30" }),
      bid({ name: "Kaveri Metro", submission_due_at: "2099-01-10T15:00:00+05:30" }),
      bid({ name: "Mill Road" }),
    ];
    renderBids();
    expect(await screen.findByText("Deadline passed")).toHaveClass("bid-row__date", {
      exact: true,
    });
    expect(screen.getByText("No deadline set")).toHaveClass("bid-row__date", { exact: true });
    expect(screen.getByText(/^\d+ days$/)).toHaveClass("bid-row__days", { exact: true });
  });

  it("puts the chip in the address, and reads that chip's bids", async () => {
    renderBids();
    await screen.findByRole("link", { name: /Kaveri Metro/ });
    fireEvent.click(chip("Closed"));
    expect(screen.getByRole("status", { name: "address" })).toHaveTextContent("/bids?state=closed");
    expect(await screen.findByRole("link", { name: /Mill Road/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Kaveri Metro/ })).toBeNull();
    expect(listTenders).toHaveBeenLastCalledWith("org-1", "closed");

    fireEvent.click(chip("Open"));
    expect(screen.getByRole("status", { name: "address" })).toHaveTextContent(/^\/bids$/);
  });

  it.each([
    ["/bids?state=all", "All", "all"],
    ["/bids?state=closed", "Closed", "closed"],
    ["/bids?state=anything", "Open", "open"],
  ] as const)("at %s the %s chip is chosen", async (path, name, state) => {
    renderBids(path);
    await screen.findAllByRole("link");
    expect(chip(name)).toHaveAttribute("aria-pressed", "true");
    expect(listTenders).toHaveBeenCalledWith("org-1", state);
  });

  it.each([
    ["/bids", "No open bids"],
    ["/bids?state=closed", "No closed bids"],
    ["/bids?state=all", "No bids yet"],
  ])("at %s with nothing to show it says %s", async (path, title) => {
    BY_CHIP.open = [];
    BY_CHIP.closed = [];
    BY_CHIP.all = [];
    renderBids(path);
    expect(await screen.findByText(title)).toBeInTheDocument();
  });

  it("offers New bid only to someone who can start one", async () => {
    renderBids("/bids", "admin");
    expect(await screen.findByRole("link", { name: "New bid" })).toHaveAttribute(
      "href",
      "/tenders/new",
    );
    cleanup();
    renderBids("/bids", "proposal_writer");
    await screen.findByRole("link", { name: /Kaveri Metro/ });
    expect(screen.queryByRole("link", { name: "New bid" })).toBeNull();
  });
});
