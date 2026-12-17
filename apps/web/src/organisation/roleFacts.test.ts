import { describe, expect, it } from "vitest";
import type { PermissionAction } from "../api/client";
import { aRole, decides, whoStartsABid } from "./roleFacts";
import { ROLE_TABLE } from "./testServer";

const role = (name: string, ...actions: PermissionAction[]) => ({ role: name, actions });

describe("what a role can decide", () => {
  it.each([
    ["bid_manager", "Requirements, cost check, compliance, team, pricing, final check"],
    ["solution_architect", "Requirements, compliance"],
    ["talent_reviewer", "Team"],
    ["commercial_reviewer", "Pricing"],
    ["proposal_writer", "Requirements"],
    ["approver", "Cost check, compliance, team, pricing, final check, sign-off"],
    ["admin", "Every review, and who is in the organisation"],
  ])("%s: %s", (name, words) => {
    expect(decides(ROLE_TABLE.find((one) => one.role === name)!)).toBe(words);
  });

  it("follows the served table, not the role's name", () => {
    expect(decides(role("admin", "select_resource"))).toBe("Team");
    expect(decides(role("approver", "manage_users_roles"))).toBe("Who is in the organisation");
    expect(decides(role("approver", "view_bid"))).toBe("Nothing");
  });
});

describe("who can start a bid", () => {
  it("is named from the served table", () => {
    expect(whoStartsABid(ROLE_TABLE)).toBe("Only a bid manager or an admin can start a bid.");
  });

  it("changes when the table does", () => {
    const may = (...names: string[]) =>
      ["admin", "approver", "bid_manager", "proposal_writer"].map((name) =>
        names.includes(name) ? role(name, "create_bid") : role(name),
      );
    expect(whoStartsABid(may("approver"))).toBe("Only an approver can start a bid.");
    expect(whoStartsABid(may("admin", "approver", "bid_manager"))).toBe(
      "Only an admin, an approver or a bid manager can start a bid.",
    );
    expect(whoStartsABid(may("admin", "approver", "bid_manager", "proposal_writer"))).toBe(
      "Everyone can start a bid.",
    );
    expect(whoStartsABid(may())).toBeNull();
  });
});

it("a role in a sentence has the right article", () => {
  expect(["admin", "approver", "bid_manager", "talent_reviewer"].map(aRole)).toEqual([
    "an admin",
    "an approver",
    "a bid manager",
    "a talent reviewer",
  ]);
});
