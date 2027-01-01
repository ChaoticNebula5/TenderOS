from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from tenderos_backend.db.models.talent import RoleMatch
from tenderos_backend.db.models.user import User
from tenderos_backend.domain.services import talent_service

from tenderos_api.dependencies import (
    AuthorizedActor,
    require_permission,
    require_permission_with_org,
)
from tenderos_api.errors import ArchivedEmployeeSelectionAPIError
from tenderos_api.idempotency import IdempotencyContext, get_idempotency_context
from tenderos_api.redaction import reader_for
from tenderos_api.schemas.sources import SourceCitation
from tenderos_api.schemas.talent import (
    RoleMatchResponse,
    RoleRequirementResponse,
    SelectCandidateRequest,
)

router = APIRouter(tags=["talent"])


@router.get("/tenders/{tender_id}/roles", response_model=list[RoleRequirementResponse])
async def list_roles(
    tender_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("view_bid")),
) -> list[RoleRequirementResponse]:
    # PR 47: every member reads the team (roles, candidates and their fit);
    # selecting a candidate stays select_resource. RoleMatchResponse has no
    # personal-detail field, but its model-written strengths and gaps can
    # mention one (the scorer is given the location): KNOWN_LIMITATIONS.
    roles = await talent_service.list_role_requirements_for_tender(tender_id)
    # PR 53 (decision 0149): the chunk each role was read from, by the
    # caller's role: one statement for the list. A role read from the
    # pricing workbook keeps its place and loses its text for a role without
    # view_pricing.
    reader = await reader_for(actor.organization_id, actor.role)
    sources = await talent_service.sources_for_roles(roles, access=reader.text)
    return [
        RoleRequirementResponse.model_validate(r, from_attributes=True).model_copy(
            update={
                "source": (
                    SourceCitation.model_validate(sources[r.id], from_attributes=True)
                    if r.id in sources
                    else None
                )
            }
        )
        for r in roles
    ]


@router.get("/roles/{role_id}/matches", response_model=list[RoleMatchResponse])
async def list_matches(
    role_id: UUID,
    current_user: User = Depends(require_permission("view_bid")),
) -> list[RoleMatchResponse]:
    matches = await talent_service.list_role_matches_for_role(role_id)
    archived = await talent_service.archived_employee_ids(
        [m.employee_knowledge_item_id for m in matches]
    )
    live_gaps = await talent_service.live_certificate_gaps(matches)
    return [
        _match_response(m, m.employee_knowledge_item_id in archived, live_gaps[m.id])
        for m in matches
    ]


def _match_response(
    match: RoleMatch, employee_archived: bool, live_gaps: list[dict]
) -> RoleMatchResponse:
    """Plan items 89 and 91 (Q5): `gaps` is the scoring's stored gaps
    followed by the certificate gaps found after scoring, read now, each
    marked found_after_scoring."""
    response = RoleMatchResponse.model_validate(match, from_attributes=True)
    response.employee_archived = employee_archived
    response.gaps = [*response.gaps, *live_gaps]
    return response


@router.post("/roles/{role_id}/select-candidate", response_model=RoleMatchResponse)
async def select_candidate(
    role_id: UUID,
    body: SelectCandidateRequest,
    current_user: User = Depends(require_permission("select_resource")),
    idempotency: IdempotencyContext = Depends(
        get_idempotency_context("resource_selection", required=True)
    ),
) -> RoleMatchResponse:
    """I1 explicitly names "resource selection" as one of only six
    operations requiring Idempotency-Key (Part I1) - same required=True
    shape workflow.py's create_workflow_run and gates.py's decide_gate
    already use, so a retried select/deselect click can't double-audit or
    double-bump tenders.state_version.

    Fetches role only for this route's own early 404 - set_candidate_
    selection no longer takes organization_id as a parameter at all (an
    earlier version of both this route and that function did; removed
    because every caller only ever had one way to produce that value -
    re-deriving it from this same role_id - making the comparison it fed
    vacuous, the identical history knowledge_service.set_knowledge_
    selection's own docstring describes). The function verifies
    actor_user_id's own membership internally instead - see its docstring.
    """
    if idempotency.replay_response is not None:
        _, cached_body = idempotency.replay_response
        return RoleMatchResponse.model_validate(cached_body)

    role = await talent_service.get_role_requirement(role_id)
    if role is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Role match not found for this candidate"
        )

    try:
        updated = await talent_service.set_candidate_selection(
            role_id,
            body.employee_knowledge_item_id,
            current_user.id,
            selected=body.selected,
        )
    except (
        talent_service.RoleMatchNotFoundError,
        talent_service.CrossOrganizationRoleError,
    ) as exc:
        # Same generic 404 for both, same reasoning as
        # set_knowledge_selection's cross-org error handling - a caller
        # must not be able to tell "no match row for this candidate"
        # apart from "role_requirement belongs to another organization."
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Role match not found for this candidate"
        ) from exc
    except talent_service.ArchivedEmployeeSelectionError as exc:
        # The idempotency dependency releases the key on this raise, so the
        # same click can succeed once the employee is restored.
        raise ArchivedEmployeeSelectionAPIError() from exc
    # The page replaces its row with this response, so it carries the same
    # archived flag the list does: deselecting an archived employee keeps
    # the badge, and the Select stays off.
    archived = await talent_service.archived_employee_ids([updated.employee_knowledge_item_id])
    live_gaps = await talent_service.live_certificate_gaps([updated])
    response = _match_response(
        updated, updated.employee_knowledge_item_id in archived, live_gaps[updated.id]
    )
    await idempotency.finalize(200, response.model_dump(mode="json"))
    return response
