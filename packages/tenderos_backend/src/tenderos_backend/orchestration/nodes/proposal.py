import logging
import uuid

from tenderos_backend.agents.llm.client import LLMClient
from tenderos_backend.agents.llm.factory import build_llm_client
from tenderos_backend.core.config import settings
from tenderos_backend.domain.services.proposal_service import draft_proposal_for_tender
from tenderos_backend.domain.services.workflow_service import (
    RunEndedError,
    raise_if_run_ended,
    sync_run_status,
)
from tenderos_backend.orchestration.gates import redo_entered_update
from tenderos_backend.orchestration.send_back import load_redo
from tenderos_backend.orchestration.state import TenderState

logger = logging.getLogger(__name__)


def _build_llm_client(organization_id: uuid.UUID) -> LLMClient:
    # Same "function, not module-level singleton" shape every other
    # analysis node's own helper uses. B17: delegates to agents/llm/
    # factory.py::build_llm_client, the real gemini-vs-fake decision.
    return build_llm_client(organization_id=organization_id)


async def proposal_drafting_node(state: TenderState) -> dict:
    """R2's proposal_subgraph, reduced to one plain sequential node (no
    Send(), no gate/interrupt() - Part C's gate_type CHECK constraint has no
    'proposal_review' value, and R2's own topology places proposal drafting
    before the finding/readiness gates, not gated itself). Sits in the same
    non-Send()'d slot the three post-join gates already occupy, between
    commercial_approval_gate and final_gate - the "pass-through seam"
    flagged in the B8 plan.

    Unlike compliance_analysis/talent_analysis/commercial_analysis, this
    node is not Send()-dispatched per branch: it runs once per tender,
    consuming the combined output of all three specialist branches at once,
    so there is no per-task_id to report against (no workflow_tasks row
    exists for it, the same reason specialist_join_node and final_gate_node
    never call uow.workflow.mark_task_completed either). It's safe for this
    node to write its own status directly (unlike compliance_gate/
    resource_selection_gate's deliberate omission) - there is no adjacent
    node about to make this particular write redundant the way
    resource_selection_gate sits next to compliance_gate.

    No is_cancelled check, matching every other *_analysis_node (not gate
    node) - cancellation is checked at dispatch/gate boundaries, not inside
    already-committed analysis work.

    PR 59 (B10, D13): on a Final check send-back (state["send_back"] names
    the finding_resolution gate), the note is loaded from that gate's
    decision before drafting starts, outside the swallow below: a send-back
    whose note cannot be read is a broken loop, not a degraded draft.
    Drafting then redrafts only sections still in draft, in place, with the
    note. revision_count is not touched (decision 7): the red team after
    this pass does not count it as a revision.

    PR 60 (D8): in a sign-off redo drafting is in place only too, every
    time, with the sign-off's note only when Proposal was picked; a redo
    picked at Proposal is entered here.

    PR 59 (decision 16, D15): the run is read before each section's
    drafting call. Once it has ended, the node returns {"run_ended": True}
    only, caught before the degraded-stage swallow below (an ended run is
    not a degraded draft), and route_after_proposal_drafting ends the graph.
    """
    workflow_run_id = uuid.UUID(state["workflow_run_id"])
    tender_id = uuid.UUID(state["tender_id"])
    send_back = await load_redo(state, "finding_resolution")
    reviewer_note = None if send_back is None else send_back.note
    # PR 60: on the way into the drafting, before the swallow below, so a
    # degraded draft still enters the redo (D4) and the run goes on to the
    # red team and the reopened reviews either way.
    entered = redo_entered_update(state, "proposal_drafting")

    async def run_check() -> None:
        await raise_if_run_ended(workflow_run_id)

    await sync_run_status(workflow_run_id, "drafting")

    try:
        client = _build_llm_client(uuid.UUID(state["organization_id"]))
        await draft_proposal_for_tender(
            client,
            settings.reasoning_model,
            tender_id,
            workflow_run_id=workflow_run_id,
            reviewer_note=reviewer_note,
            before_each_call=run_check,
            # PR 60 (D8): every redo drafts in place only, with or without
            # a note; a Final check send-back's note implies it, as before.
            in_place_only=send_back is not None,
        )
    except RunEndedError:
        return {"run_ended": True}
    except Exception as exc:
        # Logged and swallowed, not re-raised: this node has no workflow_
        # tasks row to mark failed (see docstring - it's not Send()-
        # dispatched), and the workflow should still be able to reach
        # final_gate even if drafting hit a problem for this run. But
        # swallowing silently used to mean a run could reach "ready" with
        # zero proposal sections and nothing in run state said so -
        # degraded_stages carries this forward to final_gate_node's own
        # gate summary instead (see TenderState's own comment on the field).
        logger.exception("proposal drafting failed for tender %s", tender_id)
        return {"degraded_stages": [f"proposal_drafting:{type(exc).__name__}"], **entered}

    return entered
