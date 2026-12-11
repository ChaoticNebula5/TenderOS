from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.graph.state import CompiledStateGraph

from tenderos_backend.orchestration.nodes.commercial import (
    commercial_analysis_node,
    commercial_approval_gate_node,
)
from tenderos_backend.orchestration.nodes.compliance import (
    compliance_analysis_node,
    compliance_gate_node,
)
from tenderos_backend.orchestration.nodes.cost_budget import cost_budget_gate_node
from tenderos_backend.orchestration.nodes.final_gate import final_gate_node
from tenderos_backend.orchestration.nodes.graph_projection import project_graph_node
from tenderos_backend.orchestration.nodes.load_context import load_context_node
from tenderos_backend.orchestration.nodes.proposal import proposal_drafting_node
from tenderos_backend.orchestration.nodes.readiness import readiness_generation_node
from tenderos_backend.orchestration.nodes.redteam import (
    finding_gate_node,
    red_team_node,
    targeted_replan_node,
)
from tenderos_backend.orchestration.nodes.requirement import requirement_gate_node
from tenderos_backend.orchestration.nodes.requirement_extraction import (
    requirement_extraction_node,
)
from tenderos_backend.orchestration.nodes.specialist_dispatch import (
    dispatch_specialists,
    specialist_dispatch_node,
)
from tenderos_backend.orchestration.nodes.specialist_join import specialist_join_node
from tenderos_backend.orchestration.nodes.supervisor_node import supervisor_node
from tenderos_backend.orchestration.nodes.talent import (
    resource_selection_gate_node,
    talent_analysis_node,
)
from tenderos_backend.orchestration.routing import (
    route_after_commercial_approval_gate,
    route_after_compliance_gate,
    route_after_cost_budget_gate,
    route_after_final_gate,
    route_after_finding_gate,
    route_after_proposal_drafting,
    route_after_red_team,
    route_after_requirement_extraction,
    route_after_requirement_gate,
    route_after_resource_selection_gate,
    route_after_specialist_join,
    route_after_targeted_replan,
)
from tenderos_backend.orchestration.state import TenderState


def build_graph(checkpointer: BaseCheckpointSaver) -> CompiledStateGraph:
    builder = StateGraph(TenderState)

    builder.add_node("specialist_dispatch", specialist_dispatch_node)
    builder.add_node("load_context", load_context_node)
    builder.add_node("supervisor", supervisor_node)
    builder.add_node("requirement_extraction", requirement_extraction_node)
    builder.add_node("requirement_gate", requirement_gate_node)
    builder.add_node("cost_budget_gate", cost_budget_gate_node)
    builder.add_node("compliance_analysis", compliance_analysis_node)
    builder.add_node("compliance_gate", compliance_gate_node)
    builder.add_node("talent_analysis", talent_analysis_node)
    builder.add_node("resource_selection_gate", resource_selection_gate_node)
    builder.add_node("commercial_analysis", commercial_analysis_node)
    builder.add_node("commercial_approval_gate", commercial_approval_gate_node)
    builder.add_node("specialist_join", specialist_join_node)
    builder.add_node("proposal_drafting", proposal_drafting_node)
    builder.add_node("project_graph", project_graph_node)
    builder.add_node("red_team", red_team_node)
    builder.add_node("targeted_replan", targeted_replan_node)
    builder.add_node("finding_gate", finding_gate_node)
    builder.add_node("readiness_generation", readiness_generation_node)
    builder.add_node("final_gate", final_gate_node)

    builder.add_edge(START, "load_context")
    builder.add_edge("load_context", "supervisor")
    builder.add_edge("supervisor", "requirement_extraction")
    # PR 59 (decision 16): requirement_extraction -> requirement_gate and
    # proposal_drafting -> project_graph are conditional now (below), as is
    # specialist_join's, so a step that found its run ended stops the graph
    # there instead of handing its partial result to the next node.
    # project_graph -> red_team stays a plain edge: neither node returns
    # run_ended, and the flag never reaches them.
    # compliance_analysis/talent_analysis/commercial_analysis (all Send()-
    # dispatched) flow straight to specialist_join, same shape for all
    # three branches - the three post-join gates (compliance_gate,
    # resource_selection_gate, commercial_approval_gate) are NOT nested
    # inside this Send()'d branch (see compliance_gate_node's own docstring
    # for why: an interrupt()-bearing node upstream of a Send() fan-in join
    # replays on every later, unrelated resume in the same continuation,
    # which broke the graph live in B7). All three sit after the join
    # instead, chained sequentially in the same safe slot final_gate
    # already occupies.
    builder.add_edge("compliance_analysis", "specialist_join")
    builder.add_edge("talent_analysis", "specialist_join")
    builder.add_edge("commercial_analysis", "specialist_join")
    # specialist_join's downstream edge became conditional in B11
    # (route_after_specialist_join) - see that function's own comment. On
    # the first pass it still goes to compliance_gate, unchanged; on a
    # revision pass it skips straight to proposal_drafting.
    # proposal_drafting (B9) sits in the same non-Send()'d sequential slot
    # the three post-join gates already occupy, between commercial_approval_
    # gate and final_gate - the "pass-through seam" the B8 plan flagged in
    # advance. Unlike those three, it's not a gate (Part C's gate_type CHECK
    # constraint has no 'proposal_review' value, and R2's own topology
    # places proposal_subgraph before the finding/readiness gates, not
    # gated itself) - a plain node, same shape as specialist_join/final_gate.
    # proposal_drafting -> project_graph: conditional since PR 59, below.
    # project_graph (B10) is the next fixed step in R2's own topology
    # diagram (proposal_subgraph -> project_graph -> red_team), confirmed
    # independently by R4's task_type enum (graph_projection is a real task
    # type) and by WorkflowStatus already carrying "projecting_graph"
    # between "drafting" and "red_teaming" since B3.
    builder.add_edge("project_graph", "red_team")
    # B12: readiness_generation is the "readiness" branch R2's own topology
    # diagram names, filled in now - a plain unconditional edge into
    # final_gate, same "seam" pattern project_graph occupied before B10 and
    # proposal_drafting occupied before B9. Both routes that used to go
    # straight to final_gate (route_after_red_team's "nothing open" branch,
    # route_after_finding_gate's "approved" branch) now land here first -
    # see routing.py's own B12-era comments on both.
    builder.add_edge("readiness_generation", "final_gate")
    # PR 60 (B10): final_gate -> END is conditional now. Sign-off's Request
    # changes starts a redo through the cost check (route_after_final_gate);
    # every other decision ends the run, as the plain edge did.
    builder.add_conditional_edges(
        "final_gate",
        route_after_final_gate,
        {"cost_budget_gate": "cost_budget_gate", END: END},
    )

    builder.add_conditional_edges(
        "requirement_extraction",
        route_after_requirement_extraction,
        {"requirement_gate": "requirement_gate", END: END},
    )
    builder.add_conditional_edges(
        "proposal_drafting",
        route_after_proposal_drafting,
        {"project_graph": "project_graph", END: END},
    )
    builder.add_conditional_edges(
        "requirement_gate",
        route_after_requirement_gate,
        {
            "cost_budget_gate": "cost_budget_gate",
            END: END,
        },
    )
    # I5's gate (Build Guide :2755-2763), immediately before specialist_
    # dispatch - the same slot requirement_gate_node already safely
    # occupies (strictly before any Send() fires, not upstream of a fan-in
    # join - see compliance_gate_node's own docstring for the B7 topology
    # bug this class of placement avoids). Two live outgoing targets, not
    # one: route_after_cost_budget_gate picks specialist_dispatch (first
    # pass, or a specialist-bound revision) or proposal_drafting (a
    # proposal-only revision) - see cost_budget.py's own docstring for why
    # both matter to B2.4's stop condition, not just the dominant-cost one.
    # PR 59 (B10): a send-back's loop is gate -> cost_budget_gate -> the
    # review's step -> the same gate, reopened. requirement_extraction is
    # the third target here: a requirements send-back's step.
    builder.add_conditional_edges(
        "cost_budget_gate",
        route_after_cost_budget_gate,
        {
            "requirement_extraction": "requirement_extraction",
            "specialist_dispatch": "specialist_dispatch",
            "proposal_drafting": "proposal_drafting",
            END: END,
        },
    )
    # PR 60 (D6): in a sign-off redo, a review the redo does not reopen is
    # passed by, so compliance_gate can go on to commercial_approval_gate or
    # straight to proposal_drafting, and resource_selection_gate to
    # proposal_drafting (routing._next_redo_gate).
    builder.add_conditional_edges(
        "compliance_gate",
        route_after_compliance_gate,
        {
            "resource_selection_gate": "resource_selection_gate",
            "commercial_approval_gate": "commercial_approval_gate",
            "proposal_drafting": "proposal_drafting",
            "cost_budget_gate": "cost_budget_gate",
            END: END,
        },
    )
    builder.add_conditional_edges(
        "resource_selection_gate",
        route_after_resource_selection_gate,
        {
            "commercial_approval_gate": "commercial_approval_gate",
            "proposal_drafting": "proposal_drafting",
            "cost_budget_gate": "cost_budget_gate",
            END: END,
        },
    )
    builder.add_conditional_edges(
        "commercial_approval_gate",
        route_after_commercial_approval_gate,
        {
            "proposal_drafting": "proposal_drafting",
            "cost_budget_gate": "cost_budget_gate",
            END: END,
        },
    )
    # PR 59: a specialist send-back's join returns to that specialist's own
    # gate (all three gates are targets), and a specialist that found its
    # run ended stops the graph here (END).
    builder.add_conditional_edges(
        "specialist_join",
        route_after_specialist_join,
        {
            "compliance_gate": "compliance_gate",
            "resource_selection_gate": "resource_selection_gate",
            "commercial_approval_gate": "commercial_approval_gate",
            "proposal_drafting": "proposal_drafting",
            END: END,
        },
    )
    # B11's bounded revision loop. review_router (R2's diagram) is
    # route_after_red_team, not a node - see graph.py's own Q1 note and
    # routing.py's docstrings for the full bound argument. "readiness" (B12)
    # now has a real node - both terminal branches below land there instead
    # of final_gate directly, per routing.py's own B12-era retargeting.
    builder.add_conditional_edges(
        "red_team",
        route_after_red_team,
        {
            "targeted_replan": "targeted_replan",
            "finding_gate": "finding_gate",
            "readiness_generation": "readiness_generation",
        },
    )
    builder.add_conditional_edges(
        "targeted_replan",
        route_after_targeted_replan,
        {
            "cost_budget_gate": "cost_budget_gate",
            "finding_gate": "finding_gate",
        },
    )
    builder.add_conditional_edges(
        "finding_gate",
        route_after_finding_gate,
        {
            "readiness_generation": "readiness_generation",
            "cost_budget_gate": "cost_budget_gate",
            END: END,
        },
    )
    builder.add_conditional_edges("specialist_dispatch", dispatch_specialists)
    return builder.compile(checkpointer=checkpointer)
