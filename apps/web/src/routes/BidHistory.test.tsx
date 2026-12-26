import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, getBidHistory, getTender } from "../api/client";
import type { BidHistoryEntry, BidHistoryPage } from "../api/client";
import { AuthContext } from "../auth/authContextValue";
import { membership, person } from "../auth/testPeople";
import { MEERA, TENDEROS, codes, entry, label } from "../bid/testHistory";
import { bid } from "../home/testBids";
import { AnnounceContext } from "../shell/announce";
import { BidHistory } from "./BidHistory";

// The full history as a person meets it: the days, what is large, the earlier
// parts, and what a failed read leaves. The words of each entry are
// historyWords.test.ts's.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return { ...actual, getTender: vi.fn(), getBidHistory: vi.fn() };
});

const readBid = vi.mocked(getTender);
const read = vi.mocked(getBidHistory);
const announce = vi.fn();

const NOW = new Date("2027-01-06T06:30:00Z");

const page = (entries: BidHistoryEntry[], next_cursor: string | null = null): BidHistoryPage => ({
  entries,
  next_cursor,
});

// 16:20 in India on 5 Jan.
const signed = entry(
  { review_decided: 1 },
  {
    actor: MEERA,
    family: "reviews",
    at: "2027-01-05T10:50:00Z",
    labels: {
      review_decided: [
        label({ kind: "approval_gate", name: "final_readiness", detail: "approved" }),
      ],
    },
  },
);
const built = entry(
  { submission_pack_built: 1 },
  { actor: TENDEROS, family: "tenderos_work", at: "2027-01-06T05:29:00Z" },
);
const confirmed = entry(
  { requirement_confirmed: 2 },
  {
    family: "requirements",
    first_at: "2026-12-28T04:00:00Z",
    at: "2026-12-28T04:05:00Z",
    labels: { requirement_confirmed: codes("REQ-014", "REQ-021") },
  },
);

function show() {
  return render(
    <AuthContext.Provider
      value={{
        meResponse: person({ id: "u1", display_name: "Asha Rao" }, [membership()]),
        organizationId: "org-1",
        selectOrganization: () => {},
        refresh: async () => {},
        logout: async () => {},
        loggedOut: false,
      }}
    >
      <AnnounceContext.Provider value={announce}>
        <MemoryRouter initialEntries={["/tenders/b1/history"]}>
          <Routes>
            <Route path="/tenders/:tenderId/history" element={<BidHistory />} />
          </Routes>
        </MemoryRouter>
      </AnnounceContext.Provider>
    </AuthContext.Provider>,
  );
}

const settle = () => act(async () => {});
const day = (name: string) => screen.getByRole("region", { name });
const press = async (name: string) => {
  const button = screen.getByRole("button", { name });
  button.focus();
  await act(async () => void fireEvent.click(button));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  readBid.mockResolvedValue(bid({ id: "b1", name: "Signalling works, Phase 2" }));
  read.mockResolvedValue(page([built, signed, confirmed]));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("the full history", () => {
  it("puts each entry under its day, newest first, with the way back", async () => {
    show();
    await settle();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Who did what");
    expect(screen.getByRole("link", { name: "Signalling works, Phase 2" })).toHaveAttribute(
      "href",
      "/tenders/b1",
    );
    expect(screen.getAllByRole("heading", { level: 2 }).map((one) => one.textContent)).toEqual([
      "6 Jan Wednesday",
      "5 Jan Tuesday",
      "28 Dec 2026 Monday",
    ]);
    const last = within(day("28 Dec 2026 Monday")).getByRole("listitem");
    expect(last).toHaveTextContent("You confirmed 2 requirements");
    expect(last).toHaveTextContent("REQ-014, REQ-021");
    // Outside India's zone, so the time says IST: the unit tests run in UTC.
    expect(last).toHaveTextContent("09:30 to 09:35 IST");
    // Two requests: the bid for its name, and the newest entries.
    expect(readBid).toHaveBeenCalledTimes(1);
    expect(read.mock.calls).toEqual([["b1", undefined]]);
    expect(screen.queryByRole("button", { name: "Show earlier" })).toBeNull();
  });

  it("sets a decision large and the rest small", async () => {
    show();
    await settle();
    const large = (name: string) =>
      within(day(name)).getByRole("listitem").classList.contains("bid-history__entry--large");
    expect(large("5 Jan Tuesday")).toBe(true);
    expect(large("6 Jan Wednesday")).toBe(false);
    expect(large("28 Dec 2026 Monday")).toBe(false);
  });

  it("puts an entry just after midnight in India under the new day", async () => {
    read.mockResolvedValue(
      page([
        entry({ bid_details_edited: 1 }, { at: "2027-01-04T18:31:00Z" }),
        entry({ bid_created: 1 }, { at: "2027-01-04T18:29:00Z" }),
      ]),
    );
    show();
    await settle();
    expect(day("5 Jan Tuesday")).toHaveTextContent("You edited the bid's details");
    expect(day("4 Jan Monday")).toHaveTextContent("You created the bid");
  });
});

describe("Show earlier", () => {
  const earlier = (at: string) => entry({ bid_details_edited: 1 }, { at });

  it("adds the next part under the same days, says how many came, and keeps focus", async () => {
    read.mockResolvedValueOnce(page([built, signed], "cursor-1"));
    show();
    await settle();
    // Another of 5 Jan, then 4 Jan.
    read.mockResolvedValueOnce(
      page([earlier("2027-01-05T04:00:00Z"), earlier("2027-01-04T04:00:00Z")], "cursor-2"),
    );
    await press("Show earlier");
    expect(read).toHaveBeenLastCalledWith("b1", "cursor-1");
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(3);
    expect(within(day("5 Jan Tuesday")).getAllByRole("listitem")).toHaveLength(2);
    expect(announce.mock.calls).toEqual([["2 more, back to 4 Jan."]]);
    expect(screen.getByRole("button", { name: "Show earlier" })).toHaveFocus();
  });

  it("goes with the last part, and focus goes on at that part's first entry", async () => {
    read.mockResolvedValueOnce(page([built], "cursor-1"));
    show();
    await settle();
    read.mockResolvedValueOnce(page([signed, confirmed]));
    await press("Show earlier");
    expect(screen.queryByRole("button", { name: "Show earlier" })).toBeNull();
    expect(within(day("5 Jan Tuesday")).getByRole("listitem")).toHaveFocus();
    expect(announce.mock.calls).toEqual([["2 more, back to 28 Dec 2026. That is all of it."]]);
  });

  it("keeps everything when it fails, and can be pressed again", async () => {
    read.mockResolvedValueOnce(page([built], "cursor-1"));
    show();
    await settle();
    read.mockRejectedValueOnce(new ApiError(500, {}));
    await press("Show earlier");
    expect(screen.getByRole("status")).toHaveTextContent(
      "The earlier part could not be read just now.",
    );
    expect(day("6 Jan Wednesday")).toHaveTextContent("TenderOS built the pack");
    expect(announce).not.toHaveBeenCalled();
    read.mockResolvedValueOnce(page([signed]));
    await press("Show earlier");
    expect(read).toHaveBeenLastCalledWith("b1", "cursor-1");
    expect(screen.queryByRole("status")).toBeNull();
    expect(day("5 Jan Tuesday")).toHaveTextContent("Meera Iyer signed the bid off");
  });
});

describe("when something cannot be read", () => {
  it("says the history could not be, and reads it on a press", async () => {
    read.mockRejectedValueOnce(new Error("no answer"));
    show();
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent("This could not be read just now.");
    await press("Check again");
    expect(day("6 Jan Wednesday")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    // Pressed on purpose, not "Show earlier": nothing is counted aloud.
    expect(announce).not.toHaveBeenCalled();
  });

  it("says when there is nothing, and when the bid is not here", async () => {
    read.mockResolvedValue(page([]));
    show();
    await settle();
    expect(screen.getByText("Nothing is recorded for this bid yet.")).toBeInTheDocument();
    cleanup();
    readBid.mockRejectedValue(new ApiError(404, {}));
    show();
    await settle();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("not here");
  });
});
