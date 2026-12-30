from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from tenderos_backend.db.models.compliance import ComplianceEntry
from tenderos_backend.db.models.user import User
from tenderos_backend.domain.services import compliance_service, manual_analysis_service

from tenderos_api.dependencies import (
    AuthorizedActor,
    require_permission,
    require_permission_with_org,
)
from tenderos_api.errors import (
    BidClosedAPIError,
    ComplianceEntryChangedAPIError,
    ComplianceStepRunningAPIError,
    CostCheckPendingAPIError,
    ManualAnalysisLimitReachedAPIError,
    RequirementSetAsideAPIError,
)
from tenderos_api.idempotency import IdempotencyContext, get_idempotency_context
from tenderos_api.redaction import text_access
from tenderos_api.schemas.compliance import (
    ApproveComplianceRequest,
    ComplianceResponse,
    ComplianceTraceResponse,
    PatchComplianceRequest,
)
from tenderos_api.schemas.operations import OperationResponse

router = APIRouter(tags=["compliance"])


@router.get("/tenders/{tender_id}/compliance", response_model=list[ComplianceResponse])
async def list_compliance(
    tender_id: UUID,
    current_user: User = Depends(require_permission("view_bid")),
) -> list[ComplianceResponse]:
    # PR 47: every member reads compliance (talent reviewer, commercial
    # reviewer and proposal writer could not); PATCH and approve stay
    # approve_compliance.
    entries = await compliance_service.list_compliance_entries_for_tender(tender_id)
    # PR 56 (D6): one more statement only when an entry is marked.
    current = await compliance_service.analysis_for_current_wording(entries)
    return [ComplianceResponse.from_entry(e, current[e.id]) for e in entries]


@router.get("/compliance/{compliance_id}", response_model=ComplianceResponse)
async def get_compliance(
    compliance_id: UUID,
    current_user: User = Depends(require_permission("view_bid")),
) -> ComplianceResponse:
    entry = await compliance_service.get_compliance_entry(compliance_id)
    if entry is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Compliance entry not found"
        )
    return await _response(entry)


async def _response(entry: ComplianceEntry) -> ComplianceResponse:
    """One entry as served, with whether its analysis answer is for the
    requirement's current wording (PR 56, D6). An approve or an override
    clears the entry's mark, so after either this reads no wording."""
    current = await compliance_service.analysis_for_current_wording([entry])
    return ComplianceResponse.from_entry(entry, current[entry.id])


@router.post(
    "/requirements/{requirement_id}/compliance-check",
    response_model=OperationResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def check_compliance(
    requirement_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("approve_compliance")),
    idempotency: IdempotencyContext = Depends(
        get_idempotency_context("compliance_check", required=True)
    ),
) -> OperationResponse:
    """PR 56: check compliance again for one requirement (also its first
    check, and "Analyse again" after its wording was edited). No model call
    runs in the request: it records a compliance_check operation for the
    requirement and answers 202 with it; the worker runs the same
    evaluation the run's compliance step runs, and the screen follows
    GET /operations/{operation_id}, then re-reads the compliance entry.

    No body: the worker reads the requirement's wording when it starts. A
    second request while the requirement's check is queued or running gets
    that same operation and writes no second history row.

    Refused, with nothing stored and the key released: 404; 409
    REQUIREMENT_SET_ASIDE; 409 BID_CLOSED; 409 COMPLIANCE_STEP_RUNNING (the
    run is answering every requirement itself); 409 COST_CHECK_PENDING; 429
    MANUAL_ANALYSIS_LIMIT_REACHED. Those who may approve a compliance answer
    may ask for one.

    The key is allowed here (decision 0149's rule: no key on a route that
    serves text by role): an operation's body is ids, a kind, a status and
    fixed sentences, the same for every caller."""
    if idempotency.replay_response is not None:
        _, cached_body = idempotency.replay_response
        return OperationResponse.model_validate(cached_body)

    try:
        requested = await manual_analysis_service.request_compliance_check(
            requirement_id, actor.organization_id, actor.user.id
        )
    except manual_analysis_service.RequirementNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Requirement not found"
        ) from exc
    except manual_analysis_service.RequirementSetAsideError as exc:
        raise RequirementSetAsideAPIError() from exc
    except manual_analysis_service.BidClosedError as exc:
        raise BidClosedAPIError(
            exc.status, "This bid is closed, so its compliance cannot be checked again."
        ) from exc
    except manual_analysis_service.ComplianceStepRunningError as exc:
        raise ComplianceStepRunningAPIError() from exc
    except manual_analysis_service.CostCheckPendingError as exc:
        raise CostCheckPendingAPIError() from exc
    except manual_analysis_service.ManualAnalysisLimitReachedError as exc:
        raise ManualAnalysisLimitReachedAPIError(exc.limit) from exc
    response = OperationResponse.from_operation(requested.operation)
    await idempotency.finalize(202, response.model_dump(mode="json"))
    return response


@router.patch("/compliance/{compliance_id}", response_model=ComplianceResponse)
async def patch_compliance(
    compliance_id: UUID,
    body: PatchComplianceRequest,
    current_user: User = Depends(require_permission("approve_compliance")),
) -> ComplianceResponse:
    """A human directly overriding the proposed status and/or reasoning -
    audited whenever it changes the entry (PR 52: a repeat that changes
    nothing writes no row), always sets human_approved=True
    (compliance_service.override_compliance_entry). Unlike requirements' PATCH (which supports a
    bare confirm with no field edits), this route expects at least one real
    edit; PRD 8.4's evidence-sufficiency invariant is NOT re-checked against
    an override - a human overriding the system's own proposal is exactly
    the "explicit human-approved exception" PRD 8.4 itself carves out.
    """
    try:
        updated = await compliance_service.override_compliance_entry(
            compliance_id,
            current_user.id,
            status=body.status,
            reasoning_summary=body.reasoning_summary,
        )
    except compliance_service.ComplianceEntryNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Compliance entry not found"
        ) from exc
    return await _response(updated)


@router.post("/compliance/{compliance_id}/approve", response_model=ComplianceResponse)
async def approve_compliance(
    compliance_id: UUID,
    body: ApproveComplianceRequest,
    current_user: User = Depends(require_permission("approve_compliance")),
) -> ComplianceResponse:
    try:
        updated = await compliance_service.approve_compliance_entry(
            compliance_id, current_user.id, shown_status=body.status
        )
    except compliance_service.ComplianceEntryNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Compliance entry not found"
        ) from exc
    except compliance_service.ComplianceEntryChangedError as exc:
        raise ComplianceEntryChangedAPIError(exc.current_status) from exc
    return await _response(updated)


@router.get("/compliance/{compliance_id}/trace", response_model=ComplianceTraceResponse)
async def trace_compliance(
    compliance_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("view_compliance_trace")),
) -> ComplianceTraceResponse:
    # PR 53 (decision 0149): each excerpt by the caller's role. A resume's
    # is served with contact details hidden; a pricing note's and a
    # workbook's are withheld from a role without view_pricing.
    try:
        trace = await compliance_service.get_compliance_trace(
            compliance_id, access=text_access(actor.role)
        )
    except compliance_service.ComplianceEntryNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Compliance entry not found"
        ) from exc
    return ComplianceTraceResponse.model_validate(trace, from_attributes=True)
