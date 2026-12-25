import type { PermissionAction, RolePermissionsResponse } from "../api/client";

// Tests only: the members half of the api, made up and kept in memory, with the
// answers the real one gives (seen on the running stack). The screen's tests
// run the real client and the real AuthProvider against it, so what a person
// sees after a change comes from reading again, as it does in the app.

// GET /auth/role-permissions, in the api's order, with the actions this page
// reads and no others.
export const ROLE_TABLE: RolePermissionsResponse[] = (
  [
    [
      "bid_manager",
      "approve_compliance approve_cost_budget create_bid decide_finding_resolution_gate " +
        "resolve_commercial_finding review_requirements select_resource view_personal_details " +
        "view_pricing",
    ],
    ["solution_architect", "approve_compliance review_requirements view_personal_details"],
    ["talent_reviewer", "select_resource view_personal_details"],
    ["commercial_reviewer", "resolve_commercial_finding view_pricing"],
    ["proposal_writer", "review_requirements"],
    [
      "approver",
      "approve_compliance approve_cost_budget decide_finding_resolution_gate " +
        "final_readiness_approval resolve_commercial_finding select_resource view_pricing",
    ],
    [
      "admin",
      "approve_compliance approve_cost_budget create_bid decide_finding_resolution_gate " +
        "final_readiness_approval manage_users_roles resolve_commercial_finding " +
        "review_requirements select_resource view_personal_details view_pricing",
    ],
  ] as const
).map(([role, actions]) => ({ role, actions: actions.split(" ") as PermissionAction[] }));

export interface FakePerson {
  id: string;
  name: string;
  email: string;
}

export interface FakeOrganisation {
  id: string;
  name: string;
  // By user id.
  roles: Record<string, string>;
}

// real: has the server do it, and gives its answer.
type Answer = (real: () => Response) => Response | Promise<Response>;

export const answer = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });
export const refusal = (status: number, code: string) =>
  answer(status, { error: { code, message: `the server's own words for ${code}` } });

export function fakeServer(me: FakePerson, others: FakePerson[], atFirst: FakeOrganisation[]) {
  // Copied, so that one test's changes are not another's start.
  const organisations = atFirst.map((one) => ({ ...one, roles: { ...one.roles } }));
  const people = new Map([me, ...others].map((one) => [one.id, one]));
  const calls: string[] = [];
  // Answers to give in place of the server's own, by "METHOD /path", in order.
  const instead = new Map<string, Answer[]>();

  const meResponse = () => ({
    user: { id: me.id, email: me.email, display_name: me.name, is_active: true },
    memberships: organisations
      .filter((one) => me.id in one.roles)
      .map((one) => ({
        organization_id: one.id,
        organization_name: one.name,
        role: one.roles[me.id],
        actions: ROLE_TABLE.find((row) => row.role === one.roles[me.id])!.actions,
      })),
  });

  function serve(method: string, path: string, body: Record<string, string>): Response {
    if (path === "/auth/me" && method === "PATCH") me.name = body.display_name.trim();
    if (path === "/auth/me") return answer(200, meResponse());
    if (path === "/auth/role-permissions") return answer(200, ROLE_TABLE);
    if (path === "/auth/logout") return answer(204);

    const [, , organisationId, what, userId] = path.split("/");
    // Another page's. It shows that it could not load.
    if (what !== "members" && what !== "memberships") return answer(404);
    const here = organisations.find((one) => one.id === organisationId);
    const mine = here?.roles[me.id];
    if (!here || mine === undefined) return refusal(403, "ORG_ACCESS_DENIED");
    const member = (id: string) => {
      const { name, email } = people.get(id)!;
      const role = here.roles[id];
      return { user_id: id, display_name: name, role, email: mine === "admin" ? email : null };
    };
    if (method === "GET") {
      const byName = Object.keys(here.roles)
        .map(member)
        .sort((a, b) => a.display_name.localeCompare(b.display_name));
      return answer(200, byName);
    }

    if (mine !== "admin") return refusal(403, "ROLE_NOT_PERMITTED");
    if (method === "POST") {
      const found = [...people.values()].find((one) => one.email === body.email);
      if (!found) return refusal(404, "USER_NOT_FOUND");
      if (found.id in here.roles) return refusal(409, "ALREADY_MEMBER");
      here.roles[found.id] = body.role;
      return answer(201, { ...member(found.id), id: "m1", organization_id: here.id });
    }
    if (!(userId in here.roles)) return refusal(404, "MEMBER_NOT_FOUND");
    const admins = Object.values(here.roles).filter((role) => role === "admin").length;
    if (here.roles[userId] === "admin" && body?.role !== "admin" && admins === 1) {
      return refusal(409, "LAST_ADMIN");
    }
    if (method === "DELETE") {
      delete here.roles[userId];
      return answer(204);
    }
    here.roles[userId] = body.role;
    return answer(200, member(userId));
  }

  async function fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const method = init.method ?? "GET";
    const { pathname } = new URL(url);
    const call = `${method} ${pathname}`;
    calls.push(call);
    const real = () =>
      serve(method, pathname, init.body ? JSON.parse(init.body as string) : undefined);
    const other = instead.get(call)?.shift();
    return other ? other(real) : real();
  }

  return {
    fetch,
    organisations,
    instead: (call: string, ...answers: Answer[]) => void instead.set(call, answers),
    sent: (call: string) => calls.filter((one) => one === call).length,
  };
}

// The request never reached the server.
export const lost: Answer = () => {
  throw new TypeError("Failed to fetch");
};
// The server did it, and its answer was lost.
export const doneAndLost: Answer = (real) => {
  real();
  throw new TypeError("Failed to fetch");
};
