import logging
import uuid

from langgraph.types import interrupt

from tenderos_backend.agents.llm.client import LLMClient
from tenderos_backend.agents.llm.factory import build_llm_client
from tenderos_backend.core.config import settings
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import gate_summary_service
from tenderos_backend.domain.services.talent_service import (
    evaluate_role_match,
    extract_and_persist_roles,
    find_candidate_pool,
)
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


class AllItemsFailedError(Exception):
    """Raised when every attempted (role, candidate) pair failed - not when
    there was simply nothing to attempt (0 roles or 0 candidates, where
    evaluated=0 is correct). See compliance_analysis_node's identical
    AllItemsFailedError for the same reasoning."""

    pass


def _build_llm_client(organization_id: uuid.UUID) -> LLMClient:
    # Same "function, not module-level singleton" shape compliance_analysis_
    # node's own helper documents. B17: delegates to agents/llm/factory.py::
    # build_llm_client (the real gemini-vs-fake decision) - still resolves
    # its own key first (B16: talent_gemini_api_key first, falling back to
    # the shared gemini_api_key when unset - see Settings.talent_gemini_api_key's
    # own comment for why), used only in real-provider mode.
    return build_llm_client(
        organization_id=organization_id,
        api_key=settings.talent_gemini_api_key or settings.gemini_api_key,
    )


async def talent_analysis_node(state: SpecialistTaskState) -> dict:
    """Replaces B3's talent_stub_node. Two phases, both idempotent on
    retry: (1) extract_and_persist_roles once per tender - a no-op if
    role_requirements already exist for every staffing requirement (their
    own content_fingerprint UNIQUE constraint makes re-extraction a pure
    upsert-or-skip); (2) for every extracted role, score every candidate in
    the organization's talent pool, sequentially, same free-tier
    rate-limit reason requirement_extraction_node's own per-chunk loop and
    compliance_analysis_node's per-requirement loop already are. One
    (role, candidate) pair's failure is logged and skipped, not fatal to
    the rest - the task itself only fails if something before the loop
    breaks entirely (e.g. the tender can't be loaded at all).

    PR 59 (B10, D11): on a Team send-back the task is the send-back's own.
    Roles are extracted again without the note: a note about candidates
    should not rename roles, and the prompt is then the first pass's (a
    cache hit unless the staffing requirements changed). Every candidate is
    scored again with the note; a person's selection is kept.

    PR 60: a sign-off redo from Team runs the same way with the sign-off's
    note; one from Requirements runs it again with no note, so roles follow
    the staffing requirements the redo changed.

    PR 59 (decision 16, D15): the run is read before each (role, candidate)
    pair. Once it has ended, the node returns {"run_ended": True} only (no
    task write: the run's ending skipped the task), and
    route_after_specialist_join ends the graph.
    """
    workflow_run_id = uuid.UUID(state["workflow_run_id"])
    tender_id = uuid.UUID(state["tender_id"])
    organization_id = uuid.UUID(state["organization_id"])
    task_id = uuid.UUID(state["task_id"])
    send_back = await load_redo(state, "resource_selection")
    reviewer_note = None if send_back is None else send_back.note

    await start_task(task_id)
    try:
        client = _build_llm_client(organization_id)
        # No note here, on purpose (D11).
        roles = await extract_and_persist_roles(
            client,
            settings.reasoning_model,
            tender_id,
            workflow_run_id=workflow_run_id,
            task_id=task_id,
        )
        candidates = await find_candidate_pool(organization_id)

        evaluated = 0
        attempted = 0
        for role in roles:
            for employee in candidates:
                attempted += 1
                # D15: outside the per-pair try below, which would swallow it.
                await raise_if_run_ended(workflow_run_id)
                try:
                    await evaluate_role_match(
                        client,
                        settings.reasoning_model,
                        role.id,
                        employee,
                        workflow_run_id=workflow_run_id,
                        task_id=task_id,
                        reviewer_note=reviewer_note,
                    )
                    evaluated += 1
                except Exception:
                    logger.exception(
                        "talent scoring failed for role %s / employee %s",
                        role.id,
                        employee.knowledge_item_id,
                    )

        if attempted and evaluated == 0:
            # Every attempted (role, candidate) pair failed - see
            # AllItemsFailedError's own docstring. attempted, not
            # len(roles)/len(candidates), since 0 roles or 0 candidates is a
            # legitimate empty case, not a failure.
            raise AllItemsFailedError(
                f"all {attempted} (role, candidate) pairs failed talent scoring"
            )

        async with UnitOfWork() as uow:
            await uow.workflow.mark_task_completed(
                task_id,
                output_refs={
                    "role_count": len(roles),
                    "candidate_count": len(candidates),
                    "evaluated_count": evaluated,
                },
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


async def resource_selection_gate_node(state: TenderState) -> dict:
    """R5's resource_selection human gate. Sits AFTER compliance_gate, in
    the same safe sequential slot - never nested inside talent_analysis's
    own Send()-dispatched branch (B7's own topology bug: an
    interrupt()-bearing node upstream of a Send() fan-in replays on every
    later, unrelated resume). Otherwise identical shape to
    compliance_gate_node: deterministic gate_key from plan_version,
    create-once, interrupt(), route on decision, no status write on
    approve (commercial_approval_gate_node, the next node in this same
    un-Send()'d continuation, sets its own status moments later).

    PR 59 (B10): Request changes is a send-back (send_back_update: status
    running_specialists); the loop runs talent again and the join returns
    here. The reopened review is a new row keyed ":sb-n"; its approval
    clears send_back.
    """
    workflow_run_id = uuid.UUID(state["workflow_run_id"])
    gate_key = derive_gate_key(
        "resource_selection",
        state["plan_version"],
        reopened_send_back_number(state, "resource_selection"),
    )

    if await is_cancelled(workflow_run_id):
        return {"status": "rejected"}

    tender_id = uuid.UUID(state["tender_id"])

    async with UnitOfWork() as uow:
        gate = await uow.gates.get_by_key(workflow_run_id, gate_key)

        if gate is None:
            roles = await uow.talent.list_role_requirements_for_tender(tender_id)

            gate_id = uuid.uuid4()
            payload = build_gate_payload(
                gate_id,
                "resource_selection",
                workflow_run_id,
                targets=[
                    {"target_type": "role_requirement", "target_id": str(r.id)} for r in roles
                ],
                # Plan item 73: shared with the gates API's live counts; it
                # adds unselected_role_count, the roles with no pick.
                summary=await gate_summary_service.resource_selection_summary(uow, tender_id),
            ) | reopened_payload_fields(state, "resource_selection")
            gate = await uow.gates.create(
                gate_id=gate_id,
                tender_id=tender_id,
                workflow_run_id=workflow_run_id,
                gate_key=gate_key,
                gate_type="resource_selection",
                request_payload=payload,
            )
        payload = gate.request_payload
        await uow.commit()

    await sync_run_status(workflow_run_id, "awaiting_resource_selection")

    decision_payload = interrupt(payload)
    if decision_payload["decision"] == "reject":
        # KNOWN_LIMITATIONS.md: "[B7/B8] Post-join gate rejection kills the
        # whole run" - same accepted, B11-scoped limitation compliance_gate_
        # node already carries, now shared by all three post-join gates.
        await sync_run_status(workflow_run_id, "rejected")
        return {"status": "rejected"}
    if decision_payload["decision"] == "request_changes":
        update = send_back_update("resource_selection", gate.id, decision_payload)
        await sync_run_status(workflow_run_id, update["status"])
        return update

    return approved_update(state, "resource_selection")
