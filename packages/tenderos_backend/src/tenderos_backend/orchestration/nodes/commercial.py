import logging
import uuid

from langgraph.types import interrupt

from tenderos_backend.agents.llm.client import LLMClient
from tenderos_backend.agents.llm.factory import build_llm_client
from tenderos_backend.core.config import settings
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import gate_summary_service
from tenderos_backend.domain.services.commercial_service import evaluate_commercial_for_tender
from tenderos_backend.domain.services.workflow_service import (
    RunEndedError,
    is_cancelled,
    raise_if_run_ended,
    start_task,
    sync_run_status,
)
from tenderos_backend.orchestration.gates import (
    approved_update,
    build_gate_payload,
    derive_gate_key,
    reopened_payload_fields,
    reopened_send_back_number,
    send_back_update,
)
from tenderos_backend.orchestration.send_back import load_redo
from tenderos_backend.orchestration.state import SpecialistTaskState, TenderState

logger = logging.getLogger(__name__)


def _build_llm_client(organization_id: uuid.UUID) -> LLMClient:
    # Same "function, not module-level singleton" shape compliance_analysis_
    # node's and talent_analysis_node's own helpers document. B17: delegates
    # to agents/llm/factory.py::build_llm_client - still resolves its own
    # key first (B16: commercial_gemini_api_key first, falling back to the
    # shared gemini_api_key when unset - see Settings.commercial_gemini_api_key's
    # own comment for why), used only in real-provider mode.
    return build_llm_client(
        organization_id=organization_id,
        api_key=settings.commercial_gemini_api_key or settings.gemini_api_key,
    )


async def commercial_analysis_node(state: SpecialistTaskState) -> dict:
    """Replaces B3's commercial_stub_node. A single call into
    evaluate_commercial_for_tender covers ingestion, every deterministic
    check across every pricing document in the tender, and LLM explanation
    + persistence - unlike compliance/talent's per-requirement/per-role
    loops, there's no natural per-item unit to retry independently here
    (cross_doc_mismatch inherently needs every sheet's data at once), so
    one failure anywhere in the pipeline fails the whole task rather than
    being logged and skipped.

    PR 59 (B10, D12): on a Pricing send-back (state["send_back"] names the
    commercial_approval gate), the reviewer's note is loaded from that
    gate's decision and passed down. Only new findings' explanations see
    it; stored findings are reused by fingerprint.

    PR 60: a sign-off redo from Pricing runs the same way with the
    sign-off's note. No other redo runs it: it never reads requirements.

    PR 59 (decision 16, D15): the run is read before each new finding's
    explanation. Once it has ended, the node returns {"run_ended": True}
    only (no task write: the run's ending skipped the task), and
    route_after_specialist_join ends the graph.
    """
    workflow_run_id = uuid.UUID(state["workflow_run_id"])
    tender_id = uuid.UUID(state["tender_id"])
    task_id = uuid.UUID(state["task_id"])
    send_back = await load_redo(state, "commercial_approval")
    reviewer_note = None if send_back is None else send_back.note

    async def run_check() -> None:
        await raise_if_run_ended(workflow_run_id)

    await start_task(task_id)
    try:
        client = _build_llm_client(uuid.UUID(state["organization_id"]))
        findings = await evaluate_commercial_for_tender(
            client,
            settings.reasoning_model,
            tender_id,
            workflow_run_id=workflow_run_id,
            task_id=task_id,
            reviewer_note=reviewer_note,
            before_each_call=run_check,
        )

        async with UnitOfWork() as uow:
            await uow.workflow.mark_task_completed(
                task_id, output_refs={"finding_count": len(findings)}
            )
            await uow.commit()

    except RunEndedError:
        return {"run_ended": True}
    except Exception as exc:
        async with UnitOfWork() as uow:
            await uow.workflow.mark_task_failed(task_id, error_code=type(exc).__name__)
            await uow.commit()
        raise

    return {"completed_task_ids": [str(task_id)]}


async def commercial_approval_gate_node(state: TenderState) -> dict:
    """R5's commercial_approval human gate. Sits AFTER resource_selection_
    gate, in the same safe sequential slot every post-join gate uses - never
    nested inside commercial_analysis's own Send()-dispatched branch (B7's
    own topology bug: an interrupt()-bearing node upstream of a Send()
    fan-in replays on every later, unrelated resume). Otherwise identical
    shape to compliance_gate_node/resource_selection_gate_node:
    deterministic gate_key from plan_version, create-once, interrupt(),
    route on decision, no status write on approve (final_gate_node sets its
    own status moments later in the same un-Send()'d continuation).

    PR 59 (B10): Request changes is a send-back (send_back_update: status
    running_specialists); the loop runs the pricing checks again and the
    join returns here. The reopened review is a new row keyed ":sb-n"; its
    approval clears send_back and drafting follows.
    """
    workflow_run_id = uuid.UUID(state["workflow_run_id"])
    gate_key = derive_gate_key(
        "commercial_approval",
        state["plan_version"],
        reopened_send_back_number(state, "commercial_approval"),
    )

    if await is_cancelled(workflow_run_id):
        return {"status": "rejected"}

    tender_id = uuid.UUID(state["tender_id"])

    async with UnitOfWork() as uow:
        gate = await uow.gates.get_by_key(workflow_run_id, gate_key)

        if gate is None:
            findings = await uow.commercial.list_pricing_findings_for_tender(tender_id)

            gate_id = uuid.uuid4()
            payload = build_gate_payload(
                gate_id,
                "commercial_approval",
                workflow_run_id,
                targets=[
                    {"target_type": "pricing_finding", "target_id": str(f.id)} for f in findings
                ],
                # Plan item 73: shared with the gates API's live counts.
                summary=await gate_summary_service.commercial_approval_summary(uow, tender_id),
            ) | reopened_payload_fields(state, "commercial_approval")
            gate = await uow.gates.create(
                gate_id=gate_id,
                tender_id=tender_id,
                workflow_run_id=workflow_run_id,
                gate_key=gate_key,
                gate_type="commercial_approval",
                request_payload=payload,
            )
        payload = gate.request_payload
        await uow.commit()

    await sync_run_status(workflow_run_id, "awaiting_commercial_approval")

    decision_payload = interrupt(payload)
    if decision_payload["decision"] == "reject":
        # KNOWN_LIMITATIONS.md: "[B7/B8] Post-join gate rejection kills the
        # whole run" - same accepted, B11-scoped limitation the other two
        # post-join gates already carry.
        await sync_run_status(workflow_run_id, "rejected")
        return {"status": "rejected"}
    if decision_payload["decision"] == "request_changes":
        update = send_back_update("commercial_approval", gate.id, decision_payload)
        await sync_run_status(workflow_run_id, update["status"])
        return update

    return approved_update(state, "commercial_approval")
