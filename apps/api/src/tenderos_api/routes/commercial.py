from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from tenderos_backend.db.models.user import User
from tenderos_backend.domain.services import (
    commercial_service,
    document_service,
    operation_service,
    tender_service,
)

from tenderos_api.dependencies import (
    AuthorizedActor,
    require_permission,
    require_permission_with_org,
)
from tenderos_api.errors import (
    DocumentSupersededAPIError,
    NotAPricingWorkbookAPIError,
    PricingFindingSupersededAPIError,
)
from tenderos_api.schemas.commercial import (
    AmountUnitRequest,
    AmountUnitResponse,
    PricingDocumentResponse,
    PricingFindingResponse,
    PricingLineItemsResponse,
    line_items_response,
    pricing_document_response,
)
from tenderos_api.schemas.operations import OperationResponse
from tenderos_api.user_names import add_names

router = APIRouter(tags=["commercial"])

# One RBAC action for every G9 route - Part H already locks
# resolve_commercial_finding (BID_MANAGER/COMMERCIAL_REVIEWER/APPROVER/
# ADMIN) for this whole surface, same "one action per G-part" shape G7 uses
# with approve_compliance.
_RESOLVE = "resolve_commercial_finding"
# PR 47: the pricing reads are view_pricing, a read action with the same four
# roles, so nobody gains or loses access. Pricing stays need-to-know.
_VIEW = "view_pricing"


@router.get("/tenders/{tender_id}/pricing-documents", response_model=list[PricingDocumentResponse])
async def list_pricing_documents(
    tender_id: UUID, current_user: User = Depends(require_permission(_VIEW))
) -> list[PricingDocumentResponse]:
    # PR 57: the sheets whose document is a pricing workbook now, each with
    # its workbook's unit and, where it can be said, its total in rupees.
    sheets = await commercial_service.list_priced_sheets_for_tender(tender_id)
    return [pricing_document_response(sheet) for sheet in sheets]


@router.post(
    "/tenders/{tender_id}/pricing/validate",
    response_model=OperationResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def validate_pricing(
    tender_id: UUID, current_user: User = Depends(require_permission(_RESOLVE))
) -> OperationResponse:
    """PR 57: start the bid's pricing check without naming a sheet. The
    per-sheet route below needs a sheet id, and a workbook has none until
    its first check, so a document a person has just called a pricing
    workbook could not be checked from the app at all.

    The same commercial_validation operation as the per-sheet route, one per
    bid: a request while one is queued or running answers that one, so no
    Idempotency-Key is needed. It prices whatever is a pricing workbook when
    the worker runs it; a bid with none completes with no findings.
    """
    tender = await tender_service.get_tender(tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")
    requested = await operation_service.request_operation(
        tender.organization_id, tender.id, "commercial_validation", current_user.id
    )
    return OperationResponse.from_operation(requested.operation)


@router.put("/documents/{document_id}/amount-unit", response_model=AmountUnitResponse)
async def set_amount_unit(
    document_id: UUID,
    body: AmountUnitRequest,
    actor: AuthorizedActor = Depends(require_permission_with_org(_RESOLVE)),
) -> AmountUnitResponse:
    """PR 57: say how a pricing workbook's figures are to be read (rupees,
    lakhs or crores), or clear that with null. The pricing roles' action,
    and on this router and not the documents one, because the unit is
    pricing data: the document's own record, which every member reads,
    does not carry it.

    The same value again writes nothing and answers 200, so no
    Idempotency-Key. 409 NOT_A_PRICING_WORKBOOK for any other document, and
    (PR 57b) DOCUMENT_SUPERSEDED for a replaced one; 404 for a document that
    does not exist or is the library's.
    """
    try:
        document = await document_service.set_amount_unit(
            document_id, actor.organization_id, actor.user.id, body.amount_unit
        )
    except document_service.NotAPricingWorkbookError as exc:
        raise NotAPricingWorkbookAPIError() from exc
    except document_service.DocumentSupersededError as exc:
        raise DocumentSupersededAPIError(str(exc.current_document_id)) from exc
    if document is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    (served,) = await add_names(
        [
            AmountUnitResponse(
                document_id=document.id,
                amount_unit=document.amount_unit,
                amount_unit_set_by=document.amount_unit_set_by,
                amount_unit_set_at=document.amount_unit_set_at,
            )
        ],
        {"amount_unit_set_by": "amount_unit_set_by_name"},
    )
    return served


@router.get(
    "/pricing-documents/{pricing_document_id}/line-items",
    response_model=PricingLineItemsResponse,
)
async def list_pricing_line_items(
    pricing_document_id: UUID,
    # The last row number of the page before (a page's next_cursor); none
    # for the first page.
    cursor: int | None = Query(default=None, ge=0),
    limit: int = Query(default=200, ge=1, le=500),
    current_user: User = Depends(require_permission(_VIEW)),
) -> PricingLineItemsResponse:
    """PR 54 (decision 0150): one sheet's rows, built from its stored cells,
    a page at a time in sheet order. The bid's own prices, so view_pricing
    like every pricing read."""
    page = await commercial_service.list_line_items(
        pricing_document_id, after_row=cursor, limit=limit
    )
    if page is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Pricing document not found"
        )
    return line_items_response(page)


@router.post(
    "/pricing-documents/{pricing_document_id}/validate",
    response_model=OperationResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def validate_pricing_document(
    pricing_document_id: UUID, current_user: User = Depends(require_permission(_RESOLVE))
) -> OperationResponse:
    """G9's manual re-validation trigger - F3's validate_pricing_document
    internal tool, exposed over HTTP. commercial_analysis_node already runs
    the full check+explain+persist pipeline automatically during the
    workflow; this route lets a reviewer re-run it on demand. It re-runs
    the check across the WHOLE tender, not just this one pricing_document,
    since cross_doc_mismatch is inherently a cross-document question.

    Phase 4 Stage 2: no longer runs the pipeline (and its explanation LLM
    calls) inside the request. Records a commercial_validation async
    operation for the document's tender and returns 202 with it, the same
    pattern as POST .../redteam/run; the worker runs
    evaluate_commercial_for_tender (jobs/operations.py), which looks each
    finding up by fingerprint and explains only the ones not stored yet.
    One operation per tender: a request from any document of the tender
    while one is queued or running returns that same operation. The web
    app follows it, then re-reads GET .../pricing-findings.
    """
    pricing_document = await commercial_service.get_pricing_document(pricing_document_id)
    if pricing_document is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Pricing document not found"
        )
    tender = await tender_service.get_tender(pricing_document.tender_id)
    if tender is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tender not found")
    requested = await operation_service.request_operation(
        tender.organization_id, tender.id, "commercial_validation", current_user.id
    )
    return OperationResponse.from_operation(requested.operation)


@router.get("/tenders/{tender_id}/pricing-findings", response_model=list[PricingFindingResponse])
async def list_pricing_findings(
    tender_id: UUID, current_user: User = Depends(require_permission(_VIEW))
) -> list[PricingFindingResponse]:
    findings = await commercial_service.list_pricing_findings_for_tender(tender_id)
    return [PricingFindingResponse.model_validate(f, from_attributes=True) for f in findings]


@router.post(
    "/pricing-findings/{pricing_finding_id}/resolve", response_model=PricingFindingResponse
)
async def resolve_pricing_finding(
    pricing_finding_id: UUID, current_user: User = Depends(require_permission(_RESOLVE))
) -> PricingFindingResponse:
    try:
        updated = await commercial_service.resolve_pricing_finding(
            pricing_finding_id, current_user.id
        )
    except commercial_service.PricingFindingNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Pricing finding not found"
        ) from exc
    except commercial_service.PricingFindingSupersededError as exc:
        raise PricingFindingSupersededAPIError() from exc
    return PricingFindingResponse.model_validate(updated, from_attributes=True)
