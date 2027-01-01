from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from tenderos_backend.core.document_kinds import TextAccess
from tenderos_backend.domain.services import (
    compliance_answers,
    compliance_service,
    manual_analysis_service,
)
from tenderos_backend.domain.services.compliance_answers import AnswerNow

from tenderos_api.dependencies import AuthorizedActor, require_permission_with_org
from tenderos_api.errors import (
    BidClosedAPIError,
    ComplianceAnswerNotOfferedAPIError,
    ComplianceAnswerRestrictedAPIError,
    ComplianceEntryChangedAPIError,
    ComplianceNothingToChangeAPIError,
    ComplianceReasonRequiredAPIError,
    ComplianceStepRunningAPIError,
    CostCheckPendingAPIError,
    ManualAnalysisLimitReachedAPIError,
    RequirementSetAsideAPIError,
)
from tenderos_api.idempotency import IdempotencyContext, get_idempotency_context
from tenderos_api.redaction import reader_for
from tenderos_api.schemas.compliance import (
    ApproveComplianceRequest,
    ComplianceResponse,
    ComplianceTraceResponse,
    ConfirmComplianceRequest,
    ConfirmComplianceResponse,
    LeftOutAnswer,
    PatchComplianceRequest,
    TakeTenderosAnswerRequest,
)
from tenderos_api.schemas.operations import OperationResponse
from tenderos_api.user_names import display_names

router = APIRouter(tags=["compliance"])


async def _text(actor: AuthorizedActor) -> TextAccess:
    """What this member may read: asked for every response and every act on
    an answer here, so what is served and what may be decided on agree."""
    return (await reader_for(actor.organization_id, actor.role)).text


async def _responses(answers: Sequence[AnswerNow], access: TextAccess) -> list[ComplianceResponse]:
    """These answers of one bid as every compliance route serves them: the
    facts beside each row (compliance_answers.py), its texts as this member
    may read them, and the names of those who decided, in a fixed number of
    statements however many answers."""
    names = await display_names(
        answer.facts.last_decision.user_id
        for answer in answers
        if answer.facts.last_decision is not None
    )
    return [ComplianceResponse.from_answer(answer, names, access=access) for answer in answers]


async def _response(compliance_id: UUID, access: TextAccess) -> ComplianceResponse:
    """The answer as it is now, read afresh after an act on it: the row and
    the papers that decide who reads it come from one snapshot. 404 when it
    has gone, also between the act and this read."""
    responses = await _responses(await compliance_answers.answers_now([compliance_id]), access)
    if not responses:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Compliance entry not found"
        )
    return responses[0]


@contextmanager
def _refusals() -> Iterator[None]:
    """What each act on an answer is refused with, for the three acts that
    name one answer. A refused act wrote nothing."""
    try:
        yield
    except compliance_service.ComplianceEntryNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Compliance entry not found"
        ) from exc
    except compliance_service.ComplianceEntryChangedError as exc:
        raise ComplianceEntryChangedAPIError(exc.current_status) from exc
    except compliance_service.ComplianceAnswerClosedError as exc:
        raise ComplianceAnswerRestrictedAPIError([paper.name for paper in exc.papers]) from exc
    except compliance_service.ComplianceReasonRequiredError as exc:
        raise ComplianceReasonRequiredAPIError() from exc
    except compliance_service.ComplianceNothingToChangeError as exc:
        raise ComplianceNothingToChangeAPIError() from exc
    except compliance_service.ComplianceAnswerNotOfferedError as exc:
        raise ComplianceAnswerNotOfferedAPIError(exc.reason) from exc


@router.get("/tenders/{tender_id}/compliance", response_model=list[ComplianceResponse])
async def list_compliance(
    tender_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("view_bid")),
) -> list[ComplianceResponse]:
    # PR 47: every member reads compliance (talent reviewer, commercial
    # reviewer and proposal writer could not); PATCH and approve stay
    # approve_compliance. Every answer is in the list for every member. One
    # written after reading a paper they may not open comes without its text.
    return await _responses(await compliance_answers.answers_of_bid(tender_id), await _text(actor))


@router.get("/compliance/{compliance_id}", response_model=ComplianceResponse)
async def get_compliance(
    compliance_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("view_bid")),
) -> ComplianceResponse:
    return await _response(compliance_id, await _text(actor))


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
    actor: AuthorizedActor = Depends(require_permission_with_org("approve_compliance")),
) -> ComplianceResponse:
    """A human directly overriding the proposed status and/or reasoning -
    audited whenever it changes the entry (PR 52: a repeat that changes
    nothing writes no row), always sets human_approved=True
    (compliance_service.override_compliance_entry). Unlike requirements' PATCH (which supports a
    bare confirm with no field edits), this route expects at least one real
    edit; PRD 8.4's evidence-sufficiency invariant is NOT re-checked against
    an override - a human overriding the system's own proposal is exactly
    the "explicit human-approved exception" PRD 8.4 itself carves out.

    Refused with nothing written: 404; 409 COMPLIANCE_ENTRY_CHANGED; 403
    ANSWER_RESTRICTED when either of its two answers is closed to this
    person; 422 COMPLIANCE_REASON_REQUIRED; 422 COMPLIANCE_NOTHING_TO_CHANGE.
    """
    access = await _text(actor)
    with _refusals():
        await compliance_service.override_compliance_entry(
            compliance_id,
            actor.user.id,
            shown_updated_at=body.updated_at,
            access=access,
            status=body.status,
            reasoning_summary=body.reasoning_summary,
        )
    return await _response(compliance_id, access)


@router.post("/compliance/{compliance_id}/approve", response_model=ComplianceResponse)
async def approve_compliance(
    compliance_id: UUID,
    body: ApproveComplianceRequest,
    actor: AuthorizedActor = Depends(require_permission_with_org("approve_compliance")),
) -> ComplianceResponse:
    """Refused with nothing written: 404; 409 COMPLIANCE_ENTRY_CHANGED; 403
    ANSWER_RESTRICTED when the answer in effect is closed to this person."""
    access = await _text(actor)
    with _refusals():
        await compliance_service.approve_compliance_entry(
            compliance_id, actor.user.id, shown_updated_at=body.updated_at, access=access
        )
    return await _response(compliance_id, access)


@router.post("/compliance/{compliance_id}/take-tenderos-answer", response_model=ComplianceResponse)
async def take_tenderos_answer(
    compliance_id: UUID,
    body: TakeTenderosAnswerRequest,
    actor: AuthorizedActor = Depends(require_permission_with_org("approve_compliance")),
) -> ComplianceResponse:
    """Put TenderOS's latest answer in effect in place of the one a person
    gave, approved by this person (compliance_service.take_tenderos_answer).
    It is TenderOS's answer afterwards, so the next check may write it.

    Refused with nothing written: 404; 409 COMPLIANCE_ENTRY_CHANGED; 403
    ANSWER_RESTRICTED when TenderOS's latest answer is closed to this person;
    409 COMPLIANCE_ANSWER_NOT_OFFERED, details.reason
    "already_tenderos_answer" or "for_older_words"."""
    access = await _text(actor)
    with _refusals():
        await compliance_service.take_tenderos_answer(
            compliance_id, actor.user.id, shown_updated_at=body.updated_at, access=access
        )
    return await _response(compliance_id, access)


@router.post("/tenders/{tender_id}/compliance/confirm", response_model=ConfirmComplianceResponse)
async def confirm_compliance(
    tender_id: UUID,
    body: ConfirmComplianceRequest,
    actor: AuthorizedActor = Depends(require_permission_with_org("approve_compliance")),
) -> ConfirmComplianceResponse:
    """Approve many met answers at once, in one transaction. One that cannot
    be confirmed this way is left out with its reason and stops no other
    (compliance_service.LeftOutBecause), so the answer is 200 also when all
    were left out.

    No Idempotency-Key: the same list again confirms nothing a second time
    and says "already_confirmed" for each."""
    access = await _text(actor)
    done = await compliance_service.confirm_compliance_entries(
        tender_id,
        actor.user.id,
        {entry.id: entry.updated_at for entry in body.entries},
        access=access,
    )
    confirmed = await compliance_answers.answers_now([entry.id for entry in done.confirmed])
    return ConfirmComplianceResponse(
        confirmed=await _responses(confirmed, access),
        left_out=[LeftOutAnswer.model_validate(one) for one in done.left_out],
    )


@router.get("/compliance/{compliance_id}/trace", response_model=ComplianceTraceResponse)
async def trace_compliance(
    compliance_id: UUID,
    actor: AuthorizedActor = Depends(require_permission_with_org("view_compliance_trace")),
) -> ComplianceTraceResponse:
    # PR 53 (decision 0149): each excerpt by the caller's role. A resume's
    # is served with contact details hidden; a pricing note's, a workbook's
    # and a money paper's are withheld from a role that may not open one. The
    # two sentences go by the papers that were read for them.
    try:
        trace = await compliance_service.get_compliance_trace(
            compliance_id, access=await _text(actor)
        )
    except compliance_service.ComplianceEntryNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Compliance entry not found"
        ) from exc
    return ComplianceTraceResponse.model_validate(trace, from_attributes=True)
