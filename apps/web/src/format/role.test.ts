import { describe, expect, it } from "vitest";

import { roleWords } from "./role";

describe("roleWords", () => {
  it.each([
    ["bid_manager", "Bid manager"],
    ["solution_architect", "Solution architect"],
    ["proposal_writer", "Proposal writer"],
    ["talent_reviewer", "Talent reviewer"],
    ["commercial_reviewer", "Commercial reviewer"],
    ["approver", "Approver"],
    ["admin", "Admin"],
  ])("writes %s as %s", (role, words) => {
    expect(roleWords(role)).toBe(words);
  });

  it("still reads as words for a role it does not know", () => {
    expect(roleWords("legal_reviewer")).toBe("Legal reviewer");
  });
});
