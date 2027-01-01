"""PR 47 (item 66, decision 0142): who reads what, in one place.

READ_MATRIX is the single list of every read route and the roles that may
call it, written out by hand. It is never derived from rbac.ACTION_ROLES: a
wrong change to rbac.py must fail this test, not move it along. Item 67
audits this file.

Three tests:

- test_every_read_answers_each_role_as_the_matrix_says: one bid with a row
  behind every route (read_world.py), a member of each role, and every row
  of the matrix called as each of them. A permitted role gets the route's
  success status; any other gets 403 ROLE_NOT_PERMITTED. One failure lists
  every route and role that differ. The bid also holds what was written after
  reading the company's money papers (money_world.py), and each response is
  held to the words of theirs it may give that role.
- test_every_read_route_is_in_the_matrix: a new GET route (or a read sent by
  POST) fails until it is added here or to EXEMPT with a reason.
- test_no_read_route_depends_on_an_authoring_action: each read's permission
  must be a read action (rbac.READ_ACTIONS), unless it is a deliberate
  exception listed below with its reason. This is what keeps a read from
  quietly sitting behind an authoring action again - the shape rbac.py
  records six times - even when that action happens to hold the right
  roles today.
"""

from collections.abc import Callable
from dataclasses import dataclass, field

import pytest
from fastapi.routing import APIRoute, RouteContext, iter_route_contexts
from fastapi.testclient import TestClient
from money_world import OWN, build_money_world, figures_for, planted_in
from read_world import ROLES, ReadWorld
from tenderos_api.main import app
from tenderos_api.routes.operations import _KIND_ACTIONS
from tenderos_backend.domain.policies.rbac import ACTION_ROLES, READ_ACTIONS

# ALL_ROLES is every role in the enum (read_world.ROLES), so a new role is
# expected to read the bid and nothing need-to-know, and the matrix fails
# until rbac.py says so too. The need-to-know sets stay literal.
ALL_ROLES = frozenset(ROLES)
PRICING = frozenset({"bid_manager", "commercial_reviewer", "approver", "admin"})
TALENT_LIBRARY = frozenset({"bid_manager", "solution_architect", "talent_reviewer", "admin"})
# PR 54: the roles that open a resume's file (view_personal_details).
PERSONAL_DETAILS = frozenset({"bid_manager", "solution_architect", "talent_reviewer", "admin"})
# The company's own papers: who opens the money papers (view_money_papers),
# and who manages the others, the capability statement's import among them.
MONEY_PAPERS = frozenset({"bid_manager", "commercial_reviewer", "approver", "admin"})
COMPANY_PAPERS = frozenset({"bid_manager", "solution_architect", "admin"})
# PR 61: the submission pack holds pricing and personal details, so only the
# roles in both PRICING and PERSONAL_DETAILS read it.
SUBMISSION_PACK = frozenset({"bid_manager", "admin"})


@dataclass(frozen=True)
class Read:
    method: str
    template: str
    path: Callable[[ReadWorld], str]
    allowed: frozenset[str]
    params: Callable[[ReadWorld], dict] | None = None
    body: Callable[[ReadWorld], dict] | None = None
    note: str = field(default="")
    # PR 54: the code a role outside `allowed` is refused with. Every read
    # refuses with ROLE_NOT_PERMITTED (each caller here is a member) except a
    # need-to-know file, which a member is refused with DOCUMENT_RESTRICTED
    # (they read its record).
    refused_with: str = field(default="ROLE_NOT_PERMITTED")


READ_MATRIX: tuple[Read, ...] = (
    # The bid and its documents
    Read(
        "GET",
        "/organizations/{org_id}/tenders",
        lambda w: f"/organizations/{w.org_id}/tenders",
        ALL_ROLES,
    ),
    Read("GET", "/tenders/{tender_id}", lambda w: f"/tenders/{w.tender_id}", ALL_ROLES),
    # PR 52: the bid's history, every member's (pricing rows filtered inside).
    Read(
        "GET",
        "/tenders/{tender_id}/history",
        lambda w: f"/tenders/{w.tender_id}/history",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/documents",
        lambda w: f"/tenders/{w.tender_id}/documents",
        ALL_ROLES,
    ),
    Read("GET", "/documents/{document_id}", lambda w: f"/documents/{w.document_id}", ALL_ROLES),
    # PR 54: a document's file, by the document's kind. One route, one row
    # per rule (a test below holds the four). Every kind against every
    # role is test_document_file_access.py.
    Read(
        "GET",
        "/documents/{document_id}/file",
        lambda w: f"/documents/{w.document_id}/file",
        ALL_ROLES,
        note="a bid document every member opens (the RFP)",
    ),
    Read(
        "GET",
        "/documents/{document_id}/file",
        lambda w: f"/documents/{w.workbook_document_id}/file",
        PRICING,
        note="a pricing workbook",
        refused_with="DOCUMENT_RESTRICTED",
    ),
    Read(
        "GET",
        "/documents/{document_id}/file",
        lambda w: f"/documents/{w.resume_document_id}/file",
        PERSONAL_DETAILS,
        note="a resume",
        refused_with="DOCUMENT_RESTRICTED",
    ),
    Read(
        "GET",
        "/documents/{document_id}/file",
        lambda w: f"/documents/{w.accounts_document_id}/file",
        MONEY_PAPERS,
        note="the company's accounts",
        refused_with="DOCUMENT_RESTRICTED",
    ),
    # Requirements
    Read(
        "GET",
        "/tenders/{tender_id}/requirements",
        lambda w: f"/tenders/{w.tender_id}/requirements",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/requirements/{requirement_id}",
        lambda w: f"/requirements/{w.requirement_id}",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/submission-items",
        lambda w: f"/tenders/{w.tender_id}/submission-items",
        ALL_ROLES,
    ),
    # Compliance
    Read(
        "GET",
        "/tenders/{tender_id}/compliance",
        lambda w: f"/tenders/{w.tender_id}/compliance",
        ALL_ROLES,
    ),
    Read(
        "GET", "/compliance/{compliance_id}", lambda w: f"/compliance/{w.compliance_id}", ALL_ROLES
    ),
    Read(
        "GET",
        "/compliance/{compliance_id}/trace",
        lambda w: f"/compliance/{w.compliance_id}/trace",
        ALL_ROLES,
    ),
    # Team
    Read("GET", "/tenders/{tender_id}/roles", lambda w: f"/tenders/{w.tender_id}/roles", ALL_ROLES),
    Read("GET", "/roles/{role_id}/matches", lambda w: f"/roles/{w.role_id}/matches", ALL_ROLES),
    # Proposal and red team
    Read(
        "GET",
        "/tenders/{tender_id}/proposal/sections",
        lambda w: f"/tenders/{w.tender_id}/proposal/sections",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/proposal/sections/{section_id}/claims",
        lambda w: f"/proposal/sections/{w.section_id}/claims",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/proposal/claims/{claim_id}/trace",
        lambda w: f"/proposal/claims/{w.claim_id}/trace",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/redteam-findings",
        lambda w: f"/tenders/{w.tender_id}/redteam-findings",
        ALL_ROLES,
    ),
    # Pricing: need-to-know
    Read(
        "GET",
        "/tenders/{tender_id}/pricing-documents",
        lambda w: f"/tenders/{w.tender_id}/pricing-documents",
        PRICING,
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/pricing-findings",
        lambda w: f"/tenders/{w.tender_id}/pricing-findings",
        PRICING,
    ),
    # PR 54: a sheet's rows, the bid's own prices.
    Read(
        "GET",
        "/pricing-documents/{pricing_document_id}/line-items",
        lambda w: f"/pricing-documents/{w.pricing_document_id}/line-items",
        PRICING,
    ),
    # Readiness and the graph
    Read(
        "GET",
        "/tenders/{tender_id}/readiness",
        lambda w: f"/tenders/{w.tender_id}/readiness",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/graph/status",
        lambda w: f"/tenders/{w.tender_id}/graph/status",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/graph/contradictions",
        lambda w: f"/tenders/{w.tender_id}/graph/contradictions",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/graph/trace",
        lambda w: f"/tenders/{w.tender_id}/graph/trace",
        ALL_ROLES,
        params=lambda w: {"node_label": "Requirement", "node_id": w.requirement_id},
    ),
    Read(
        "POST",
        "/tenders/{tender_id}/graph/impact",
        lambda w: f"/tenders/{w.tender_id}/graph/impact",
        ALL_ROLES,
        body=lambda w: {"knowledge_item_id": w.capability_id},
        note="a read sent by POST",
    ),
    # Runs and gates
    Read(
        "GET",
        "/tenders/{tender_id}/workflow-runs",
        lambda w: f"/tenders/{w.tender_id}/workflow-runs",
        ALL_ROLES,
    ),
    Read("GET", "/workflow-runs/{run_id}", lambda w: f"/workflow-runs/{w.run_id}", ALL_ROLES),
    Read(
        "GET",
        "/workflow-runs/{run_id}/tasks",
        lambda w: f"/workflow-runs/{w.run_id}/tasks",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/workflow-runs/{run_id}/events",
        lambda w: f"/workflow-runs/{w.run_id}/events",
        ALL_ROLES,
    ),
    Read(
        "POST",
        "/workflow-runs/{run_id}/events/ticket",
        lambda w: f"/workflow-runs/{w.run_id}/events/ticket",
        ALL_ROLES,
        note="a read sent by POST: the ticket opens the run's event stream",
    ),
    Read(
        "GET",
        "/workflow-runs/{run_id}/gates",
        lambda w: f"/workflow-runs/{w.run_id}/gates",
        ALL_ROLES,
    ),
    Read("GET", "/gates/{gate_id}", lambda w: f"/gates/{w.gate_id}", ALL_ROLES),
    # Operations: the read action of what each kind produces
    Read(
        "GET",
        "/tenders/{tender_id}/operations/active",
        lambda w: f"/tenders/{w.tender_id}/operations/active",
        ALL_ROLES,
        params=lambda w: {"kind": "redteam_run"},
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/operations/active",
        lambda w: f"/tenders/{w.tender_id}/operations/active",
        ALL_ROLES,
        params=lambda w: {"kind": "proposal_generation"},
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/operations/active",
        lambda w: f"/tenders/{w.tender_id}/operations/active",
        PRICING,
        params=lambda w: {"kind": "commercial_validation"},
    ),
    # PR 56: the kinds with a target (a requirement's two checks, a knowledge
    # item's re-run) are every member's to follow, as what they write is.
    Read(
        "GET",
        "/tenders/{tender_id}/operations/active",
        lambda w: f"/tenders/{w.tender_id}/operations/active",
        ALL_ROLES,
        params=lambda w: {"kind": "compliance_check", "target_id": w.requirement_id},
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/operations/active",
        lambda w: f"/tenders/{w.tender_id}/operations/active",
        ALL_ROLES,
        params=lambda w: {"kind": "reanalysis_rerun", "target_id": w.capability_id},
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/operations/active",
        lambda w: f"/tenders/{w.tender_id}/operations/active",
        ALL_ROLES,
        params=lambda w: {"kind": "requirement_check", "target_id": w.requirement_id},
    ),
    # PR 56: the list of a kind's active operations, by the same rule.
    Read(
        "GET",
        "/tenders/{tender_id}/operations",
        lambda w: f"/tenders/{w.tender_id}/operations",
        ALL_ROLES,
        params=lambda w: {"kind": "compliance_check", "status": "active"},
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/operations",
        lambda w: f"/tenders/{w.tender_id}/operations",
        ALL_ROLES,
        params=lambda w: {"kind": "reanalysis_rerun", "status": "active"},
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/operations",
        lambda w: f"/tenders/{w.tender_id}/operations",
        ALL_ROLES,
        params=lambda w: {"kind": "requirement_check", "status": "active"},
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/operations",
        lambda w: f"/tenders/{w.tender_id}/operations",
        PRICING,
        params=lambda w: {"kind": "commercial_validation", "status": "active"},
    ),
    # PR 61: following a submission pack build is reading what it makes.
    Read(
        "GET",
        "/tenders/{tender_id}/operations/active",
        lambda w: f"/tenders/{w.tender_id}/operations/active",
        SUBMISSION_PACK,
        params=lambda w: {"kind": "submission_pack"},
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/operations",
        lambda w: f"/tenders/{w.tender_id}/operations",
        SUBMISSION_PACK,
        params=lambda w: {"kind": "submission_pack", "status": "active"},
    ),
    Read(
        "GET",
        "/operations/{operation_id}",
        lambda w: f"/operations/{w.submission_pack_operation_id}",
        SUBMISSION_PACK,
    ),
    # PR 61: the pack itself, what it is and its file.
    Read(
        "GET",
        "/tenders/{tender_id}/submission-pack",
        lambda w: f"/tenders/{w.tender_id}/submission-pack",
        SUBMISSION_PACK,
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/submission-pack/file",
        lambda w: f"/tenders/{w.tender_id}/submission-pack/file",
        SUBMISSION_PACK,
    ),
    Read(
        "GET",
        "/operations/{operation_id}",
        lambda w: f"/operations/{w.redteam_operation_id}",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/operations/{operation_id}",
        lambda w: f"/operations/{w.compliance_check_operation_id}",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/operations/{operation_id}",
        lambda w: f"/operations/{w.reanalysis_rerun_operation_id}",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/operations/{operation_id}",
        lambda w: f"/operations/{w.requirement_check_operation_id}",
        ALL_ROLES,
    ),
    # PR 56: the bid's reanalysis claims. Every member reads them; who may
    # apply one again is the POST's own check (can_rerun says it per row).
    Read(
        "GET",
        "/tenders/{tender_id}/reanalysis-claims",
        lambda w: f"/tenders/{w.tender_id}/reanalysis-claims",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/operations/{operation_id}",
        lambda w: f"/operations/{w.proposal_operation_id}",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/operations/{operation_id}",
        lambda w: f"/operations/{w.commercial_operation_id}",
        PRICING,
    ),
    Read(
        "POST",
        "/operations/{operation_id}/events/ticket",
        lambda w: f"/operations/{w.proposal_operation_id}/events/ticket",
        ALL_ROLES,
        note="a read sent by POST: the ticket opens the operation's event stream",
    ),
    Read(
        "POST",
        "/operations/{operation_id}/events/ticket",
        lambda w: f"/operations/{w.commercial_operation_id}/events/ticket",
        PRICING,
        note="a read sent by POST: the ticket opens the operation's event stream",
    ),
    # The talent library and the bid's knowledge (personal details hidden
    # by role inside the responses: test_personal_details_routes.py)
    Read(
        "GET",
        "/organizations/{org_id}/knowledge",
        lambda w: f"/organizations/{w.org_id}/knowledge",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/organizations/{org_id}/employees",
        lambda w: f"/organizations/{w.org_id}/employees",
        ALL_ROLES,
    ),
    # PR 48: the organization's members, names and roles for every role; the
    # email field's own rule is tests/route/test_member_routes.py.
    Read(
        "GET",
        "/organizations/{org_id}/members",
        lambda w: f"/organizations/{w.org_id}/members",
        ALL_ROLES,
    ),
    Read(
        "GET",
        "/knowledge/{knowledge_item_id}",
        lambda w: f"/knowledge/{w.capability_id}",
        ALL_ROLES,
    ),
    Read(
        "GET", "/employees/{knowledge_item_id}", lambda w: f"/employees/{w.employee_id}", ALL_ROLES
    ),
    Read(
        "GET",
        "/tenders/{tender_id}/knowledge-selections",
        lambda w: f"/tenders/{w.tender_id}/knowledge-selections",
        ALL_ROLES,
    ),
    # The import queue (user, 2026-12-02): the talent library's managers only.
    # The capability statement's import is the company's paper, so a talent
    # reviewer reads people's imports and not that one. The list leaves it
    # out for them (test_company_paper_roles.py).
    Read(
        "GET",
        "/organizations/{org_id}/knowledge/import-batches",
        lambda w: f"/organizations/{w.org_id}/knowledge/import-batches",
        TALENT_LIBRARY,
    ),
    Read(
        "GET",
        "/knowledge/import-batches/{batch_id}",
        lambda w: f"/knowledge/import-batches/{w.people_batch_id}",
        TALENT_LIBRARY,
        note="people's resumes",
    ),
    Read(
        "GET",
        "/knowledge/import-batches/{batch_id}/items",
        lambda w: f"/knowledge/import-batches/{w.people_batch_id}/items",
        TALENT_LIBRARY,
        note="people's resumes",
    ),
    Read(
        "GET",
        "/knowledge/import-batches/{batch_id}/holders",
        lambda w: f"/knowledge/import-batches/{w.people_batch_id}/holders",
        TALENT_LIBRARY,
        note="people's resumes",
    ),
    Read(
        "GET",
        "/knowledge/import-batches/{batch_id}",
        lambda w: f"/knowledge/import-batches/{w.batch_id}",
        COMPANY_PAPERS,
        note="the capability statement",
    ),
    Read(
        "GET",
        "/knowledge/import-batches/{batch_id}/items",
        lambda w: f"/knowledge/import-batches/{w.batch_id}/items",
        COMPANY_PAPERS,
        note="the capability statement",
    ),
    Read(
        "GET",
        "/knowledge/import-batches/{batch_id}/holders",
        lambda w: f"/knowledge/import-batches/{w.batch_id}/holders",
        COMPANY_PAPERS,
        note="the capability statement",
    ),
    # PR 67: every role with its actions. The same for every organization, so
    # any signed-in person reads it (test_role_permissions.py has someone in
    # no organization).
    Read("GET", "/auth/role-permissions", lambda w: "/auth/role-permissions", ALL_ROLES),
)

# Reads with no row above, each with its reason.
EXEMPT: dict[tuple[str, str], str] = {
    ("GET", "/auth/me"): "the caller's own account; no organization",
    ("GET", "/health/live"): "liveness; no organization data",
    ("GET", "/health/ready"): "readiness of the process; no organization data",
    ("GET", "/metrics"): "process metrics; no organization data",
    ("GET", "/workflow-runs/{run_id}/events/stream"): (
        "a long-lived stream; its ticket route is in the matrix and the stream checks the same action"
    ),
    ("GET", "/operations/{operation_id}/events/stream"): (
        "a long-lived stream; its ticket route is in the matrix and the stream checks the same action"
    ),
}

# Reads sent by POST: the completeness test looks for these as well as every GET.
READ_POSTS = frozenset(
    {
        ("POST", "/tenders/{tender_id}/graph/impact"),
        ("POST", "/workflow-runs/{run_id}/events/ticket"),
        ("POST", "/operations/{operation_id}/events/ticket"),
    }
)

# Reads whose permission is deliberately not a read action, each with its reason.
AUTHORING_ACTION_EXCEPTIONS: dict[tuple[str, str], str] = {
    ("GET", "/organizations/{org_id}/knowledge/import-batches"): (
        "the import queue stays with the talent library's managers (user, 2026-12-02)"
    ),
    ("GET", "/knowledge/import-batches/{batch_id}"): (
        "the import queue stays with the talent library's managers (user, 2026-12-02)"
    ),
    ("GET", "/knowledge/import-batches/{batch_id}/items"): (
        "the import queue stays with the talent library's managers (user, 2026-12-02)"
    ),
    ("GET", "/knowledge/import-batches/{batch_id}/holders"): (
        "the import queue stays with the talent library's managers (user, 2026-12-02)"
    ),
}

# Reads checked inside the route rather than by a permission dependency.
CHECKED_IN_ROUTE: dict[tuple[str, str], str] = {
    ("GET", "/auth/me"): "no organization to check",
    ("GET", "/auth/role-permissions"): "no organization to check; signed in is enough",
    ("GET", "/health/live"): "no organization to check",
    ("GET", "/health/ready"): "no organization to check",
    ("GET", "/metrics"): "no organization to check",
    ("GET", "/tenders/{tender_id}/operations/active"): "operations._KIND_ACTIONS, checked below",
    ("GET", "/tenders/{tender_id}/operations"): "operations._KIND_ACTIONS, checked below",
    ("GET", "/operations/{operation_id}"): "operations._KIND_ACTIONS, checked below",
    ("POST", "/operations/{operation_id}/events/ticket"): "operations._KIND_ACTIONS, checked below",
    ("GET", "/operations/{operation_id}/events/stream"): "operations._KIND_ACTIONS, checked below",
}


def _read_routes() -> dict[tuple[str, str], RouteContext]:
    """Every API route's effective method and path, routers' prefixes
    included. FastAPI keeps an included router as one entry in app.routes,
    so the routes are walked with routing.iter_route_contexts, the same
    public walk FastAPI's own OpenAPI generation uses."""
    routes: dict[tuple[str, str], RouteContext] = {}
    for route in iter_route_contexts(app.routes):
        if not isinstance(route.original_route, APIRoute):
            continue
        for method in route.methods or ():
            key = (method, route.path)
            if method == "GET" or key in READ_POSTS:
                routes[key] = route
    return routes


def _rbac_actions(route: RouteContext) -> set[str]:
    """Every permission action the route's dependencies name
    (dependencies.require_permission and its variants record theirs; one that
    asks for another action by what it finds records all of them)."""
    actions: set[str] = set()
    pending = list(route.dependant.dependencies)
    while pending:
        dependant = pending.pop()
        action = getattr(dependant.call, "rbac_action", None)
        if action is not None:
            actions.add(action)
        actions |= getattr(dependant.call, "rbac_actions", frozenset())
        pending.extend(dependant.dependencies)
    return actions


def test_every_read_route_is_in_the_matrix():
    in_matrix = {(read.method, read.template) for read in READ_MATRIX}
    listed = in_matrix | set(EXEMPT)
    routes = set(_read_routes())

    assert routes - listed == set(), "read routes missing from READ_MATRIX or EXEMPT"
    assert listed - routes == set(), "READ_MATRIX or EXEMPT names a route that does not exist"
    assert in_matrix & set(EXEMPT) == set(), "a route is both in the matrix and exempt"


def test_the_file_route_has_a_row_per_rule():
    """PR 54: the file route's answer depends on the document's kind, so it
    has a row for each of the four rules (as the operation reads have a
    row per kind of operation), and each says which with a note. Only it
    refuses a member with DOCUMENT_RESTRICTED."""
    file_rows = [read for read in READ_MATRIX if read.template == "/documents/{document_id}/file"]
    assert [(read.note, read.allowed, read.refused_with) for read in file_rows] == [
        ("a bid document every member opens (the RFP)", ALL_ROLES, "ROLE_NOT_PERMITTED"),
        ("a pricing workbook", PRICING, "DOCUMENT_RESTRICTED"),
        ("a resume", PERSONAL_DETAILS, "DOCUMENT_RESTRICTED"),
        ("the company's accounts", MONEY_PAPERS, "DOCUMENT_RESTRICTED"),
    ]
    assert {read.template for read in READ_MATRIX if read.refused_with != "ROLE_NOT_PERMITTED"} == {
        "/documents/{document_id}/file"
    }


def test_no_read_route_depends_on_an_authoring_action():
    offenders: list[str] = []
    for key, route in sorted(_read_routes().items()):
        actions = _rbac_actions(route)
        if key in CHECKED_IN_ROUTE:
            assert actions == set(), f"{key} is listed as checked in the route but has {actions}"
            continue
        if not actions:
            offenders.append(f"{key}: no permission dependency")
            continue
        not_reads = actions - READ_ACTIONS
        if not_reads and key not in AUTHORING_ACTION_EXCEPTIONS:
            offenders.append(f"{key}: {sorted(not_reads)}")
    assert offenders == [], "reads behind an action that is not a read action:\n" + "\n".join(
        offenders
    )

    # The operation routes check inside the route, by kind: each kind's
    # action must be a read action too.
    assert set(_KIND_ACTIONS.values()) <= READ_ACTIONS, _KIND_ACTIONS


@pytest.mark.asyncio
async def test_every_read_answers_each_role_as_the_matrix_says(
    client: TestClient, register_actor, add_member_with_role
):
    # The read world with the company's money papers in it, so the same calls
    # show that no response gives their words to a role that cannot open them
    # (test_money_paper_text.py, which asks for the papers' own rows too).
    world = (await build_money_world(client, register_actor, add_member_with_role)).read

    mismatches: list[str] = []
    for read in READ_MATRIX:
        path = read.path(world)
        params = read.params(world) if read.params else None
        body = read.body(world) if read.body else None
        for role in ROLES:
            response = client.request(
                read.method, path, params=params, json=body, headers=world.headers[role]
            )
            label = f"{read.method} {read.template} {params or ''} as {role}"
            came, may = planted_in(response.text), figures_for(read.template, OWN, role)
            if came != may:
                mismatches.append(f"{label}: gives {sorted(came)}, not {sorted(may)}")
            if role in read.allowed:
                if response.status_code != 200:
                    mismatches.append(
                        f"{label}: expected 200, got {response.status_code} {response.text[:200]}"
                    )
            else:
                code = (
                    (response.json().get("error") or {}).get("code")
                    if response.status_code == 403
                    else None
                )
                if response.status_code != 403 or code != read.refused_with:
                    mismatches.append(
                        f"{label}: expected 403 {read.refused_with}, got {response.status_code} {response.text[:200]}"
                    )

    assert mismatches == [], f"{len(mismatches)} route and role pairs differ:\n" + "\n".join(
        mismatches
    )


# PR 50 (item 66's B4, decision 0146): a pricing sheet's total is the bid's
# own price. It is served only by reads the matrix gives to PRICING, wherever
# a response carries it, nested or listed: a later route that embeds a
# pricing document (a gate payload, history, the submission pack) fails here
# until someone decides who reads it. The estimated value is the opposite: a
# published bid fact on TenderResponse, for every member.
# PR 54 adds the fields of a sheet's rows: a rate, a quantity and a line
# total are pricing as much as the grand total is.
PRICING_FIELDS = frozenset(
    {
        "amount",
        "amount_unit",
        "formula",
        "grand_total",
        # PR 57: the total multiplied out to rupees.
        "grand_total_in_rupees",
        "grand_total_source",
        "line_total",
        "quantity",
        "raw_value",
        "rows",
        "rows_checked",
        "unit_cost",
    }
)


def _schema_refs(node):
    if isinstance(node, dict):
        if "$ref" in node:
            yield node["$ref"].rsplit("/", 1)[-1]
        for value in node.values():
            yield from _schema_refs(value)
    elif isinstance(node, list):
        for value in node:
            yield from _schema_refs(value)


def _routes_serving(field_names: frozenset[str]) -> dict[tuple[str, str], set[str]]:
    """Each route whose 2xx response reaches a component schema with one of
    these fields, and those schemas' names."""
    spec = app.openapi()
    components = spec["components"]["schemas"]
    found: dict[tuple[str, str], set[str]] = {}
    for path, operations in spec["paths"].items():
        for method, operation in operations.items():
            reached: set[str] = set()
            for code, response in operation.get("responses", {}).items():
                if code.startswith("2"):
                    reached.update(_schema_refs(response))
            pending = list(reached)
            while pending:
                for name in _schema_refs(components.get(pending.pop(), {})):
                    if name not in reached:
                        reached.add(name)
                        pending.append(name)
            holders = {
                name
                for name in reached
                if field_names & set(components.get(name, {}).get("properties", {}))
            }
            if holders:
                found[(method.upper(), path)] = holders
    return found


# PR 57: a write whose answer carries pricing data (a workbook's unit). A
# write has no row in READ_MATRIX, so it is named here with the one
# permission action it must sit behind, and that action's roles must be
# exactly PRICING, written out above. Any other route that serves a pricing
# field still fails the test below until someone decides who reads it.
# tests/route/test_workbook_unit.py calls this route as every role.
PRICING_WRITES: dict[tuple[str, str], str] = {
    ("PUT", "/documents/{document_id}/amount-unit"): "resolve_commercial_finding",
}


def test_pricing_amounts_are_served_only_on_pricing_reads():
    allowed = {(read.method, read.template): read.allowed for read in READ_MATRIX}
    serving = _routes_serving(PRICING_FIELDS)
    assert ("GET", "/tenders/{tender_id}/pricing-documents") in serving, "the walk found nothing"
    wrong = sorted(
        f"{method} {path} ({', '.join(sorted(holders))})"
        for (method, path), holders in serving.items()
        if allowed.get((method, path)) != PRICING and (method, path) not in PRICING_WRITES
    )
    assert wrong == [], "a route serves a pricing sheet's total to more than the pricing roles"


def test_a_write_that_answers_with_pricing_data_is_the_pricing_roles_own():
    serving = _routes_serving(PRICING_FIELDS)
    in_matrix = {(read.method, read.template) for read in READ_MATRIX}
    routes = {
        (method, route.path): route
        for route in iter_route_contexts(app.routes)
        if isinstance(route.original_route, APIRoute)
        for method in route.methods or ()
    }
    for key, action in PRICING_WRITES.items():
        assert key in routes, f"{key} is not a route"
        assert key in serving, f"{key} serves no pricing field: take it off PRICING_WRITES"
        assert key not in in_matrix and key[0] != "GET", (
            f"{key} is a read: it belongs in the matrix"
        )
        assert _rbac_actions(routes[key]) == {action}, key
        assert frozenset(role.value for role in ACTION_ROLES[action]) == PRICING, (
            f"{action} is no longer the pricing roles' alone"
        )


def test_the_estimated_value_is_a_bid_fact_every_member_reads():
    serving = _routes_serving(frozenset({"estimated_value"}))
    # PR 51: the bid list's item extends TenderResponse, and OpenAPI writes
    # an inherited model's fields out again, so it is a holder of its own.
    assert {name for holders in serving.values() for name in holders} == {
        "TenderResponse",
        "BidListItemResponse",
    }
    allowed = {(read.method, read.template): read.allowed for read in READ_MATRIX}
    for read_key in (("GET", "/tenders/{tender_id}"), ("GET", "/organizations/{org_id}/tenders")):
        assert read_key in serving
        assert allowed[read_key] == ALL_ROLES, read_key
