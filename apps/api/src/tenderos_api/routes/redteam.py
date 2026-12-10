from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from tenderos_backend.db.models.redteam import RedteamFinding
from tenderos_backend.db.models.user import User
from tenderos_backend.domain.services import operation_service, redteam_service, tender_service
from tenderos_backend.domain.services.proposal_service import ClaimPlace

from tenderos_api.dependencies import require_permission
from tenderos_api.schemas.operations import OperationResponse
from tenderos_api.schemas.redteam import (
    FindingClaimResponse,
    RedteamFindingResponse,
    ResolveFindingRequest,
)

router = APIRouter(tags=["redteam"])

# Part H's matrix already has "Resolve red-team finding" as a row (7 roles,
# scaffolded since B3 - see rbac.py's own comment) - both read/resolve
# routes below use it, matching G12's own "narrower write action, same
# view action" pattern would suggest if this block needed two different
# actions, which it doesn't: reading findings and resolving them are the
# same reviewer activity Part H already named as one action.
_RESOLVE = "resolve_redteam_finding"
# PR 47: reading the findings is view_bid, a read action. Same seven roles as
# _RESOLVE, so nobody gains or loses access; the read just no longer leans on
# an authoring action that happens to hold every role.
_VIEW = "view_bid"

# G11 also lists two `readiness` routes (GET/POST .../readiness) - not
# built here. Build Guide scopes real readiness generation ("readiness
# report...", "final-readiness gate") to B12's own build list; B11's build
# list never mentions readiness at all.

# NOT in G11's locked 3-route list (2 red-team + the readiness pair scoped
# to B12) - an interpretation, flagged the same way B10 flagged its RBAC
# additions. Graph projection (B10) has both an automatic node call AND a
# manual POST /graph/project trigger for the exact same reason this route
# exists: a human may want to re-run red-team review on demand (e.g. after
# resolving findings via the normal G7/G8/G9 actions, before the next
# automatic revision would otherwise fire), and without this route there
# is no way to observe red_team's own detection behavior independent of
# the full graph's automatic timing. trigger_graph_projection is the
# closest existing precedent for both the RBAC choice and the route shape.


def _finding_response(
    finding: RedteamFinding, places: dict[UUID, ClaimPlace]
) -> RedteamFindingResponse:
    """PR 58 (D11): the finding, with its claim's place when it points at a
    proposal claim whose row exists."""
    response = RedteamFindingResponse.model_validate(finding, from_attributes=True)
    if finding.target_type == "proposal_claim" and finding.target_id is not None:
        place = places.get(finding.target_id)
        if place is not None:
            response.claim = FindingClaimResponse.model_validate(place, from_attributes=True)
    return response


@router.post(
    "/tenders/{tender_id}/redteam/run",
    response_model=OperationResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def trigger_red_team(
    tender_id: UUID, current_user: User = Depends(require_permission(_RESOLVE))
) -> OperationResponse:
    """Phase 4: no longer runs the red team (and its LLM critique) inside
    the request. Records a redteam_run async operation and returns 202 with
    its id; the worker runs it (jobs/operations.py) and the web app follows
    GET /operations/{operation_id} (or its SSE stream) until it finishes,
    then re-reads GET .../redteam-findings. A second request while a run is
    queued or running for this tender returns that same operation."""
    tender = await tender_service.get_tender(tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")
    requested = await operation_service.request_operation(
        tender.organization_id, tender_id, "redteam_run", current_user.id
    )
    return OperationResponse.from_operation(requested.operation)


@router.get("/tenders/{tender_id}/redteam-findings", response_model=list[RedteamFindingResponse])
async def list_redteam_findings(
    tender_id: UUID, current_user: User = Depends(require_permission(_VIEW))
) -> list[RedteamFindingResponse]:
    findings, places = await redteam_service.list_findings_with_claim_places(tender_id)
    return [_finding_response(f, places) for f in findings]


@router.post("/redteam-findings/{finding_id}/resolve", response_model=RedteamFindingResponse)
async def resolve_redteam_finding(
    finding_id: UUID,
    body: ResolveFindingRequest,
    current_user: User = Depends(require_permission(_RESOLVE)),
) -> RedteamFindingResponse:
    try:
        finding = await redteam_service.resolve_finding(
            finding_id, current_user.id, body.resolution_note
        )
    except redteam_service.FindingNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Finding not found"
        ) from exc
    places = await redteam_service.claim_places_for_findings([finding])
    return _finding_response(finding, places)
