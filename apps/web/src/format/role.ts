import { humanize } from "./humanize";

// A role in words. The seven names are the api's (Role in core/enums.py);
// a role added there and not here is still shown, with its underscores gone.

const ROLE_WORDS: Readonly<Record<string, string>> = {
  bid_manager: "Bid manager",
  solution_architect: "Solution architect",
  proposal_writer: "Proposal writer",
  talent_reviewer: "Talent reviewer",
  commercial_reviewer: "Commercial reviewer",
  approver: "Approver",
  admin: "Admin",
};

export function roleWords(role: string): string {
  return ROLE_WORDS[role] ?? humanize(role);
}
