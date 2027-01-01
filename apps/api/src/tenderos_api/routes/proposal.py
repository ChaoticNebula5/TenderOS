from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from tenderos_backend.db.models.user import User
from tenderos_backend.domain.services import operation_service, proposal_service, tender_service

from tenderos_api.dependencies import (
    AuthorizedActor,
    require_permission,
    require_permission_with_org,
)
from tenderos_api.idempotency import IdempotencyContext, get_idempotency_context
from tenderos_api.redaction import reader_for
from tenderos_api.schemas.operations import OperationResponse
from tenderos_api.schemas.proposal import (
    PatchProposalSectionRequest,
    ProposalClaimResponse,
    ProposalClaimTraceResponse,
    ProposalSectionResponse,
)
from tenderos_api.user_names import add_names

router = APIRouter(tags=["proposal"])

# One RBAC action for the whole G10 surface - Part H locks edit_proposal
# (BID_MANAGER/SOLUTION_ARCHITECT/PROPOSAL_WRITER/ADMIN) for exactly this,
# same "one action per G-part" shape G9's _RESOLVE constant uses.
_EDIT = "edit_proposal"
# PR 47: reading the proposal (sections and their claims) is every member's;
# only the writes below stay on _EDIT.
_VIEW = "view_bid"
# PR 52: the section's last editor, named beside the id (PR 49).
_EDITOR_NAME = {"last_edited_by": "last_edited_by_name"}


@router.get("/tenders/{tender_id}/proposal/sections", response_model=list[ProposalSectionResponse])
async def list_proposal_sections(
    tender_id: UUID, current_user: User = Depends(require_permission(_VIEW))
) -> list[ProposalSectionResponse]:
    sections = await proposal_service.list_proposal_sections_for_tender(tender_id)
    return await add_names(
        [ProposalSectionResponse.model_validate(s, from_attributes=True) for s in sections],
        _EDITOR_NAME,
    )


@router.post(
    "/tenders/{tender_id}/proposal/generate",
    response_model=OperationResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def generate_proposal(
    tender_id: UUID,
    current_user: User = Depends(require_permission(_EDIT)),
    idempotency: IdempotencyContext = Depends(
        get_idempotency_context("proposal_generation", required=True)
    ),
) -> OperationResponse:
    """Phase 4 Stage 2: no longer drafts the proposal (up to 12 LLM calls)
    inside the request. Records a proposal_generation async operation and
    returns 202 with it, the same pattern as POST .../redteam/run; the
    worker runs draft_proposal_for_tender (jobs/operations.py), and the web
    app follows GET /operations/{operation_id} until it finishes, then
    re-reads GET .../proposal/sections. A second request while one is
    queued or running returns that same operation.

    Part I1 still requires an Idempotency-Key here. The key now records and
    replays this fast 202, so the request finishes well inside the key's
    60 s lease, which closes blocker 2's limit about generation outlasting
    it (KNOWN_LIMITATIONS.md). A replayed body shows the status at the time
    of the first request; the client follows the operation for the current
    one. proposal_drafting_node runs the same pipeline automatically once
    per workflow run.
    """
    if idempotency.replay_response is not None:
        _, cached_body = idempotency.replay_response
        return OperationResponse.model_validate(cached_body)

    tender = await tender_service.get_tender(tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")
    requested = await operation_service.request_operation(
        tender.organization_id, tender_id, "proposal_generation", current_user.id
    )
    response = OperationResponse.from_operation(requested.operation)
    await idempotency.finalize(202, response.model_dump(mode="json"))
    return response


@router.get("/proposal/sections/{section_id}/claims", response_model=list[ProposalClaimResponse])
async def list_proposal_claims(
    section_id: UUID, current_user: User = Depends(require_permission(_VIEW))
) -> list[ProposalClaimResponse]:
    """B13 addition - see proposal_service.list_claims_for_section's own
    docstring. B13 kept this on _EDIT because the proposal screen, its only
    caller, was itself an editor's screen. PR 47 (item 66, user 2026-12-02)
    reverses that premise: every member reads the proposal, claims
    included, and the redesign shows each claim in place to reviewers and
    the approver. So it is _VIEW, like the sections and the claim trace.
    """
    claims = await proposal_service.list_claims_for_section(section_id)
    return [ProposalClaimResponse.model_validate(c, from_attributes=True) for c in claims]


@router.patch("/proposal/sections/{section_id}", response_model=ProposalSectionResponse)
async def patch_proposal_section(
    section_id: UUID,
    body: PatchProposalSectionRequest,
    current_user: User = Depends(require_permission(_EDIT)),
) -> ProposalSectionResponse:
    try:
        updated = await proposal_service.update_section_content(
            section_id, body.content, current_user.id
        )
    except proposal_service.ProposalSectionNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Proposal section not found"
        ) from exc
    [response] = await add_names(
        [ProposalSectionResponse.model_validate(updated, from_attributes=True)], _EDITOR_NAME
    )
    return response


@router.get("/proposal/claims/{claim_id}/trace", response_model=ProposalClaimTraceResponse)
async def trace_proposal_claim(
    claim_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("view_proposal_trace")),
) -> ProposalClaimTraceResponse:
    # PR 53 (decision 0149): each excerpt in both lists by the caller's
    # role, the same rule and builder as the compliance trace.
    reader = await reader_for(actor.organization_id, actor.role)
    try:
        trace = await proposal_service.get_proposal_trace(claim_id, access=reader.text)
    except proposal_service.ProposalClaimNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Proposal claim not found"
        ) from exc
    return ProposalClaimTraceResponse.model_validate(trace, from_attributes=True)
