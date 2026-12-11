import uuid

from langgraph.types import interrupt

from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services.proposal_service import kept_sections_in_uow
from tenderos_backend.domain.services.readiness_service import get_report
from tenderos_backend.domain.services.workflow_service import is_cancelled, sync_run_status
from tenderos_backend.orchestration.gates import (
    build_gate_payload,
    derive_gate_key,
    reopened_payload_fields,
    reopened_send_back_number,
    sign_off_send_back_update,
)
from tenderos_backend.orchestration.state import TenderState


async def final_gate_node(state: TenderState) -> dict:
    """R5's final_readiness human gate. B12: now sits immediately after
    readiness_generation (see graph.py's own edge), and its payload's
    summary carries that run's real ready/blockers/counts - the "waived by
    authorized actor" enforcement itself lives in routes/gates.py's
    decide_gate, not here (see that file's own comment for why: gate
    decisions are recorded synchronously at the API layer and only
    resumed into this interrupt() asynchronously later, by which point
    the decision is already permanently committed to approval_gates -
    too late for this node to reject anything). This node's own job is
    narrower: surface the truth, don't decide the policy.

    PR 60: Request changes names a step (send_back_to) and starts a
    sign-off redo (sign_off_send_back_update): the run goes back to that
    step, route_after_final_gate takes it through the cost check, and the
    redo ends here again, at a new row keyed ":sb-n" (the redo's number)
    whose payload names this one and lists the sections the redo's drafting
    kept. Approve and Reject end the run and clear the redo, so nothing
    after them reads one. A Request changes recorded before PR 60 has no
    step and still ends the run, as it did."""

    workflow_run_id = uuid.UUID(state["workflow_run_id"])
    reopened = reopened_send_back_number(state, "final_readiness")
    gate_key = derive_gate_key("final_readiness", state["plan_version"], reopened)

    if await is_cancelled(workflow_run_id):
        # I6: don't open a new gate for a run that's already been cancelled.
        # No sync_run_status call here either - see requirement_gate_node's
        # identical comment.
        return {"status": "rejected"}

    async with UnitOfWork() as uow:
        gate = await uow.gates.get_by_key(workflow_run_id, gate_key)

        if gate is None:
            gate_id = uuid.uuid4()
            # degraded_stages accumulates every essential-stage failure
            # swallowed earlier in this run (proposal_drafting_node,
            # project_graph_node, red_team_node - see TenderState's own
            # comment on the field). Surfaced here, not auto-blocked: a
            # human deciding this gate needs to SEE "proposal drafting
            # failed" rather than approve a silently-thin or stale-graph
            # bid without knowing why - the explicit-degraded-state
            # choice, not a hard block, since this is the one place in the
            # whole run a human is already looking before anything is
            # marked "ready".
            #
            # B12: ready/blockers/counts come from the readiness report
            # readiness_generation_node just persisted immediately before
            # this node ran (state["readiness_report_id"]) - a human
            # deciding this gate sees the SAME transparent blocker list
            # PRD §10.13 requires, not just the coarser degraded_stages
            # signal B3-B11 had alone. A missing report (readiness_
            # report_id somehow None) reads as not-ready, same
            # fail-closed posture the waiver check in routes/gates.py
            # takes on the identical case.
            report = None
            if state.get("readiness_report_id"):
                report = await get_report(uuid.UUID(state["readiness_report_id"]))
            payload = build_gate_payload(
                gate_id,
                "final_readiness",
                workflow_run_id,
                targets=[],
                summary={
                    "ready": report.ready if report else False,
                    "blockers": report.blockers if report else [],
                    # None, not {} - B13: schemas.gates.FinalReadinessSummary
                    # types this as ReadinessCounts | None specifically so
                    # "no report ever ran" (this branch) stays distinguishable
                    # from "a report ran and counted zero of everything." An
                    # empty {} would have made the two indistinguishable to
                    # whoever reads this gate's summary.
                    "counts": report.counts if report else None,
                    "degraded_stages": state.get("degraded_stages", []),
                },
            ) | reopened_payload_fields(state, "final_readiness")
            if reopened is not None:
                # D18: as the reopened Final check's payload does (PR 59).
                payload["kept_sections"] = await kept_sections_in_uow(
                    uow, uuid.UUID(state["tender_id"])
                )
            gate = await uow.gates.create(
                gate_id=gate_id,
                tender_id=uuid.UUID(state["tender_id"]),
                workflow_run_id=workflow_run_id,
                gate_key=gate_key,
                gate_type="final_readiness",
                request_payload=payload,
            )

        payload = gate.request_payload
        await uow.commit()

    await sync_run_status(workflow_run_id, "awaiting_final_approval")

    decision_payload = interrupt(payload)
    if decision_payload["decision"] == "reject":
        await sync_run_status(workflow_run_id, "rejected")
        return {"status": "rejected", "sign_off_redo": None}
    if decision_payload["decision"] == "request_changes":
        if decision_payload.get("send_back_to") is None:
            # Recorded before PR 60, when the sign-off's Request changes
            # named no step: it ends the run, as it did then (the run's
            # status is changes_requested, which route_after_final_gate
            # halts on). record_decision now refuses one without a step.
            await sync_run_status(workflow_run_id, "changes_requested")
            return {"status": "changes_requested", "sign_off_redo": None}
        update = sign_off_send_back_update(gate.id, decision_payload)
        # Written here, as a review's send-back writes its step: the cost
        # check after this writes nothing when the run is under budget.
        await sync_run_status(workflow_run_id, update["status"])
        return update

    await sync_run_status(workflow_run_id, "ready")
    return {"status": "ready", "sign_off_redo": None}
