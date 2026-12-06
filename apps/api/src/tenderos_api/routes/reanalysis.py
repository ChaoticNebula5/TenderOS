"""PR 56: a bid's reanalysis claims, and applying a failed one again.

When a knowledge item is selected for a bid or deselected, TenderOS works
out again what that changes (compliance answers, the proposal's support):
a reanalysis, recorded as a claim. A claim can fail, and readiness then
blocks the bid ("knowledge change not applied"). These two routes are what
that blocker points to:

- GET /tenders/{tender_id}/reanalysis-claims: every attempt, newest first,
  with which rows block readiness and which the caller may apply again.
- POST /reanalysis-claims/{reanalysis_claim_id}/rerun: apply the failed
  change again, as an async operation (202).
"""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from tenderos_backend.domain.history import (
    Cursor,
    InvalidCursorError,
    decode_cursor,
    encode_cursor,
)
from tenderos_backend.domain.policies.rbac import ACTION_ROLES
from tenderos_backend.domain.reanalysis_failures import message_for, served_code
from tenderos_backend.domain.services import manual_analysis_service

from tenderos_api.dependencies import AuthorizedActor, require_permission_with_org
from tenderos_api.errors import (
    ComplianceStepRunningAPIError,
    CostCheckPendingAPIError,
    ManualAnalysisLimitReachedAPIError,
    ReanalysisNotRerunnableAPIError,
)
from tenderos_api.idempotency import IdempotencyContext, get_idempotency_context
from tenderos_api.schemas.operations import OperationResponse
from tenderos_api.schemas.reanalysis import ReanalysisClaimListResponse, ReanalysisClaimResponse

router = APIRouter(tags=["reanalysis"])

# Who may start a re-run: those who may approve a compliance answer. It
# changes no selection; it applies one someone already made, and what it
# rewrites is compliance answers and the proposal's support. The approver
# meets its blocker at sign-off and can clear it without the roles that
# manage the library.
_RERUN = "approve_compliance"
# Reading the claims is every member's: a knowledge item's title is (the
# knowledge reads and readiness's own blocker serve it to all seven roles),
# and nothing else about the item is served here.
_VIEW = "view_bid"

DEFAULT_PAGE_SIZE = 50
MAX_PAGE_SIZE = 200


@router.get("/tenders/{tender_id}/reanalysis-claims", response_model=ReanalysisClaimListResponse)
async def list_reanalysis_claims(
    tender_id: UUID,
    limit: int = Query(default=DEFAULT_PAGE_SIZE, ge=1, le=MAX_PAGE_SIZE),
    cursor: str | None = Query(default=None),
    actor: AuthorizedActor = Depends(require_permission_with_org(_VIEW)),
) -> ReanalysisClaimListResponse:
    """The bid's reanalysis claims, one row per attempt, newest first, a
    page at a time (pass next_cursor back for the older page). The number
    of statements does not grow with the page."""
    try:
        before = decode_cursor(cursor) if cursor is not None else None
    except InvalidCursorError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Invalid claims cursor"
        ) from exc
    page = await manual_analysis_service.list_reanalysis_claims(
        tender_id, limit, (before.created_at, before.id) if before is not None else None
    )
    may_rerun = actor.role in ACTION_ROLES[_RERUN]
    return ReanalysisClaimListResponse(
        claims=[
            ReanalysisClaimResponse(
                id=row.claim.id,
                knowledge_item_id=row.claim.knowledge_item_id,
                item_title=row.item_title,
                state_version=row.claim.state_version,
                attempt=row.claim.attempt,
                status=row.claim.status,
                started_at=row.claim.created_at,
                completed_at=row.claim.completed_at,
                failed_at=row.claim.failed_at,
                # The stored code is one of the four (the table's check);
                # served_code is the guard that nothing else is ever served.
                failure_code=served_code(row.claim.error_code),
                failure_message=message_for(row.claim.error_code),
                blocks_readiness=row.blocks_readiness,
                can_rerun=row.rerunnable and may_rerun,
                rerun_operation_id=row.rerun_operation_id,
            )
            for row in page.rows
        ],
        next_cursor=encode_cursor(Cursor(*page.next_before)) if page.next_before else None,
    )


@router.post(
    "/reanalysis-claims/{reanalysis_claim_id}/rerun",
    response_model=OperationResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def rerun_reanalysis(
    reanalysis_claim_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org(_RERUN)),
    idempotency: IdempotencyContext = Depends(
        get_idempotency_context("reanalysis_rerun", required=True)
    ),
) -> OperationResponse:
    """Apply a failed knowledge change again. Records a reanalysis_rerun
    operation for the claim's knowledge item and answers 202 with it; the
    worker runs what the first attempt ran, under a new attempt's claim, and
    the screen follows GET /operations/{operation_id}, then re-reads the
    claims.

    The path names the claim the screen showed, so a screen that is out of
    date is refused: 409 REANALYSIS_NOT_RERUNNABLE with details.reason one
    of not_failed, already_applied, superseded, item_gone. Also refused,
    with nothing stored and the key released: 404; 409
    COMPLIANCE_STEP_RUNNING; 409 COST_CHECK_PENDING; 429
    MANUAL_ANALYSIS_LIMIT_REACHED. A second request while the item's re-run
    is queued or running gets that same operation.

    The key is allowed here for the reason it is on the compliance check:
    an operation's body is the same for every caller."""
    if idempotency.replay_response is not None:
        _, cached_body = idempotency.replay_response
        return OperationResponse.model_validate(cached_body)

    try:
        requested = await manual_analysis_service.request_reanalysis_rerun(
            reanalysis_claim_id, actor.organization_id, actor.user.id
        )
    except manual_analysis_service.ReanalysisClaimNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Reanalysis claim not found"
        ) from exc
    except manual_analysis_service.ReanalysisNotRerunnableError as exc:
        raise ReanalysisNotRerunnableAPIError(exc.reason) from exc
    except manual_analysis_service.ComplianceStepRunningError as exc:
        raise ComplianceStepRunningAPIError() from exc
    except manual_analysis_service.CostCheckPendingError as exc:
        raise CostCheckPendingAPIError() from exc
    except manual_analysis_service.ManualAnalysisLimitReachedError as exc:
        raise ManualAnalysisLimitReachedAPIError(exc.limit) from exc
    response = OperationResponse.from_operation(requested.operation)
    await idempotency.finalize(202, response.model_dump(mode="json"))
    return response
