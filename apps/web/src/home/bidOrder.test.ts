import { describe, expect, it } from "vitest";
import { latestDeadlineFirst } from "./bidOrder";
import { bid } from "./testBids";

const due = (name: string, at: string | null) =>
  bid({ name, status: "won", submission_due_at: at });

describe("latestDeadlineFirst", () => {
  it("turns the server's earliest-first list round, the undated bids still last", () => {
    // As the server sends them: earliest first, then no deadline, by name.
    const served = [
      due("Water meter rollout", "2026-11-10T15:00:00+05:30"),
      due("Bus shelter displays", "2026-11-24T17:00:00+05:30"),
      due("Port cranes", "2026-11-28T11:00:00+05:30"),
      due("Archive scanning", null),
      due("Canteen services", null),
    ];
    expect(latestDeadlineFirst(served).map((one) => one.name)).toEqual([
      "Port cranes",
      "Bus shelter displays",
      "Water meter rollout",
      "Archive scanning",
      "Canteen services",
    ]);
  });

  it("keeps the server's order for bids due at the same moment, and leaves its list alone", () => {
    const served = [
      due("Alpha", "2026-11-10T15:00:00+05:30"),
      due("Beta", "2026-11-10T15:00:00+05:30"),
      due("Gamma", "2026-11-20T15:00:00+05:30"),
    ];
    const before = served.map((one) => one.name);
    expect(latestDeadlineFirst(served).map((one) => one.name)).toEqual(["Gamma", "Alpha", "Beta"]);
    expect(served.map((one) => one.name)).toEqual(before);
  });
});
