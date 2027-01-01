import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { MeResponse, PermissionAction } from "../api/client";
import { AuthContext } from "./authContextValue";
import { membership, person } from "./testPeople";
import { useCan } from "./useCan";

// The lists the api gives each role, as they were on 15 December 2026. Only
// the hook's input: which role may take an action is decided in the api, and
// nothing here keeps the two equal. A new action fails the type check until it
// has a row.

const ALL = [
  "bid_manager",
  "solution_architect",
  "proposal_writer",
  "talent_reviewer",
  "commercial_reviewer",
  "approver",
  "admin",
];
const only = (...roles: string[]) => [...roles, "admin"];

const ROLES: Record<PermissionAction, string[]> = {
  approve_compliance: only("bid_manager", "solution_architect", "approver"),
  approve_cost_budget: only("bid_manager", "approver"),
  build_submission_pack: only("bid_manager"),
  cancel_workflow_run: only("bid_manager", "approver"),
  create_bid: only("bid_manager"),
  decide_finding_resolution_gate: only("bid_manager", "approver"),
  edit_proposal: only("bid_manager", "solution_architect", "proposal_writer"),
  final_readiness_approval: only("approver"),
  generate_readiness: only("bid_manager", "solution_architect", "proposal_writer", "approver"),
  manage_company_papers: only("bid_manager", "solution_architect"),
  manage_money_papers: only("bid_manager", "commercial_reviewer"),
  manage_people_records: only("bid_manager", "solution_architect", "talent_reviewer"),
  manage_users_roles: only(),
  reground_claims: only("bid_manager"),
  resolve_commercial_finding: only("bid_manager", "commercial_reviewer", "approver"),
  resolve_redteam_finding: ALL,
  review_requirements: only("bid_manager", "solution_architect", "proposal_writer"),
  select_resource: only("bid_manager", "talent_reviewer", "approver"),
  trigger_graph_projection: only("bid_manager", "solution_architect", "proposal_writer"),
  upload_client_docs: only(
    "bid_manager",
    "solution_architect",
    "commercial_reviewer",
    "proposal_writer",
  ),
  view_bid: ALL,
  view_compliance_trace: ALL,
  view_gates: ALL,
  view_graph: ALL,
  view_knowledge: ALL,
  view_members: ALL,
  view_money_papers: only("bid_manager", "commercial_reviewer", "approver"),
  view_personal_details: only("bid_manager", "solution_architect", "talent_reviewer"),
  view_pricing: only("bid_manager", "commercial_reviewer", "approver"),
  view_proposal_trace: ALL,
  view_readiness: ALL,
  view_submission_pack: only("bid_manager"),
  view_workflow: ALL,
};
const ACTIONS = Object.keys(ROLES) as PermissionAction[];
const listFor = (role: string) => ACTIONS.filter((action) => ROLES[action].includes(role));

afterEach(() => {
  cleanup();
});

function Answer({ action }: { action: PermissionAction }) {
  return <li>{useCan(action) && action}</li>;
}

// Every action useCan says yes to.
function allowed(meResponse: MeResponse | null | undefined, organizationId: string | null) {
  render(
    <AuthContext.Provider
      value={{
        meResponse,
        organizationId,
        selectOrganization: () => {},
        refresh: async () => {},
        logout: async () => {},
        loggedOut: false,
      }}
    >
      {ACTIONS.map((action) => (
        <Answer key={action} action={action} />
      ))}
    </AuthContext.Provider>,
  );
  return screen
    .getAllByRole("listitem")
    .map((item) => item.textContent)
    .filter((text) => text !== "");
}

describe("useCan", () => {
  it.each(ALL)("says yes to exactly what is on the list: %s", (role) => {
    const actions = listFor(role);
    expect(actions.length).toBeGreaterThan(0);

    expect(allowed(person({}, [membership({ role, actions })]), "org-1")).toEqual(actions);
  });

  it("answers for the organisation shown, not another the person is in", () => {
    const two = person({}, [
      membership({ role: "admin", actions: listFor("admin") }),
      membership({
        organization_id: "org-2",
        role: "commercial_reviewer",
        actions: listFor("commercial_reviewer"),
      }),
    ]);

    expect(allowed(two, "org-2")).toEqual(listFor("commercial_reviewer"));
  });

  it.each<[string, MeResponse | null | undefined]>([
    ["while /auth/me is loading", undefined],
    ["when signed out", null],
    ["with no membership", person({}, [])],
  ])("says no to everything %s", (_when, meResponse) => {
    expect(allowed(meResponse, null)).toEqual([]);
  });
});
