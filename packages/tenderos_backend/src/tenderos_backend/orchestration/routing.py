from langgraph.graph import END

from tenderos_backend.orchestration.gates import REDO_ENTRY_NODE, redo_reopens
from tenderos_backend.orchestration.state import SignOffRedo, TenderState

# Both a "reject" and a "request_changes" decision must stop the run from
# advancing - they differ in what the fine-grained status/coarse read says
# happened (rejected -> failed; changes_requested -> its own terminal
# changes_requested, plan item 71), not
# in whether the graph proceeds. Every route_after_*_gate function below
# checks against this pair rather than "rejected" alone.
_GATE_HALT_STATUSES = frozenset({"rejected", "changes_requested"})

# PR 59 (B10), the send-back loop. A gate whose decision is request_changes
# sets state["send_back"] (and, from PR 59, a status outside the halt set),
# its router sends the run to cost_budget_gate (every loop passes the cost
# check first, D5), and route_after_cost_budget_gate sends it on to the step
# below. The step then reaches its own gate again, which reopens as a new
# row (gates.reopened_send_back_number) and clears send_back when decided.
_SEND_BACK_STEP = {
    "requirement_review": "requirement_extraction",
    "compliance_review": "specialist_dispatch",
    "resource_selection": "specialist_dispatch",
    "commercial_approval": "specialist_dispatch",
    "finding_resolution": "proposal_drafting",
}
# A specialist send-back dispatches its one specialist, and the join then
# returns the run to that specialist's own gate, not to the first post-join
# gate: the gates before it in the line are already decided.
_SEND_BACK_JOIN_GATE = {
    "compliance_review": "compliance_gate",
    "resource_selection": "resource_selection_gate",
    "commercial_approval": "commercial_approval_gate",
}


# PR 60 (B10), the sign-off redo. The three reviews after the join, in the
# order the run takes them, with each one's gate node.
_POST_JOIN_GATES = (
    ("compliance_review", "compliance_gate"),
    ("resource_selection", "resource_selection_gate"),
    ("commercial_approval", "commercial_approval_gate"),
)


def _sent_back_from(state: TenderState, gate_type: str) -> bool:
    send_back = state.get("send_back")
    return send_back is not None and send_back["gate_type"] == gate_type


def _next_redo_gate(redo: SignOffRedo, after: str | None) -> str:
    """PR 60 (D6): in a sign-off redo, the gate node of the next review
    after the review `after` (None: from the join) that the redo reopens,
    or proposal_drafting when no later review reopens. A review the redo
    does not reopen is passed by: its gate node is never entered, so it
    can't wait on its approved row."""
    started = after is None
    for gate_type, node in _POST_JOIN_GATES:
        if started and redo_reopens(redo["from_step"], gate_type):
            return node
        if gate_type == after:
            started = True
    return "proposal_drafting"


def _run_ended(state: TenderState) -> bool:
    # Decision 16 (PR 59): a step that found its run ended returned only
    # {"run_ended": True}; the graph ends at that step.
    return bool(state.get("run_ended"))


def route_after_requirement_gate(state: TenderState) -> str:
    # I5's cost_budget_gate sits immediately before specialist_dispatch now
    # (see cost_budget.py's own docstring) - every path that used to go
    # straight to specialist_dispatch goes through it first instead. A
    # requirements send-back goes there too: the cost check comes before
    # extraction runs again, and route_after_cost_budget_gate tells the two
    # apart by send_back.
    if state["status"] in _GATE_HALT_STATUSES:
        return END
    return "cost_budget_gate"


def route_after_compliance_gate(state: TenderState) -> str:
    # compliance_gate sits after specialist_join, before resource_selection_
    # gate (see compliance_gate_node's own docstring for why it's positioned
    # there and not nested inside compliance_analysis's Send()'d branch).
    #
    # PR 60 (D6): in a sign-off redo, on to the next review the redo
    # reopens, or to drafting when none does (a Compliance redo reopens
    # Compliance only). Checked after this review's own send-back, so a
    # review sent back inside the redo loops as in PR 59.
    if state["status"] in _GATE_HALT_STATUSES:
        return END
    if _sent_back_from(state, "compliance_review"):
        return "cost_budget_gate"
    redo = state.get("sign_off_redo")
    if redo is not None:
        return _next_redo_gate(redo, "compliance_review")
    return "resource_selection_gate"


def route_after_resource_selection_gate(state: TenderState) -> str:
    # Same sequential-slot reasoning as compliance_gate above, and the same
    # PR 60 rule: a Team or Requirements redo does not reopen Pricing.
    if state["status"] in _GATE_HALT_STATUSES:
        return END
    if _sent_back_from(state, "resource_selection"):
        return "cost_budget_gate"
    redo = state.get("sign_off_redo")
    if redo is not None:
        return _next_redo_gate(redo, "resource_selection")
    return "commercial_approval_gate"


def route_after_commercial_approval_gate(state: TenderState) -> str:
    # Same sequential-slot reasoning as the two gates above - the last of
    # the three post-join gates. Routes into proposal_drafting (B9) rather
    # than straight to final_gate now - the "pass-through seam" the B8 plan
    # flagged in advance.
    if state["status"] in _GATE_HALT_STATUSES:
        return END
    if _sent_back_from(state, "commercial_approval"):
        return "cost_budget_gate"
    return "proposal_drafting"


def route_after_requirement_extraction(state: TenderState) -> str:
    # Decision 16 (PR 59): END if extraction stopped because its run ended,
    # so requirement_gate never opens on a partial extraction.
    if _run_ended(state):
        return END
    return "requirement_gate"


def route_after_proposal_drafting(state: TenderState) -> str:
    # Decision 16 (PR 59), the same rule after drafting.
    if _run_ended(state):
        return END
    return "project_graph"


def route_after_specialist_join(state: TenderState) -> str:
    # B11: specialist_join fires both on the first pass (after all 3
    # specialists Send()) AND on a revision pass where targeted_replan
    # dispatched compliance_analysis - the ONLY corrective task_type that
    # goes through specialist_dispatch at all (a proposal_revision-only
    # revision routes straight to proposal_drafting and never reaches this
    # node - see route_after_targeted_replan). revision_count > 0 is
    # therefore an unambiguous signal that this is a revision pass: skip
    # the three post-join gates entirely (they already ran their course on
    # the first pass; re-opening them here isn't in B11's build list and
    # would re-litigate decisions a human already approved) and go straight
    # to proposal_drafting, same as those three gates' own eventual exit.
    #
    # PR 59: two checks come first. A specialist that found its run ended
    # (decision 16) ends the graph here. A send-back pass returns to the
    # sent-back specialist's own gate. It is checked before revision_count:
    # in PR 59 a specialist send-back always comes before any red-team
    # revision, but PR 60's sign-off send-back can return to a specialist
    # after revisions have moved revision_count above 0, and that pass must
    # reopen its review, not skip to drafting.
    #
    # PR 60 (D6): a sign-off redo's join goes to the first review the redo
    # reopens, before the revision_count check for the same reason. The
    # join is only reached in a redo that dispatched specialists, and each
    # of those reopens at least one post-join review.
    if _run_ended(state):
        return END
    send_back = state.get("send_back")
    if send_back is not None and send_back["gate_type"] in _SEND_BACK_JOIN_GATE:
        return _SEND_BACK_JOIN_GATE[send_back["gate_type"]]
    redo = state.get("sign_off_redo")
    if redo is not None:
        return _next_redo_gate(redo, None)
    if state.get("revision_count", 0) > 0:
        return "proposal_drafting"
    return "compliance_gate"


def route_after_red_team(state: TenderState) -> str:
    # The review_router from R2's diagram - routing logic, not a node (see
    # the plan's Q1 answer). Three independent checks, in order:
    #   1. Nothing open at all -> readiness_generation (B12: was a direct
    #      final_gate pass-through until now - see readiness_generation_
    #      node's own docstring for the seam this fills).
    #   2. Budget exhausted (B2.4's own stop condition) -> force to a human.
    #   3. A revision was just attempted and produced the exact same open
    #      critical-finding set as before it ran (B2.4's "no measurable
    #      progress" stop condition, distinct from the budget check) ->
    #      also force to a human, regardless of remaining budget. Findings
    #      are upserted by content_fingerprint with a stable id per
    #      fingerprint, so comparing open_critical_finding_ids sets IS
    #      comparing fingerprint sets - no second field needed.
    # Auto-correctability (whether anything open can even be automatically
    # fixed) is NOT checked here - that's targeted_replan_node's own job,
    # since it already needs map_finding_to_corrective_task to act.
    #
    # PR 59: on a Final check send-back's pass, critical findings left
    # reopen the Final check with no automatic revision (D13): a send-back
    # is a person's redo, bounded by the send-back limit, not by
    # max_revisions, and decision 7 keeps it off revision_count. No
    # run-ended check here: neither project_graph nor red_team returns
    # run_ended, and every step that does is followed by a router that ends
    # the graph at once (decision 16), so the flag never reaches this one.
    #
    # PR 60 (D9): the same rule in a sign-off redo. Critical findings left
    # reopen the Final check; no automatic revision.
    open_critical = state.get("open_critical_finding_ids") or []
    if not open_critical:
        return "readiness_generation"
    if _sent_back_from(state, "finding_resolution") or state.get("sign_off_redo") is not None:
        return "finding_gate"
    if state["revision_count"] >= state["max_revisions"]:
        return "finding_gate"
    if state["revision_count"] > 0 and set(open_critical) == set(
        state.get("pre_revision_finding_ids") or []
    ):
        return "finding_gate"
    return "targeted_replan"


def route_after_targeted_replan(state: TenderState) -> str:
    # targeted_replan_node sets revision_dispatch_target explicitly rather
    # than this function inferring it from dispatch_task_ids' emptiness,
    # which is ambiguous between "nothing was auto-correctable" and "only a
    # proposal redraft is needed" (a state that legitimately has an empty
    # dispatch_task_ids too, since proposal_drafting isn't Send()-dispatched).
    #
    # BOTH real targets route through cost_budget_gate now, not just the
    # specialist-bound one - I5's own gate sits in front of the next spend
    # regardless of which shape it takes, and B2.4's "cost budget exceeded"
    # stop condition (:731) names the whole revision loop, not only its
    # specialist-heavy half. cost_budget_gate_node itself reads
    # revision_dispatch_target back out of state to decide where approval
    # actually proceeds to (see its own docstring) - this function no
    # longer needs to distinguish the two on the way IN.
    target = state.get("revision_dispatch_target", "none")
    if target in ("specialist_dispatch", "proposal_drafting"):
        return "cost_budget_gate"
    return "finding_gate"


def route_after_cost_budget_gate(state: TenderState) -> str:
    # Mirrors route_after_requirement_gate's own halt check, then picks
    # between cost_budget_gate_node's two live downstream targets the same
    # way the node's own approve-path status write does: absent or
    # "specialist_dispatch" both mean specialist_dispatch (first pass has
    # no revision_dispatch_target at all yet); "proposal_drafting" means
    # exactly that.
    #
    # PR 59: inside a send-back loop the cost check is followed by the
    # sent-back review's step. Checked before revision_dispatch_target,
    # which a red-team revision pass leaves set in the state for the rest
    # of the run.
    #
    # PR 60 (D4): a sign-off redo, after any send-back. Not yet entered: the
    # picked step's node. Entered: only the check after the reopened
    # Requirements review, named in full (from requirements, entered), goes
    # on to the specialists. Both come before revision_dispatch_target for
    # the same reason as the send-back.
    if state["status"] in _GATE_HALT_STATUSES:
        return END
    send_back = state.get("send_back")
    if send_back is not None:
        return _SEND_BACK_STEP[send_back["gate_type"]]
    redo = state.get("sign_off_redo")
    if redo is not None and not redo["entered"]:
        return REDO_ENTRY_NODE[redo["from_step"]]
    if redo is not None and redo["from_step"] == "requirements" and redo["entered"]:
        return "specialist_dispatch"
    if state.get("revision_dispatch_target") == "proposal_drafting":
        return "proposal_drafting"
    return "specialist_dispatch"


def route_after_finding_gate(state: TenderState) -> str:
    # Zero edges back into the loop under any decision value (Q5) - reject
    # or request_changes both end the run, same as every other gate;
    # approve proceeds to readiness_generation (B12: was a direct final_
    # gate pass-through until now, same retargeting as route_after_red_
    # team's own "nothing open" branch above). This one-branch-forward
    # shape is what makes the revision loop provably bounded independent
    # of route_after_red_team's own checks.
    #
    # PR 59 (decision 7): a Final check send-back is the one edge back,
    # through the cost check to a redraft. It replaces "never loops back";
    # the per-run send-back limit (max_send_backs) bounds it instead.
    if state["status"] in _GATE_HALT_STATUSES:
        return END
    if _sent_back_from(state, "finding_resolution"):
        return "cost_budget_gate"
    return "readiness_generation"


def route_after_final_gate(state: TenderState) -> str:
    # PR 60 (B10): sign-off's Request changes starts a redo, through the
    # cost check like every loop. Only a redo not yet entered goes there,
    # which is exactly a send-back the final gate has just made: Approve and
    # Reject clear the redo, and even a redo left set by mistake is entered
    # by then and ends here instead of looping. A run from before PR 60 (or
    # until the final gate sets the redo) ends as it always did.
    if state["status"] in _GATE_HALT_STATUSES:
        return END
    redo = state.get("sign_off_redo")
    if redo is not None and not redo["entered"]:
        return "cost_budget_gate"
    return END
