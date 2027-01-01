import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import type { PermissionAction } from "../api/client";
import { AuthContext } from "../auth/authContextValue";
import { membership, person } from "../auth/testPeople";
import { useLibraryRoles } from "./useLibraryRoles";

// Every role against every kind of item, on the two old pages that list the whole
// library. Written out by hand and not taken from any code: what the api refuses is
// in tests/route/test_knowledge_routes.py.

const PEOPLE: PermissionAction = "manage_people_records";
const COMPANY: PermissionAction = "manage_company_papers";
const MONEY: PermissionAction = "manage_money_papers";

const ROLES: Readonly<Record<string, PermissionAction[]>> = {
  bid_manager: [PEOPLE, COMPANY, MONEY],
  solution_architect: [PEOPLE, COMPANY],
  talent_reviewer: [PEOPLE],
  commercial_reviewer: [MONEY],
  proposal_writer: [],
  approver: [],
  admin: [PEOPLE, COMPANY, MONEY],
};

const KINDS = ["employee", "certification", "past_project", "capability", "company_document"];

function rolesOf(role: string) {
  const me = person({}, [membership({ role, actions: ROLES[role] })]);
  const wrapper = ({ children }: { children: ReactNode }) => (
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
      {children}
    </AuthContext.Provider>
  );
  return renderHook(() => useLibraryRoles(), { wrapper }).result.current;
}

const PEOPLES = ["employee", "certification"];
const FOUND_IN_IT = ["past_project", "capability"];

describe("useLibraryRoles", () => {
  it.each<[string, boolean, string[]]>([
    ["bid_manager", true, KINDS],
    // A company document can be a money paper, and the list does not say which.
    ["solution_architect", true, [...PEOPLES, ...FOUND_IN_IT]],
    ["talent_reviewer", false, PEOPLES],
    ["commercial_reviewer", false, []],
    ["proposal_writer", false, []],
    ["approver", false, []],
    ["admin", true, KINDS],
  ])("%s", (role, company, chooses) => {
    const { managesCompanyPapers, maySetStatus, mayChoose } = rolesOf(role);
    expect(managesCompanyPapers).toBe(company);
    expect(KINDS.filter(mayChoose)).toEqual(chooses);
    // People's items show the box to everybody, as they did before. A company
    // document's is for nobody: the api refuses it there.
    expect(KINDS.filter(maySetStatus)).toEqual(company ? [...PEOPLES, ...FOUND_IN_IT] : PEOPLES);
  });
});
