import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";

import type { BidListItemResponse } from "../api/client";
import { EMPTY_FORM, readForm } from "../bidform/bidForm";
import { BidRow } from "../home/BidRow";
import { bidState } from "../home/bidState";
import { bid, can } from "../home/testBids";
import { BidPreview } from "./BidPreview";
import { draftBid } from "./draftBid";

// The preview is Home's row: for the same bid, what the box holds is what the
// row's link holds, element for element. A change to the row that did not
// reach the preview would fail here. Made-up bids.

const NOW = new Date("2026-11-30T08:30:00Z"); // 30 Nov 2026, 14:00 IST

afterEach(() => {
  cleanup();
});

type Role = Parameters<typeof can>[0];

// Both drawn for one bid: what the row's link holds, and what the preview's box holds.
function both(one: BidListItemResponse, role: Role = "bid_manager") {
  const view = render(
    <MemoryRouter>
      <ul>
        <BidRow bid={one} state={bidState(one, can(role))} myId="u1" now={NOW} />
      </ul>
      <BidPreview bid={one} can={can(role)} myId="u1" now={NOW} />
    </MemoryRouter>,
  );
  const row = view.container.querySelector(".bid-row__link")!;
  const box = view.container.querySelector(".bid-row__box")!;
  return { row, box, ...view };
}

const CASES: [string, Partial<BidListItemResponse>][] = [
  ["a bid with only a name", { name: "Port operations platform" }],
  [
    "a bid with every fact",
    {
      name: "Port operations platform",
      client_name: "Kaveri Port Trust",
      tender_number: "KPT/2026/114",
      estimated_value: "384000000.00",
      submission_due_at: "2026-12-31T15:00:00+05:30",
      due_time_set: true,
    },
  ],
  [
    "a bid due in two days, which the row sets in alarm",
    { name: "Mill Road", submission_due_at: "2026-12-02T23:59:59+05:30", due_time_set: false },
  ],
  [
    "a bid due today",
    { name: "Mill Road", submission_due_at: "2026-11-30T18:00:00+05:30", due_time_set: true },
  ],
  [
    "a bid whose deadline has passed",
    { name: "Mill Road", submission_due_at: "2026-11-29T23:59:59+05:30", due_time_set: false },
  ],
  [
    "a bid with three files not read yet",
    { name: "Mill Road", documents: { total: 3, parsed: 0, failed: 0 } },
  ],
  [
    "a bid with a long name and a long client",
    {
      name: "Design, supply, installation, testing and commissioning of an integrated port operations platform with five years of operation and maintenance",
      client_name:
        "The Board of Trustees of the Kaveri Port Trust, Department of Mechanical and Electrical Engineering",
      estimated_value: "99999999999999.99",
    },
  ],
  [
    "a bid with a name in Devanagari",
    { name: "बंदरगाह संचालन मंच", client_name: "कावेरी पोर्ट ट्रस्ट" },
  ],
];

describe("the preview and the row, for the same bid", () => {
  it.each(CASES)("hold the same for %s", (_what, facts) => {
    const { row, box } = both(bid(facts));
    expect(box.innerHTML).toBe(row.innerHTML);
    expect(box.innerHTML).not.toBe("");
  });

  it.each<Role>(["bid_manager", "admin", "approver", "proposal_writer"])(
    "hold the same for %s, whose role changes the row's words",
    (role) => {
      const { row, box } = both(bid({ name: "Mill Road" }), role);
      expect(box.innerHTML).toBe(row.innerHTML);
    },
  );

  it("are laid out by one rule: the box has the row's class for it, and no other of the link's", () => {
    const { row, box } = both(bid({ name: "Mill Road" }));
    expect(row).toHaveClass("bid-row__link", { exact: true });
    expect(box).toHaveClass("bid-row__box bid-preview__row", { exact: true });
  });
});

describe("the preview of a bid not saved yet", () => {
  const draft = (typed: Partial<typeof EMPTY_FORM>, files = 0) =>
    draftBid(readForm({ ...EMPTY_FORM, ...typed }), files, "org-1", NOW);

  it("is the row of the bid the list would serve once it is created", () => {
    const typed = {
      name: "Port operations platform",
      client: "Kaveri Port Trust",
      value: "38.4 crore",
      date: "2026-12-31",
      time: "15:00",
    };
    // The same bid as the list serves it: an id, and who made it.
    const served = { ...draft(typed, 2), id: "bid-9", created_by: "u1", created_by_name: "Pat" };
    const { row, box } = both(served);
    expect(box.innerHTML).toBe(row.innerHTML);
    cleanup();

    render(<BidPreview bid={draft(typed, 2)} can={can("bid_manager")} myId="u1" now={NOW} />);
    expect(document.querySelector(".bid-row__box")!.innerHTML).toBe(row.innerHTML);
  });

  it("is a labelled group and not a link, with nothing in it that takes focus", () => {
    render(
      <BidPreview bid={draft({ name: "Mill Road" })} can={can("admin")} myId="u1" now={NOW} />,
    );
    const group = screen.getByRole("group", { name: "How it will look on Home" });
    expect(group.querySelector("a")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(
      group.querySelector("a, button, input, select, textarea, [tabindex], [href]"),
    ).toBeNull();
    // The label is a line of text, not a heading: the page's title is the heading.
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("shows where the name will go until one is typed, and never an empty line", () => {
    render(<BidPreview bid={draft({})} can={can("admin")} myId="u1" now={NOW} />);
    const name = screen.getByText("Bid name");
    expect(name).toHaveClass("bid-row__name bid-row__name--none", { exact: true });
    cleanup();

    render(
      <BidPreview bid={draft({ name: "Mill Road" })} can={can("admin")} myId="u1" now={NOW} />,
    );
    expect(screen.queryByText("Bid name")).toBeNull();
    expect(screen.getByText("Mill Road")).toHaveClass("bid-row__name", { exact: true });
  });
});

describe("the row itself", () => {
  it("never shows the preview's stand-in for a name", () => {
    const { row } = both(bid({ name: "" }));
    expect(row.querySelector(".bid-row__name--none")).toBeNull();
  });
});
