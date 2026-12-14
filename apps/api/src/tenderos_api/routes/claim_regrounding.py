"""PR 63: Check again, the remedy for the claims_not_regrounded blocker.

- POST /tenders/{tender_id}/claim-regrounding asks for the bid's proposal
  claims to be grounded again against its compliance answers, as an async
  operation (kind claim_regrounding); the web app follows it through the
  operations routes, which need view_bid for this kind.

The same operation is queued on its own by every compliance write grounding
reads (domain/services/claim_regrounding.py); this route is for when that
run failed and readiness shows the blocker. The blocker cannot be waived,
so this is its only remedy, and the bid manager's and the admin's only
(domain/policies/rbac.py, reground_claims).
"""

from uuid import UUID

from fastapi import APIRouter, Depends, status
from tenderos_backend.domain.services import claim_regrounding

from tenderos_api.dependencies import AuthorizedActor, require_permission_with_org
from tenderos_api.schemas.operations import OperationResponse

router = APIRouter(tags=["claim-regrounding"])

_REGROUND = "reground_claims"


@router.post(
    "/tenders/{tender_id}/claim-regrounding",
    response_model=OperationResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def request_claim_regrounding(
    tender_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org(_REGROUND)),
) -> OperationResponse:
    """Records a claim_regrounding operation and answers 202 with it; the
    worker grounds each current factual claim citing a requirement again.
    A second request while one is queued or running answers with that same
    operation and writes nothing, so no Idempotency-Key, as the other
    operation requests.

    While it is queued or running the sign-off is refused, 409
    CLAIMS_REGROUNDING; when it succeeds, the blocker is gone from the next
    readiness report.

    404 when there is no such bid (the permission check's own lookup, before
    any role is read); 403 for a member whose role may not ask."""
    requested = await claim_regrounding.request_claim_regrounding(
        tender_id, actor.organization_id, actor.user.id
    )
    return OperationResponse.from_operation(requested.operation)
