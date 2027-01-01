import logging
from collections.abc import Sequence
from typing import Any, cast
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from tenderos_backend.core.enums import Role
from tenderos_backend.core.log_context import bind_log_context
from tenderos_backend.db.models.user import User
from tenderos_backend.db.models.workflow import ApprovalGate
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.readiness_blockers import NOT_WAIVABLE
from tenderos_backend.domain.services import (
    claim_regrounding,
    gate_service,
    gate_summary_service,
    readiness_service,
    submission_pack_service,
    tender_service,
)
from tenderos_backend.orchestration.gates import send_back_steps_offered

from tenderos_api.dependencies import (
    AuthorizedActor,
    require_gate_decision_permission,
    require_permission_with_org,
)
from tenderos_api.errors import (
    ClaimsRegroundingAPIError,
    GateAlreadyDecidedError,
    GateTargetUpdatesError,
    NoteTooLongError,
    OrgAccessDeniedError,
    ReadinessChangedError,
    ReadinessNotWaivableError,
    ReadinessNotWaivedError,
    RoleNotPermittedError,
    SendBackLimitReachedError,
    SendBackNoteRequiredError,
    SendBackNotOfferedError,
    SendBackStepNotOfferedError,
    SendBackStepRequiredError,
    WaiverReasonRequiredError,
)
from tenderos_api.idempotency import IdempotencyContext, get_idempotency_context
from tenderos_api.readiness_view import blocker_view, blocker_views, people_in
from tenderos_api.redaction import Reader, hide_pricing_note, reader_for
from tenderos_api.schemas.gates import (
    CommercialApprovalGateResponse,
    ComplianceReviewGateResponse,
    CostBudgetGateResponse,
    FinalReadinessGateResponse,
    FindingResolutionGateResponse,
    GateDecider,
    GateDecisionRequest,
    GateResponse,
    RequirementReviewGateResponse,
    ResourceSelectionGateResponse,
)
from tenderos_api.schemas.readiness import ReadinessBlocker
from tenderos_api.user_names import display_names, unit_of_work

router = APIRouter(tags=["gates"])
logger = logging.getLogger(__name__)

# Which W2 check refused the final gate's approval (READINESS_CHANGED).
REPORT_CHANGED = "report_changed"
VERSION_MOVED = "version_moved"


async def _refuse_while_regrounding(uow: UnitOfWork, gate: ApprovalGate) -> None:
    """PR 63: the sign-off's second regrounding check, in record_decision's
    transaction, right before its conditional write (refuse_before_write).
    A compliance write that committed before readiness read the bid's
    version left its operation queued, which this sees; one that committed
    after moved the version, which the conditional write refuses."""
    await claim_regrounding.refuse_while_regrounding_in(uow, gate.tender_id)


def _report_facts(result: readiness_service.ReadinessResult | None) -> dict[str, Any] | None:
    """One readiness report as the refusal line gives it: ids, flags,
    numbers, a time and blocker codes. Never a blocker's message, which
    names documents, requirements or claims."""
    if result is None:
        return None
    return {
        "report_id": str(result.report_id),
        "ready": result.ready,
        "version": result.tender_state_version,
        # Plan item 120 (Q4 a): the order that decides which report is the
        # latest, beside the time, which no longer does.
        "generation": result.generation,
        "last_generated_at": (
            result.last_generated_at.isoformat() if result.last_generated_at else None
        ),
        "blocker_codes": sorted(str(b.get("category")) for b in result.blockers),
        "counts": dict(result.counts),
    }


def _report_text(facts: dict[str, Any] | None) -> str:
    """One report as the refusal line's message names it."""
    if facts is None:
        return "none"
    return (
        f"report {facts['report_id']} version {facts['version']}"
        f" generation {facts['generation']} generated {facts['last_generated_at']}"
    )


def _refusal_summary(latest: dict[str, Any] | None, recomputed: dict[str, Any] | None) -> str:
    """Plan item 117: the facts of both reports in the refusal line's
    message itself, not only in its extras, so any capture shows them. A
    text formatter (pytest's own, for one) prints the message and drops the
    extras. Both reports, the blocker codes the recompute added and removed,
    and each count that differs (a count only one report has shows None on
    the other side)."""
    latest_codes = set(latest["blocker_codes"]) if latest else set()
    recomputed_codes = set(recomputed["blocker_codes"]) if recomputed else set()
    latest_counts = latest["counts"] if latest else {}
    recomputed_counts = recomputed["counts"] if recomputed else {}
    changed = [
        f"{name} {latest_counts.get(name)}->{recomputed_counts.get(name)}"
        for name in sorted(set(latest_counts) | set(recomputed_counts))
        if latest_counts.get(name) != recomputed_counts.get(name)
    ]
    return (
        f"latest {_report_text(latest)}; recomputed {_report_text(recomputed)};"
        f" blockers added {sorted(recomputed_codes - latest_codes)}"
        f" removed {sorted(latest_codes - recomputed_codes)};"
        f" counts changed {', '.join(changed) or 'none'}"
    )


def _log_readiness_changed(
    gate: ApprovalGate,
    check: str,
    latest: readiness_service.ReadinessResult | None,
    recomputed: readiness_service.ReadinessResult | None,
) -> None:
    """Observability PR 31 (plan item 117, and for production): one INFO line
    each time W2 refuses with READINESS_CHANGED, naming which check fired
    (REPORT_CHANGED: the recompute's report is not the latest stored one
    read just before it; VERSION_MOVED: the bid's version moved before the
    decision was written) and both reports it compared, so the refusal
    explains itself without a probe. `latest`, not "shown": the server never
    knows which report the page showed, only the latest stored one, and
    whether that is the right one to compare against is one of item 117's
    open questions. The gate's tender is bound into the log context first,
    so this line and the rest of the request's carry it. PR 34: the message
    carries the comparison too (_refusal_summary); the extras stay for the
    JSON log."""
    bind_log_context(tender_id=str(gate.tender_id))
    latest_facts = _report_facts(latest)
    recomputed_facts = _report_facts(recomputed)
    logger.info(
        "final gate %s approval refused with READINESS_CHANGED (%s): %s",
        gate.id,
        check,
        _refusal_summary(latest_facts, recomputed_facts),
        extra={
            "gate_id": str(gate.id),
            "readiness_check": check,
            "latest_report": latest_facts,
            "recomputed_report": recomputed_facts,
        },
    )


# gate_type -> its matching response subclass, same dict-dispatch style
# orchestration/gates.py's own GATE_TYPE_ACTIONS already uses. Every gate
# row's gate_type is one of these six (Part C's CHECK constraint on
# approval_gates.gate_type), so a KeyError here would mean the DB has a
# gate_type this API layer has never heard of - not a case to catch, a
# schema drift to find out about loudly.
_GATE_TYPE_TO_RESPONSE_CLASS: dict[str, type[BaseModel]] = {
    "requirement_review": RequirementReviewGateResponse,
    "compliance_review": ComplianceReviewGateResponse,
    "resource_selection": ResourceSelectionGateResponse,
    "commercial_approval": CommercialApprovalGateResponse,
    "finding_resolution": FindingResolutionGateResponse,
    "final_readiness": FinalReadinessGateResponse,
    "cost_budget": CostBudgetGateResponse,
}


def _gate_to_response(
    gate: ApprovalGate,
    live_summary: dict | None = None,
    *,
    decided_by_name: str | None = None,
    deciders: Sequence[tuple[User, Role]] = (),
    can_decide: bool = False,
    blockers: Sequence[ReadinessBlocker] | None = None,
    allowed_decisions: list[str] | None = None,
) -> GateResponse:
    response_class = _GATE_TYPE_TO_RESPONSE_CLASS[gate.gate_type]
    # PR 59: a reopened review's payload names the gate that was sent back
    # and the send-back number (the gate node writes both, step 5); a first
    # opening has neither.
    reopened_from = gate.request_payload.get("reopened_from")
    extra: dict[str, Any] = {} if live_summary is None else {"live_summary": live_summary}
    offered = (
        allowed_decisions
        if allowed_decisions is not None
        else gate.request_payload.get("allowed_decisions", [])
    )
    if gate.gate_type in ("finding_resolution", "final_readiness"):
        # PR 60 (D18): the sections a reopened gate's redraft kept, written
        # by the gate node (PR 59 for the Final check, PR 60 for the
        # sign-off); absent on a first opening, served as null.
        extra["kept_sections"] = gate.request_payload.get("kept_sections")
    if gate.gate_type == "final_readiness":
        # PR 60 (D11): the steps the picker offers, only while Request
        # changes is (a pending sign-off under the run's limit).
        extra["send_back_steps"] = send_back_steps_offered(gate.gate_type, gate.status, offered)
    summary = gate.request_payload.get("summary", {})
    if blockers is not None:
        # PR 55: a final gate's stored summary holds each blocker's facts
        # (or, written before PR 55, its sentence); the words and names are
        # rendered by the caller (readiness_view), as the readiness report's
        # own are.
        summary = {**summary, "blockers": list(blockers)}
    # cast, not a plain return: the dict lookup above guarantees
    # response_class matches gate.gate_type at runtime (Part C's CHECK
    # constraint backs that), but mypy has no way to narrow a dict's value
    # type down to one specific member of GateResponse's Union from a
    # runtime string key - this tells it what's already true, not what to
    # trust blindly.
    return cast(
        GateResponse,
        response_class(
            gate_id=gate.id,
            gate_type=gate.gate_type,
            workflow_run_id=gate.workflow_run_id,
            status=gate.status,
            targets=gate.request_payload.get("targets", []),
            summary=summary,
            allowed_decisions=offered,
            decision_payload=gate.decision_payload,
            decided_by=gate.decided_by,
            decided_by_name=decided_by_name,
            decided_by_role=gate.decided_by_role,
            deciders=[
                GateDecider(user_id=user.id, display_name=user.display_name, role=role)
                for user, role in deciders
            ],
            can_decide=can_decide,
            requested_at=gate.requested_at,
            decided_at=gate.decided_at,
            reopened_from_gate_id=UUID(reopened_from) if reopened_from else None,
            send_back_number=gate.request_payload.get("send_back_number"),
            **extra,
        ),
    )


async def _gate_responses(
    gates: Sequence[ApprovalGate],
    organization_id: UUID,
    caller_role: Role | None,
    *,
    uow: UnitOfWork | None = None,
    live_for: Reader | None = None,
) -> list[GateResponse]:
    """PR 49 (decision 0145): the gates as responses, each with its
    decider's name, the people who may decide it and whether the caller
    may. One names query and one members query for the whole list, in the
    caller's unit of work when it has one (the decision's stored answer is
    built inside the decision's transaction).

    live_for (plan item 73): a pending gate's response also carries its
    counts as they are now (gate_summary_service.live_summary), so the panel
    can show them above the snapshot taken when the gate opened. One of them
    is this reader's own, so an answer that is stored gives no reader: it can
    be given again to the same person in another role.

    Whole, note included: every route here passes what it serves through
    redaction.hide_pricing_note for the caller."""
    # PR 55: a final gate's summary holds readiness blockers, which name
    # the people behind them; their names join the one names query.
    stored_blockers = {
        gate.id: (gate.request_payload.get("summary") or {}).get("blockers") or []
        for gate in gates
        if gate.gate_type == "final_readiness"
    }
    blocker_people = {person for stored in stored_blockers.values() for person in people_in(stored)}
    async with unit_of_work(uow) as session_uow:
        names = await display_names([*(g.decided_by for g in gates), *blocker_people], session_uow)
        deciders = await gate_service.deciders_by_gate_type(session_uow, organization_id)
        allowed = await gate_service.allowed_decisions_by_gate(session_uow, list(gates))
    responses = []
    for gate in gates:
        live_summary = (
            None
            if live_for is None
            else await gate_summary_service.live_summary(gate, live_for.text)
        )
        responses.append(
            _gate_to_response(
                gate,
                live_summary,
                decided_by_name=names.get(gate.decided_by) if gate.decided_by else None,
                deciders=deciders[gate.gate_type],
                can_decide=gate_service.can_decide(caller_role, gate),
                allowed_decisions=allowed[gate.id],
                blockers=(
                    [blocker_view(stored, names) for stored in stored_blockers[gate.id]]
                    if gate.id in stored_blockers
                    else None
                ),
            )
        )
    return responses


@router.get("/workflow-runs/{run_id}/gates", response_model=list[GateResponse])
async def list_gates(
    run_id: UUID, actor: AuthorizedActor = Depends(require_permission_with_org("view_gates"))
) -> list[GateResponse]:
    gates = await gate_service.list_gates_for_run(run_id)
    reader = await reader_for(actor.organization_id, actor.role)
    responses = await _gate_responses(gates, actor.organization_id, actor.role, live_for=reader)
    return [hide_pricing_note(response, reader) for response in responses]


@router.get("/gates/{gate_id}", response_model=GateResponse)
async def get_gate(
    gate_id: UUID, actor: AuthorizedActor = Depends(require_permission_with_org("view_gates"))
) -> GateResponse:
    gate = await gate_service.get_gate(gate_id)
    if gate is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Gate not found")
    reader = await reader_for(actor.organization_id, actor.role)
    [response] = await _gate_responses([gate], actor.organization_id, actor.role, live_for=reader)
    return hide_pricing_note(response, reader)


@router.post("/gates/{gate_id}/decision", response_model=GateResponse)
async def decide_gate(
    gate_id: UUID,
    body: GateDecisionRequest,
    actor: AuthorizedActor = Depends(require_gate_decision_permission),
    idempotency: IdempotencyContext = Depends(
        get_idempotency_context("gate_decision", required=True)
    ),
) -> GateResponse:
    if idempotency.replay_response is not None:
        # GateResponse is now a discriminated Union alias, not a class - it
        # has no .model_validate of its own. Same dispatch-by-gate_type
        # dict _gate_to_response uses, keyed off the cached body's own
        # gate_type field instead of a live ApprovalGate row. The body is
        # stored whole, so it is cut to the caller's role now, as it is for
        # the first answer: the role may have changed in between.
        _, cached_body = idempotency.replay_response
        response_class = _GATE_TYPE_TO_RESPONSE_CLASS[cached_body["gate_type"]]
        replayed = cast(GateResponse, response_class.model_validate(cached_body))
        return hide_pricing_note(replayed, await reader_for(actor.organization_id, actor.role))

    gate = await gate_service.get_gate(gate_id)
    if gate is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Gate not found")
    # PR 16 (plan item 21's note with item 67's gate-target note, user
    # decision 2026-11-17): a decision decides the gate only, on every gate,
    # decided or not. Each item is approved, selected or resolved on its own
    # route (the specs give each its own, and every screen uses them). Before
    # this, target_updates were applied in their own committed transaction
    # ahead of the decision and checked only against the gate's tender, so a
    # refused decision left them applied and one gate's decision could change
    # another gate's targets (both observed on the fake stack). No screen and
    # not the frozen E2E spec ever sent them. Refused before anything is read
    # or written; an empty list, the spec's example payload, is accepted.
    if body.target_updates:
        raise GateTargetUpdatesError()
    # PR 59 (D6): refused here too, before readiness is read or generated for
    # a final approval, so a refused request stores no report. record_decision
    # checks it again for any other caller.
    if body.notes is not None and len(body.notes) > gate_service.NOTE_MAX_CHARS:
        raise NoteTooLongError(gate_service.NOTE_MAX_CHARS)
    tender = await tender_service.get_tender(gate.tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")
    # PR 60 (D11): the sign-off's Request changes names its step, and no
    # other decision names one. Refused here, before readiness, like the
    # note's length; record_decision checks it again for any other caller.
    try:
        gate_service.check_send_back_to(gate.gate_type, body.decision, body.send_back_to)
    except gate_service.SendBackStepRequiredError as exc:
        raise SendBackStepRequiredError() from exc
    except gate_service.SendBackStepNotOfferedError as exc:
        raise SendBackStepNotOfferedError() from exc

    # B12/Q3: the ONLY enforcement point for the Build Guide's stop-gate rule
    # (paraphrased): approval is refused until every blocker is resolved or an
    # authorized actor explicitly waives it. Must happen here, synchronously, before
    # record_decision - final_gate_node's own interrupt() only receives
    # decision_payload asynchronously, after resume_workflow's RQ job
    # picks up the GateDecisionRecorded event, by which point the decision
    # is already permanently written to approval_gates. A missing report
    # (no readiness_generation run has ever completed for this tender)
    # reads as not-ready - fail closed, never "nothing to waive."
    #
    # CodeRabbit review: this now runs whenever the gate/decision match,
    # not just when body.waive is unset - waived/waived_blockers below
    # need to know whether a bypass was actually NEEDED, which requires
    # checking readiness regardless of what the caller sent. waived is set
    # True only when there really were outstanding blockers this decision
    # bypassed - body.waive=true on an already-ready gate asked for
    # nothing and bypassed nothing, and must not be recorded as a waiver.
    #
    # Plan item 93 (W2, user decision): the approval recomputes readiness
    # instead of trusting the latest stored report, because much of what
    # readiness reads (red-team findings, pricing findings, the graph's
    # projection, Neo4j's reachability) changes without moving the bid's
    # state version. The report current before this request (the one the
    # Readiness page shows) is read first; the generate then stores or
    # reuses one report per content and makes it the newest. A different id
    # means readiness changed since that report, so the approval is refused
    # with READINESS_CHANGED; the recomputed report is now the current one,
    # so a second attempt passes. Plan items 94 and 96: the recompute reads
    # the same facts as the Readiness page's generate (the recorded red-team
    # passes, not the gate payload's frozen degraded stages), so the two
    # agree, and a later successful red-team pass is seen here too. The
    # decision is then recorded only if the bid's version is still the
    # recomputed report's (a conditional write).
    waived = False
    waived_blockers: list[dict] | None = None
    required_version: int | None = None
    readiness_record: dict[str, Any] | None = None
    latest: readiness_service.ReadinessResult | None = None
    fresh: readiness_service.ReadinessResult | None = None
    if gate.gate_type == "final_readiness" and body.decision == "approve":
        # PR 55: a waiver needs a reason. Checked here, before readiness is
        # read or generated, so a refused request stores no report.
        if body.waive and not (body.notes or "").strip():
            raise WaiverReasonRequiredError()
        # PR 63: refused while the bid's claims are being grounded again
        # after a compliance change (their statuses may be about to move).
        # Checked here, before readiness is read or generated, so a refused
        # request stores no report, and again in the decision's own
        # transaction (refuse_before_write, below), for a write landing in
        # between. Not waivable: a wait, not a readiness judgement.
        try:
            await claim_regrounding.refuse_while_regrounding(gate.tender_id)
        except claim_regrounding.ClaimsRegroundingError as exc:
            raise ClaimsRegroundingAPIError() from exc
        latest = await readiness_service.get_latest_readiness(gate.tender_id)
        fresh = await readiness_service.evaluate_readiness(gate.tender_id)
        if latest is None or fresh.report_id != latest.report_id:
            _log_readiness_changed(gate, REPORT_CHANGED, latest, fresh)
            raise ReadinessChangedError()
        required_version = fresh.tender_state_version
        if not fresh.ready and not body.waive:
            raise ReadinessNotWaivedError()
        # PR 63: a waiver cannot pass a blocker in NOT_WAIVABLE. Reached only
        # with a waiver (or a ready report, which has no blockers), so every
        # other category is waived exactly as before.
        not_waivable = sorted({str(b["category"]) for b in fresh.blockers} & NOT_WAIVABLE)
        if not_waivable:
            raise ReadinessNotWaivableError(not_waivable)
        # PR 55: the decision records which report was approved. Before, the
        # record held the waived blockers and nothing that said which report
        # they came from.
        readiness_record = {
            "readiness_report_id": str(fresh.report_id),
            "readiness_generation": fresh.generation,
            # PR 61 (D6): what a submission pack built now would hold, as a
            # hash per file, so every later pack can say whether it still
            # holds what was signed off. Read in its own snapshot after the
            # recompute; a write landing between this read and the
            # decision's commit makes the next pack read "changed", the
            # conservative direction (KNOWN_LIMITATIONS). gate_service puts
            # every key here in the decision payload and the audit row.
            "pack_basis": await submission_pack_service.pack_basis_now(gate.tender_id),
        }
        if not fresh.ready and body.waive:
            waived = True
            # PR 55: each waived blocker as the approver was shown it: its
            # facts with the title, sentence, names and lines rendered now.
            # A report stores no sentence and wording can change later, so
            # this copy is the record of the words that were waived.
            waived_blockers = [
                view.model_dump(mode="json") for view in await blocker_views(fresh.blockers)
            ]

    # Plan item 21, limits 1 and 2, for this route (PR 16): the idempotency
    # record completes in the decision's own transaction, so the decision and
    # its replayable answer commit together. A retry after a crash on either
    # side of that commit replays or decides again, never both; a refused
    # decision stores nothing and the dependency releases the key.
    #
    # PR 49: the stored answer carries the decider's name and the deciders,
    # read in the decision's transaction, and the first answer is that same
    # body, so it and every replay agree. can_decide is false: the gate is
    # decided (gate_service.can_decide), whoever asks.
    answers: list[GateResponse] = []

    async def store_response(uow: UnitOfWork, decided: ApprovalGate) -> None:
        [stored] = await _gate_responses([decided], tender.organization_id, None, uow=uow)
        await idempotency.finalize_in(uow, 200, stored.model_dump(mode="json"))
        answers.append(stored)

    try:
        _decided, _is_new = await gate_service.record_decision(
            gate_id=gate_id,
            organization_id=tender.organization_id,
            decided_by=actor.user.id,
            decision=body.decision,
            notes=body.notes,
            waived=waived,
            waived_blockers=waived_blockers,
            readiness_record=readiness_record,
            require_tender_state_version=required_version,
            before_commit=store_response,
            send_back_to=body.send_back_to,
            refuse_before_write=(
                _refuse_while_regrounding
                if gate.gate_type == "final_readiness" and body.decision == "approve"
                else None
            ),
        )
    except claim_regrounding.ClaimsRegroundingError as exc:
        # PR 63: the in-transaction check. Nothing was written, and the
        # idempotency dependency releases the key.
        raise ClaimsRegroundingAPIError() from exc
    except gate_service.GateAlreadyDecidedError as exc:
        # Q7: who decided and when, for the panel to say so.
        raise GateAlreadyDecidedError(
            decided_by=str(exc.decided_by) if exc.decided_by is not None else None,
            decided_by_name=exc.decided_by_name,
            decided_at=exc.decided_at.isoformat() if exc.decided_at is not None else None,
            decision=exc.decision,
            decided_by_role=exc.decided_by_role,
        ) from exc
    except gate_service.DeciderNotPermittedError as exc:
        # PR 49 (Q1): the role, read again in the decision's transaction, no
        # longer permits it (a demotion or removal since the route's check).
        # Nothing was written, and the idempotency dependency releases this
        # request's key (tenderos_api.idempotency), so a retry with the same
        # key is decided afresh rather than replayed as this refusal. A
        # person demoted is still a member and is told about their role; one
        # removed is told they are not a member, as the route's own check says.
        if exc.is_member:
            raise RoleNotPermittedError() from exc
        raise OrgAccessDeniedError() from exc
    except gate_service.TenderStateMovedError as exc:
        _log_readiness_changed(gate, VERSION_MOVED, latest, fresh)
        raise ReadinessChangedError() from exc
    # PR 59 (B10): the send-back refusals. Nothing was written for any of
    # them, and the idempotency dependency releases the key.
    except gate_service.NoteTooLongError as exc:
        raise NoteTooLongError(gate_service.NOTE_MAX_CHARS) from exc
    except gate_service.SendBackNoteRequiredError as exc:
        raise SendBackNoteRequiredError() from exc
    except gate_service.SendBackNotOfferedError as exc:
        raise SendBackNotOfferedError() from exc
    except gate_service.SendBackLimitReachedError as exc:
        raise SendBackLimitReachedError(exc.limit) from exc
    # PR 60 (D11): already refused above for this route; mapped for the
    # recheck inside record_decision all the same.
    except gate_service.SendBackStepRequiredError as exc:
        raise SendBackStepRequiredError() from exc
    except gate_service.SendBackStepNotOfferedError as exc:
        raise SendBackStepNotOfferedError() from exc

    return hide_pricing_note(answers[-1], await reader_for(actor.organization_id, actor.role))
