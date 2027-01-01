from tenderos_backend.core.enums import Role

# Transcribed verbatim from Build Guide Part H (RBAC Matrix). Only "create_bid"
# and "manage_users_roles" have real callers in B2 (tender creation, membership
# creation); the rest are here now because the table itself is fully locked and
# small - later blocks reference these same keys rather than re-transcribing.
ACTION_ROLES: dict[str, frozenset[Role]] = {
    "create_bid": frozenset({Role.BID_MANAGER, Role.ADMIN}),
    "upload_client_docs": frozenset(
        {
            Role.BID_MANAGER,
            Role.SOLUTION_ARCHITECT,
            Role.COMMERCIAL_REVIEWER,
            Role.PROPOSAL_WRITER,
            Role.ADMIN,
        }
    ),
    "review_requirements": frozenset(
        {Role.BID_MANAGER, Role.SOLUTION_ARCHITECT, Role.PROPOSAL_WRITER, Role.ADMIN}
    ),
    "approve_compliance": frozenset(
        {Role.BID_MANAGER, Role.SOLUTION_ARCHITECT, Role.APPROVER, Role.ADMIN}
    ),
    "select_resource": frozenset(
        {Role.BID_MANAGER, Role.TALENT_REVIEWER, Role.APPROVER, Role.ADMIN}
    ),
    "resolve_commercial_finding": frozenset(
        {Role.BID_MANAGER, Role.COMMERCIAL_REVIEWER, Role.APPROVER, Role.ADMIN}
    ),
    "edit_proposal": frozenset(
        {Role.BID_MANAGER, Role.SOLUTION_ARCHITECT, Role.PROPOSAL_WRITER, Role.ADMIN}
    ),
    "resolve_redteam_finding": frozenset(
        {
            Role.BID_MANAGER,
            Role.SOLUTION_ARCHITECT,
            Role.TALENT_REVIEWER,
            Role.COMMERCIAL_REVIEWER,
            Role.PROPOSAL_WRITER,
            Role.APPROVER,
            Role.ADMIN,
        }
    ),
    "final_readiness_approval": frozenset({Role.APPROVER, Role.ADMIN}),
    # The library, by what an item is about. One action covered all of it
    # until company papers could be in it, and then a talent reviewer could
    # have archived the accounts. People's papers and records (employees,
    # certificates, resumes) are the first; the company's ordinary papers, the
    # capability statement and the projects and capabilities read from it are
    # the second; the money papers are the third. Which one an item needs is
    # knowledge_service.manage_action_for_item's to say.
    "manage_people_records": frozenset(
        {Role.BID_MANAGER, Role.SOLUTION_ARCHITECT, Role.TALENT_REVIEWER, Role.ADMIN}
    ),
    "manage_company_papers": frozenset({Role.BID_MANAGER, Role.SOLUTION_ARCHITECT, Role.ADMIN}),
    "manage_money_papers": frozenset({Role.BID_MANAGER, Role.COMMERCIAL_REVIEWER, Role.ADMIN}),
    "manage_users_roles": frozenset({Role.ADMIN}),
    # Not in Part H's matrix - added in B3 alongside POST /workflow-runs/{id}/cancel
    # (G3 lists the route, I6 defines cancellation semantics, but no RBAC row
    # names who may call it). Mirrors "Create bid"'s bid_manager+admin row with
    # approver added, since approver already sits above bid_manager in every
    # other gate-adjacent row (compliance, resource, commercial, final readiness).
    "cancel_workflow_run": frozenset({Role.BID_MANAGER, Role.APPROVER, Role.ADMIN}),
    # B10 (G12): Part H's matrix has no "Graph" row at all. view_graph covers
    # the 4 read/compute routes (status, impact, contradictions, trace) -
    # full 7-role breadth, same as resolve_redteam_finding (the widest
    # existing action), justified by PRD 27.13's own invariant (people reach
    # traceability through their everyday workflows, not only through a
    # screen kept for admins) and by impact/contradiction analysis being inherently
    # cross-cutting across compliance/talent/proposal, not owned by one
    # specialist role. trigger_graph_projection (the manual POST .../
    # graph/project trigger) is narrower - same set as edit_proposal, since
    # forcing a recompute is closer to a content-management action than
    # passive viewing.
    "view_graph": frozenset(
        {
            Role.BID_MANAGER,
            Role.SOLUTION_ARCHITECT,
            Role.TALENT_REVIEWER,
            Role.COMMERCIAL_REVIEWER,
            Role.PROPOSAL_WRITER,
            Role.APPROVER,
            Role.ADMIN,
        }
    ),
    "trigger_graph_projection": frozenset(
        {Role.BID_MANAGER, Role.SOLUTION_ARCHITECT, Role.PROPOSAL_WRITER, Role.ADMIN}
    ),
    # B12 (G11): Part H's matrix has "Final readiness approval" (the GATE
    # decision, APPROVER/ADMIN-only) but no row for reading or generating
    # the readiness REPORT itself - the same gap B10 found for graph reads,
    # resolved the same way. view_readiness mirrors view_graph's full
    # 7-role breadth: readiness blockers span compliance/talent/commercial/
    # red-team, so it's inherently cross-cutting like graph impact, and
    # PRD §10.13's own transparency requirement ("explain why the bid is
    # not ready") argues against restricting it to approvers only - a bid
    # manager needs to see the SAME blocker list before ever reaching the
    # final gate, not just the approver deciding it. generate_readiness
    # (the manual POST .../readiness/generate trigger, mirroring B10/B11's
    # own manual-trigger precedent) is narrower, same base set as trigger_
    # graph_projection - forcing a recompute, not passive viewing - PLUS
    # Role.APPROVER specifically (a real gap trigger_graph_projection
    # itself doesn't have to worry about): an approver sitting on a
    # final_readiness gate that decide_gate is refusing to let them waive
    # past (a stale or not-ready report) needs to be able to regenerate it
    # themselves rather than being blocked on someone else with a narrower
    # role doing it for them.
    "view_readiness": frozenset(
        {
            Role.BID_MANAGER,
            Role.SOLUTION_ARCHITECT,
            Role.TALENT_REVIEWER,
            Role.COMMERCIAL_REVIEWER,
            Role.PROPOSAL_WRITER,
            Role.APPROVER,
            Role.ADMIN,
        }
    ),
    "generate_readiness": frozenset(
        {Role.BID_MANAGER, Role.SOLUTION_ARCHITECT, Role.PROPOSAL_WRITER, Role.APPROVER, Role.ADMIN}
    ),
    # B13 (G3): GET /workflow-runs/{id}, .../tasks, .../events, and the new
    # GET /tenders/{id}/workflow-runs had all been gated on create_bid
    # (Bid manager/Admin only) since B3 - wrong, not merely inconsistent:
    # create_bid is an authoring action, and gating a READ of run status
    # behind it hides that status from Architect/Talent reviewer/
    # Commercial reviewer/Proposal writer/Approver - five roles actively
    # working the tender - which sits directly against B13's own "no
    # hidden auto-approval" functional requirement (a human can't watch
    # for a problem in a process they can't see). Retrofitted to full
    # 7-role breadth, matching view_graph/view_readiness's own precedent,
    # rather than adding this one action correctly while leaving the
    # three existing routes on the old one - the same asymmetry the
    # set_knowledge_selection/set_candidate_selection cross-tenant fix
    # rejected in the opposite direction (a fix applied to one call site
    # and assumed to cover its sibling). Cheap to fix now; expensive once
    # B14's SSE subscription lands on list_events and inherits whichever
    # RBAC shape this action still has then.
    #
    # This is the FOURTH instance of the same shape - view_graph (B10),
    # view_readiness (B12), view_workflow (B13), and view_gates (B13,
    # immediately below - found in the very same pass as this one, in a
    # module this fix hadn't even touched yet) - which makes it a
    # pattern worth naming, not unrelated coincidences: Part H's matrix
    # was written around eleven AUTHORING actions (create, upload,
    # approve, select, resolve, edit, manage) and has never once named a
    # read action. Every read-only surface built since B10 has had to
    # invent one from scratch, each time discovered only when a block
    # happened to look. No later block should assume a route it's
    # building has legitimate RBAC just because it reuses an
    # already-named action from Part H - checking whether that action's
    # own *shape* (authoring vs. reading) actually matches what the new
    # route does is what view_graph/view_readiness/view_workflow/
    # view_gates all eventually had to do the hard way.
    "view_workflow": frozenset(
        {
            Role.BID_MANAGER,
            Role.SOLUTION_ARCHITECT,
            Role.TALENT_REVIEWER,
            Role.COMMERCIAL_REVIEWER,
            Role.PROPOSAL_WRITER,
            Role.APPROVER,
            Role.ADMIN,
        }
    ),
    # B13 (gates.py): GET /workflow-runs/{id}/gates and GET /gates/{id}
    # were both gated on create_bid too - the fourth instance of the
    # exact shape documented above, found while typing GateResponse for
    # the shared gate-control component, not while looking for RBAC bugs.
    # Deciding a gate (POST .../decision) already uses a different,
    # correctly narrow dependency - require_gate_decision_permission,
    # which dispatches per gate_type via orchestration/gates.py's own
    # GATE_TYPE_ACTIONS - so only the two reads needed this action, not
    # the decision route too.
    "view_gates": frozenset(
        {
            Role.BID_MANAGER,
            Role.SOLUTION_ARCHITECT,
            Role.TALENT_REVIEWER,
            Role.COMMERCIAL_REVIEWER,
            Role.PROPOSAL_WRITER,
            Role.APPROVER,
            Role.ADMIN,
        }
    ),
    # B13 (§7 step 10, item e of the B13 plan): GET /proposal/claims/{id}/
    # trace was gated on edit_proposal (4 roles); GET /compliance/{id}/
    # trace was gated on approve_compliance (4 roles, a different 4 -
    # Approver instead of Proposal writer). Both are the fifth and sixth
    # instances of the same shape named at view_workflow's own comment
    # above (a read gated on a narrow authoring action) - found this time
    # not by inspection but because Screen 15 (Readiness) makes it
    # concrete: the Approver deciding final_gate has no way to open the
    # drawer explaining why a claim/compliance finding is unsupported, and
    # resolve_redteam_finding (already 7-role) can target either a claim
    # or a compliance entry (redteam_findings.target_type is free-form
    # TEXT, no CHECK constraint - confirmed against Part C), so any of the
    # seven roles resolving a finding may need to inspect what it targets,
    # not just Approver. Both widened to the full 7-role breadth,
    # matching resolve_redteam_finding's own precedent for "any role might
    # need this, don't restrict by specialism." Every other G7/G10 route
    # (list/patch/approve/generate) stays on its existing authoring
    # action, unchanged - only these two read paths move.
    "view_proposal_trace": frozenset(
        {
            Role.BID_MANAGER,
            Role.SOLUTION_ARCHITECT,
            Role.TALENT_REVIEWER,
            Role.COMMERCIAL_REVIEWER,
            Role.PROPOSAL_WRITER,
            Role.APPROVER,
            Role.ADMIN,
        }
    ),
    "view_compliance_trace": frozenset(
        {
            Role.BID_MANAGER,
            Role.SOLUTION_ARCHITECT,
            Role.TALENT_REVIEWER,
            Role.COMMERCIAL_REVIEWER,
            Role.PROPOSAL_WRITER,
            Role.APPROVER,
            Role.ADMIN,
        }
    ),
    # I5 (Build Guide :2755-2763): "require bid-manager approval to
    # continue." Not in Part H's matrix at all - I5 postdates it, same gap
    # shape as cancel_workflow_run above. Approver added alongside
    # bid_manager, not bid_manager+admin alone - matching every other
    # gate-adjacent row in this table (approve_compliance, select_resource,
    # resolve_commercial_finding, final_readiness_approval all include
    # Approver), the same reasoning cancel_workflow_run's own comment
    # already gives: Approver sits above Bid manager in every other
    # gate-adjacent row here, not narrower.
    "approve_cost_budget": frozenset({Role.BID_MANAGER, Role.APPROVER, Role.ADMIN}),
    # Plan item 73, decision 2 (user, 2026-11-13): deciding the
    # finding-resolution gate accepts whatever critical findings are still
    # open and moves the run on to readiness, so it is narrowed to the roles
    # that own the bid's outcome. It used to share resolve_redteam_finding
    # (all seven roles), which still governs resolving one finding at a
    # time (routes/redteam.py), unchanged.
    "decide_finding_resolution_gate": frozenset({Role.BID_MANAGER, Role.APPROVER, Role.ADMIN}),
    # PR 47 (item 66, decision 0142): reads of a bid's technical work - the
    # bid itself, its documents, requirements, submission items, compliance,
    # roles and matches, the proposal and red-team findings - for every
    # member. These reads sat behind the authoring action of whoever writes
    # the rows (create_bid, review_requirements, edit_proposal and so on),
    # the same shape view_gates/view_workflow fixed, so a role that could
    # open a review could not read what the review was about. One action
    # for all of them because no area of the bid is need-to-know except
    # pricing and personal details, which have their own two actions below.
    "view_bid": frozenset(
        {
            Role.BID_MANAGER,
            Role.SOLUTION_ARCHITECT,
            Role.TALENT_REVIEWER,
            Role.COMMERCIAL_REVIEWER,
            Role.PROPOSAL_WRITER,
            Role.APPROVER,
            Role.ADMIN,
        }
    ),
    # PR 47: pricing is need-to-know. The same four roles that already read
    # it through resolve_commercial_finding; its own read action so new
    # pricing reads (B4's total, B5's line items, the file route) name a
    # read, not the authoring action they happen to share roles with.
    "view_pricing": frozenset(
        {Role.BID_MANAGER, Role.COMMERCIAL_REVIEWER, Role.APPROVER, Role.ADMIN}
    ),
    # Audited accounts, bank letters, tax papers and any company paper nobody
    # has sorted: opening one, and reading what TenderOS wrote after reading
    # one. The same four roles as view_pricing today, and an action of its own
    # because who sees prices and who opens the accounts are to be set apart
    # later. Asked through tenderos_api.redaction.reader_for, never here, so
    # that setting has one place to go.
    "view_money_papers": frozenset(
        {Role.BID_MANAGER, Role.COMMERCIAL_REVIEWER, Role.APPROVER, Role.ADMIN}
    ),
    # PR 47: the talent library and the bid's knowledge selections, for every
    # member (names, titles, experience, fit). Personal details inside these
    # responses are hidden unless the caller also holds view_personal_details.
    "view_knowledge": frozenset(
        {
            Role.BID_MANAGER,
            Role.SOLUTION_ARCHITECT,
            Role.TALENT_REVIEWER,
            Role.COMMERCIAL_REVIEWER,
            Role.PROPOSAL_WRITER,
            Role.APPROVER,
            Role.ADMIN,
        }
    ),
    # PR 47 (user, 2026-12-02): an employee's email, professional location
    # and resume file are need-to-know, readable by the roles that manage the
    # talent library. The same set as manage_people_records today, kept as its
    # own read action so the two can change apart without one silently moving
    # the other. Not a route guard: tenderos_api.redaction reads it to decide
    # which fields a response hides.
    "view_personal_details": frozenset(
        {Role.BID_MANAGER, Role.SOLUTION_ARCHITECT, Role.TALENT_REVIEWER, Role.ADMIN}
    ),
    # PR 48 (decision 3): the organization's members, their names and roles,
    # for every member. A member's email is shown only to a caller holding
    # manage_users_roles (tenderos_api.redaction), the admin who manages them.
    "view_members": frozenset(
        {
            Role.BID_MANAGER,
            Role.SOLUTION_ARCHITECT,
            Role.TALENT_REVIEWER,
            Role.COMMERCIAL_REVIEWER,
            Role.PROPOSAL_WRITER,
            Role.APPROVER,
            Role.ADMIN,
        }
    ),
    # PR 61: the submission pack carries the pricing workbooks and the
    # selected people's resumes as uploaded, contact details included, so
    # both building it and reading it need both need-to-know reads. Its
    # compliance statement prints every answer's sentence, one written after
    # reading a money paper too, so they need view_money_papers as well. Only
    # the bid manager and the admin hold all three
    # (test_pack_roles_hold_pricing_and_personal_details keeps each a subset
    # of that intersection).
    "build_submission_pack": frozenset({Role.BID_MANAGER, Role.ADMIN}),
    "view_submission_pack": frozenset({Role.BID_MANAGER, Role.ADMIN}),
    # PR 63: Check again, when the proposal's claims could not be grounded
    # again after a compliance answer changed (the claims_not_regrounded
    # blocker). The bid manager runs the bid; the admin may do anything.
    # Not the approver: the blocker cannot be waived, and the person who
    # signs off is not the one who clears what holds the sign-off back.
    "reground_claims": frozenset({Role.BID_MANAGER, Role.ADMIN}),
}

# PR 47: the actions that only read. The read-access matrix test
# (tests/route/test_read_access_matrix.py) fails any GET route that depends
# on an action outside this set and is not on its own short list of
# deliberate exceptions, so a new read cannot quietly sit behind an
# authoring action again (the six earlier instances are recorded above).
READ_ACTIONS: frozenset[str] = frozenset(
    {
        "view_bid",
        "view_pricing",
        "view_money_papers",
        "view_knowledge",
        "view_graph",
        "view_readiness",
        "view_workflow",
        "view_gates",
        "view_proposal_trace",
        "view_compliance_trace",
        "view_members",
        "view_submission_pack",
    }
)


def actions_for(role: Role) -> list[str]:
    """The names of the actions this role may take, sorted (PR 67). Read from
    ACTION_ROLES on every call, so whatever serves it cannot differ from what
    the permission checks enforce."""
    return sorted(action for action, roles in ACTION_ROLES.items() if role in roles)
