from collections.abc import Mapping

from fastapi import FastAPI, Request, status
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.requests import ClientDisconnect

from tenderos_api.client_disconnect import client_closed_response


class APIError(Exception):
    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        *,
        headers: dict[str, str] | None = None,
        details: Mapping[str, object] | None = None,
    ) -> None:
        self.status_code = status_code
        self.code = code
        self.message = message
        # Response headers for this error, e.g. Retry-After. Sent by the
        # exception handler below; None for almost every error.
        self.headers = headers
        # Machine-readable facts a client acts on (the active run's id on
        # WORKFLOW_RUN_ACTIVE), sent as error.details only when set, so every
        # other error's body is unchanged. A value may be None where the fact
        # is "nobody" (GATE_ALREADY_DECIDED on a gate a cancel closed). PR
        # 57b: a value may be an object of counts (DOCUMENT_IN_USE's used_by).
        self.details = details


class IdempotencyConflictError(APIError):
    # PR 54: "a different request", not "a different request body". Since
    # PR 53b the stored hash holds the caller as well as the method, path,
    # query and body, so this also answers another member sending the key.
    def __init__(self) -> None:
        super().__init__(
            409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key reused with a different request."
        )


class IdempotencyInProgressError(APIError):
    # Phase 4 blocker 2: same key, same request, and the first attempt still
    # holds a live lease on it. Not a conflict: waiting and retrying with the
    # same key is exactly right, so Retry-After carries the seconds left on
    # that lease (computed in SQL, IdempotencyRepository.
    # lease_seconds_remaining).
    def __init__(self, retry_after_seconds: int) -> None:
        super().__init__(
            409,
            "IDEMPOTENCY_IN_PROGRESS",
            "This request is already being processed. Please wait a moment and try again.",
            headers={"Retry-After": str(retry_after_seconds)},
        )


class OrgAccessDeniedError(APIError):
    def __init__(self) -> None:
        super().__init__(403, "ORG_ACCESS_DENIED", "Not a member of this organization.")


class RoleNotPermittedError(APIError):
    # The caller is a member, and their role may not do or read this. Until
    # this had its own code, both refusals were ORG_ACCESS_DENIED, so a
    # member was told they were not one, and no client could tell a bid that
    # is not theirs from an action that is not their role's.
    def __init__(self) -> None:
        super().__init__(
            403, "ROLE_NOT_PERMITTED", "Your role in this organization does not allow this."
        )


# PR 54 (decision 0150): the sentence for each answer to "who can open this
# file", keyed by core.document_kinds.RestrictedTo.
_DOCUMENT_RESTRICTED_MESSAGES: dict[str, str] = {
    "money_papers": "Only roles that can see money papers can open this file.",
    "nobody": "This file cannot be opened: TenderOS does not know its kind.",
    "personal_details": "Only roles that can see personal details can open this file.",
    "pricing": "Only roles that can see pricing can open this file.",
}


class DocumentRestrictedError(APIError):
    # A member of the organization asked for a file their role may not
    # open (routes/document_files.py). Not ROLE_NOT_PERMITTED: they already
    # read the document's record (its name, type and size are every
    # member's), so saying who can open the file tells them nothing new, and
    # the screen can show it on the lock.
    # details.restricted_to is the same word a withheld citation carries
    # (PR 53): "pricing", "personal_details", "money_papers" or "nobody".
    def __init__(self, restricted_to: str) -> None:
        super().__init__(
            403,
            "DOCUMENT_RESTRICTED",
            _DOCUMENT_RESTRICTED_MESSAGES[restricted_to],
            details={"restricted_to": restricted_to},
        )


class DocumentKindInvalidAPIError(APIError):
    # PR 57: the kind asked for is not one a person may give this file
    # (document_service.DocumentKindInvalidError): not a kind settable on a
    # bid, or the pricing workbook for a file that is not .xlsx.
    def __init__(self) -> None:
        super().__init__(
            422,
            "DOCUMENT_KIND_INVALID",
            "This file cannot be given that kind. A pricing workbook must be an .xlsx file.",
        )


class DocumentBeingReadAPIError(APIError):
    # PR 57: a requirement extraction is reading the document now.
    def __init__(self) -> None:
        super().__init__(
            409,
            "DOCUMENT_BEING_READ",
            "TenderOS is reading this document now. Try again when that has finished.",
        )


class DocumentSupersededAPIError(APIError):
    # PR 57b: the document has been replaced by a newer version, and only
    # the current version can be replaced, removed, processed again or given
    # a kind or a unit. details.current_document_id is the bid's current
    # version of the file, when the route knows it.
    def __init__(self, current_document_id: str | None = None) -> None:
        super().__init__(
            409,
            "DOCUMENT_SUPERSEDED",
            "This document has been replaced by a newer version. Use the current version.",
            details=(
                {"current_document_id": current_document_id}
                if current_document_id is not None
                else None
            ),
        )


class DocumentDuplicateAPIError(APIError):
    # PR 57b: the file is already on the bid as another current document.
    # details.document_id is that document.
    def __init__(self, document_id: str) -> None:
        super().__init__(
            409,
            "DOCUMENT_DUPLICATE",
            "This file is already on the bid as another document.",
            details={"document_id": document_id},
        )


class DocumentInUseAPIError(APIError):
    # PR 57b: something on the bid rests on this document (a requirement
    # read from it, a citation, evidence, a pricing finding...), so it is
    # not removed. details.used_by counts each kind of pointer.
    def __init__(self, used_by: Mapping[str, int]) -> None:
        super().__init__(
            409,
            "DOCUMENT_IN_USE",
            "This document cannot be removed: the bid uses what TenderOS read from it. "
            "Replace it with a newer version instead.",
            details={"used_by": dict(used_by)},
        )


class PricingFindingSupersededAPIError(APIError):
    # PR 57b: the finding is on a pricing workbook that has been replaced.
    def __init__(self) -> None:
        super().__init__(
            409,
            "PRICING_FINDING_SUPERSEDED",
            "This finding is on a pricing workbook that has been replaced. "
            "Check the current workbook instead.",
        )


class PricingCheckRunningAPIError(APIError):
    # PR 57: a pricing check is running and the change is to or from a
    # pricing workbook.
    def __init__(self) -> None:
        super().__init__(
            409,
            "PRICING_CHECK_RUNNING",
            "TenderOS is checking this bid's pricing now. Try again when that has finished.",
        )


class ClaimsRegroundingAPIError(APIError):
    # PR 63: a claim_regrounding operation is queued or running for the bid
    # (a compliance answer changed and its claims are being grounded again),
    # so the sign-off's approval is refused. Not waivable: it is a wait.
    def __init__(self) -> None:
        super().__init__(
            409,
            "CLAIMS_REGROUNDING",
            "Claims are being checked again after a compliance change. Try again in a moment.",
        )


class ReadinessNotWaivableError(APIError):
    # PR 63: the sign-off was asked to waive a blocker that cannot be waived
    # (readiness_blockers.NOT_WAIVABLE: claims_not_regrounded, whose remedy
    # is Check again on the Readiness page).
    def __init__(self, codes: list[str]) -> None:
        super().__init__(
            409,
            "READINESS_NOT_WAIVABLE",
            "Readiness has a blocker that cannot be waived. "
            "Resolve it first; the blocker says how.",
            details={"blockers": codes},
        )


class SubmissionPackBuildingAPIError(APIError):
    # PR 61: a submission pack build is queued or running for the bid, and
    # this would remove, replace or re-kind one of its files.
    def __init__(self) -> None:
        super().__init__(
            409,
            "SUBMISSION_PACK_BUILDING",
            "TenderOS is building this bid's submission pack now. "
            "Try again when that has finished.",
        )


class SubmissionItemDocumentNotOnBidAPIError(APIError):
    # PR 61: a submission item matched to a document that is not a current
    # document of the item's own bid.
    def __init__(self) -> None:
        super().__init__(
            422,
            "SUBMISSION_ITEM_DOCUMENT_NOT_ON_BID",
            "Match this item to one of this bid's current documents.",
        )


class SubmissionPackNotFoundAPIError(APIError):
    # PR 61: the bid has no submission pack yet, or its file is gone.
    def __init__(self) -> None:
        super().__init__(
            404,
            "SUBMISSION_PACK_NOT_FOUND",
            "This bid has no submission pack yet. Build one first.",
        )


class NotAPricingWorkbookAPIError(APIError):
    # PR 57: a unit was set on a document commercial validation does not
    # price.
    def __init__(self) -> None:
        super().__init__(
            409,
            "NOT_A_PRICING_WORKBOOK",
            "Only a pricing workbook has a unit.",
        )


class ReadinessNotWaivedError(APIError):
    # B12: routes/gates.py's own enforcement of the Build Guide's stop-gate
    # rule (paraphrased): approval is refused until every blocker is resolved
    # or an authorized actor explicitly waives it - decide_gate raises this instead of ever
    # calling gate_service.record_decision when a final_readiness gate's
    # "approve" arrives with outstanding blockers and no waive:true.
    # RBAC already restricts who can reach this route at all for this gate
    # type (final_readiness_approval is APPROVER/ADMIN-only) - "authorized
    # actor" is enforced there, not here.
    def __init__(self) -> None:
        super().__init__(
            409,
            "READINESS_NOT_WAIVED",
            "Readiness has unresolved blockers. Resolve them, or resubmit "
            "with waive=true to approve anyway.",
        )


class ReadinessChangedError(APIError):
    # Plan item 93 (W2): the final gate's approval recomputes readiness and
    # refuses when the result is not the report that was current before it
    # (the one the Readiness page shows), or when the bid's state moved
    # before the decision could be recorded. The recomputed report is now
    # the current one, so reviewing it and approving again goes through.
    def __init__(self) -> None:
        super().__init__(
            409,
            "READINESS_CHANGED",
            "Readiness changed since the report you saw. Review the current readiness "
            "report, then decide again.",
        )


class WaiverReasonRequiredError(APIError):
    # PR 55: a waiver is the recorded choice to submit with blockers open,
    # so it has to say why. Approving a final gate with waive=true and notes
    # that are missing, empty or only whitespace is refused before readiness
    # is read or generated, so the refused request stores no report and
    # writes nothing. 422, as GATE_TARGET_UPDATES: the request itself is
    # incomplete; the 409s on this route are for the bid's state. Refused
    # whether or not the bid turns out ready: whether there is anything to
    # waive is only known after the recompute, and a rule that depended on
    # it would refuse some requests after storing a report. Waivers recorded
    # before PR 55 without a reason stay as they are.
    def __init__(self) -> None:
        super().__init__(
            422,
            "WAIVER_REASON_REQUIRED",
            "A waiver needs a reason. Say in the notes why this bid goes ahead with open blockers.",
        )


class NoteTooLongError(APIError):
    # PR 59 (D6): a decision's note is over gate_service.NOTE_MAX_CHARS
    # (2,000 characters), on any gate and any decision: every note is stored
    # and shown the same way, and a send-back's note goes into the model's
    # prompt. 422, the request itself is wrong. Notes before PR 59 had no
    # limit (the longest stored was 69 characters on 10 Dec).
    def __init__(self, limit: int) -> None:
        super().__init__(
            422,
            "NOTE_TOO_LONG",
            f"The note is too long. Keep it to {limit} characters.",
            details={"limit": str(limit)},
        )


class SendBackNoteRequiredError(APIError):
    # PR 59 (decision 7, review change 1): a send-back runs the review's
    # step again with the note, so it needs one, on every review that offers
    # it. Missing, empty or only whitespace is refused before anything is
    # written. 422, as WAIVER_REASON_REQUIRED.
    def __init__(self) -> None:
        super().__init__(
            422,
            "SEND_BACK_NOTE_REQUIRED",
            "Sending a review back needs a note. Say what to look at again.",
        )


class SendBackNotOfferedError(APIError):
    # PR 59 (D5): the cost budget gate offers Approve or Stop only; a
    # Request changes there is refused before anything is written (its
    # allowed_decisions omits it, so no screen offers it).
    def __init__(self) -> None:
        super().__init__(
            422,
            "SEND_BACK_NOT_OFFERED",
            "This review cannot be sent back. Approve or stop.",
        )


class SendBackStepRequiredError(APIError):
    # PR 60 (D11): the sign-off's Request changes sends the bid back to a
    # step the approver picks (send_back_to), so it needs one. Missing is
    # refused before readiness is read or anything is written. 422, as
    # SEND_BACK_NOTE_REQUIRED.
    def __init__(self) -> None:
        super().__init__(
            422,
            "SEND_BACK_STEP_REQUIRED",
            "Sending the sign-off back needs a step. Pick the step to do again.",
        )


class SendBackStepNotOfferedError(APIError):
    # PR 60 (D11): send_back_to means something only on the sign-off's
    # Request changes. On any other gate or decision it is refused rather
    # than ignored, so a caller that sent it learns it did nothing.
    def __init__(self) -> None:
        super().__init__(
            422,
            "SEND_BACK_STEP_NOT_OFFERED",
            "Only the sign-off's Request changes picks a step to send the bid back to.",
        )


class SendBackLimitReachedError(APIError):
    # PR 59 (D6): the run's reviews have been sent back as many times as its
    # max_send_backs allows. 409: the request is well formed, the run's
    # state refuses it. Approve and Stop stay offered. details.limit is the
    # number, as text like every detail. PR 60 (D10): the sign-off's
    # send-backs count too, and the sign-off is refused the same way.
    def __init__(self, limit: int) -> None:
        super().__init__(
            409,
            "SEND_BACK_LIMIT_REACHED",
            f"This run's reviews have been sent back {limit} times, its limit. "
            "Approve or stop this review.",
            details={"limit": str(limit)},
        )


class GateTargetUpdatesError(APIError):
    # Plan item 21's note with item 67's gate-target note (PR 16, user
    # decision 2026-11-17): a gate decision decides the gate only. Each item
    # is approved, selected or resolved on its own route. A decision that
    # still carries target_updates is refused before anything is read or
    # written, on every gate. The field stays on the request so an empty
    # list (the spec's example payload) is still accepted. Until PR 16 these
    # updates were applied in their own committed transaction before the
    # decision, so a refused decision left them applied, and they were
    # checked only against the gate's tender, so one gate's decision could
    # change another gate's targets (both observed). No screen sent them.
    def __init__(self) -> None:
        super().__init__(
            422,
            "GATE_TARGET_UPDATES",
            "Gate decisions take no target_updates; approve, select or resolve each item "
            "on its own screen, then decide the gate.",
        )


class ArchivedEmployeeSelectionAPIError(APIError):
    # Plan item 86, option A: routes/talent.py's
    # translation of talent_service.ArchivedEmployeeSelectionError. 409, as
    # verify answers for the same employee: the request is well formed, the
    # employee's state refuses it, and restoring the employee clears it.
    def __init__(self) -> None:
        super().__init__(
            409,
            "EMPLOYEE_ARCHIVED",
            "Employee is archived (removed from the roster); restore it before selecting.",
        )


class UseCompanyPapersAPIError(APIError):
    # PATCH /knowledge/{id} was sent a company document. Its title, its last
    # day and its archive have acts of their own, so there is one way to take
    # one out of use.
    def __init__(self) -> None:
        super().__init__(
            409,
            "USE_COMPANY_PAPERS",
            "This is one of your company's own papers. It is changed with the company "
            "papers, not here.",
        )


class ComplianceEntryChangedAPIError(APIError):
    # An approve, a change or a take named another updated_at than the entry
    # has, so the page was read before the entry changed. Nothing was
    # written. details.current_status is what its status is now, which can be
    # the one the page shows: the requirement's words, the proof or the
    # reason may be what changed.
    def __init__(self, current_status: str) -> None:
        super().__init__(
            409,
            "COMPLIANCE_ENTRY_CHANGED",
            "This answer changed since the page loaded; look at it again before you decide.",
            details={"current_status": current_status},
        )


class ComplianceAnswerRestrictedAPIError(APIError):
    # An approve, a change or a take of an answer the person may not read: it
    # was written after reading company papers their role may not open.
    # Nothing was written. Not ROLE_NOT_PERMITTED: the role may act on other
    # answers, and every answer that can be refused so names the same papers
    # to every member already (ComplianceResponse.money_papers).
    # details.papers holds their names and none of their words;
    # details.restricted_to is the word a withheld citation carries.
    def __init__(self, papers: list[str]) -> None:
        super().__init__(
            403,
            "ANSWER_RESTRICTED",
            "This answer was written from papers your role cannot open, so your role cannot "
            "decide on it.",
            details={"restricted_to": "money_papers", "papers": papers},
        )


class ComplianceReasonRequiredAPIError(APIError):
    # A changed answer keeps a reason a person wrote. Without one, the entry
    # would keep the reason of the answer it replaces.
    def __init__(self) -> None:
        super().__init__(422, "COMPLIANCE_REASON_REQUIRED", "Give a reason for the changed answer.")


class ComplianceNothingToChangeAPIError(APIError):
    # Neither another status nor a reason. Refused, not taken as an approval:
    # approving has its own route.
    def __init__(self) -> None:
        super().__init__(
            422,
            "COMPLIANCE_NOTHING_TO_CHANGE",
            "Give another status or a reason. To keep the answer as it is, approve it.",
        )


class ComplianceAnswerNotOfferedAPIError(APIError):
    # TenderOS's answer cannot be taken in place of the one in effect.
    # details.reason: "already_tenderos_answer", or "for_older_words" when
    # the requirement's words changed and TenderOS has not answered the new
    # ones yet.
    def __init__(self, reason: str) -> None:
        super().__init__(
            409,
            "COMPLIANCE_ANSWER_NOT_OFFERED",
            "There is no other answer of TenderOS's to take here.",
            details={"reason": reason},
        )


class MergeComplianceConflictAPIError(APIError):
    # Plan item 126 (Q2 a): the originals' compliance decisions differ in
    # status or approval. Nothing was written; details names each
    # original's decision by display code, so the screen can say which to
    # change on the Compliance page.
    def __init__(self, decisions: dict[str, str | None]) -> None:
        super().__init__(
            409,
            "MERGE_COMPLIANCE_CONFLICT",
            "These requirements have different compliance decisions. Make them agree on "
            "the Compliance page, then merge again.",
            details=decisions,
        )


class RequirementRejectedAPIError(APIError):
    # Plan item 126: merge and split refuse a rejected requirement. 409, as
    # the other state refusals here: the request is well formed, and bringing
    # the requirement back clears it.
    def __init__(self, display_codes: list[str]) -> None:
        super().__init__(
            409,
            "REQUIREMENT_REJECTED",
            "A rejected requirement cannot be merged or split; bring it back first.",
            details={"display_codes": ", ".join(display_codes)},
        )


class RequirementTextChangedAPIError(APIError):
    # PR 55: a split names the wording the person saw (expected_text); the
    # requirement's stored wording is no longer that. 409, as the other
    # state refusals here: the request is well formed, and reading the
    # requirement again clears it. Nothing is written. It stops a second
    # click of the same split (the first rewrote the wording) and a split
    # made from a page that an edit, merge or split has since made stale.
    def __init__(self) -> None:
        super().__init__(
            409,
            "REQUIREMENT_TEXT_CHANGED",
            "This requirement's wording changed since you opened it. Read it again, then split it.",
        )


class RequirementSetAsideAPIError(APIError):
    # PR 56: a check was asked for a set-aside requirement, of its
    # compliance or against its page. 409, as the other state refusals here:
    # restoring the requirement clears it. The run's compliance step skips a
    # set-aside requirement too. The sentence is the asker's own.
    def __init__(
        self,
        message: str = "This requirement is set aside. Restore it, then check its compliance.",
    ) -> None:
        super().__init__(409, "REQUIREMENT_SET_ASIDE", message)


_NOT_RERUNNABLE_MESSAGES: dict[str, str] = {
    "not_failed": "This change is still being applied, or was applied.",
    "already_applied": "This change has been applied since.",
    "superseded": "A later attempt at this change failed. Apply that one again.",
    "item_gone": (
        "This knowledge item no longer exists, so its change cannot be applied again. "
        "Sign off with a waiver."
    ),
}


class ReanalysisNotRerunnableAPIError(APIError):
    # PR 56: the claim named is not its knowledge item's blocking claim, or
    # the item is gone (manual_analysis_service.ReanalysisNotRerunnableError).
    # details.reason is one of not_failed, already_applied, superseded,
    # item_gone, so the screen can re-read the claims and say which.
    def __init__(self, reason: str) -> None:
        super().__init__(
            409,
            "REANALYSIS_NOT_RERUNNABLE",
            _NOT_RERUNNABLE_MESSAGES[reason],
            details={"reason": reason},
        )


class ComplianceStepRunningAPIError(APIError):
    # PR 56: the bid's run is in its compliance step, which is answering
    # every requirement itself; a check or a re-run now would pay for the
    # same answers a second time.
    def __init__(self) -> None:
        super().__init__(
            409,
            "COMPLIANCE_STEP_RUNNING",
            "TenderOS is checking compliance for this bid now. Try again when that has finished.",
        )


class CostCheckPendingAPIError(APIError):
    # PR 56: the bid's run is waiting at a cost check, the organization's
    # "stop and ask before spending more on this bid".
    def __init__(self) -> None:
        super().__init__(
            409,
            "COST_CHECK_PENDING",
            "This bid is waiting for a cost check. Decide it first.",
        )


class ManualAnalysisLimitReachedAPIError(APIError):
    # PR 56: the bid has had its daily number of manual checks and re-runs
    # (settings.manual_analysis_daily_limit, in any 24 hours). 429: the
    # request is fine and will be accepted later. details.limit is the
    # number, as text like every detail.
    def __init__(self, limit: int) -> None:
        super().__init__(
            429,
            "MANUAL_ANALYSIS_LIMIT_REACHED",
            f"This bid has reached its limit of {limit} manual checks in 24 hours. "
            "Try again later.",
            details={"limit": str(limit)},
        )


class ImportItemDecisionError(APIError):
    # Plan item 80 (user decisions 2026-11-18): routes/knowledge.py's
    # translations of knowledge_service's approve and reject refusals. 409
    # where the item's or the employee's state refuses a well-formed
    # request; 422 for an approval that leaves out the fingerprint.
    @classmethod
    def not_in_review(cls, item_status: str) -> "ImportItemDecisionError":
        return cls(
            409,
            "IMPORT_ITEM_NOT_IN_REVIEW",
            f"This import item is {item_status}; only an item in review can be decided.",
        )

    @classmethod
    def no_target(cls) -> "ImportItemDecisionError":
        return cls(
            409,
            "IMPORT_ITEM_NO_TARGET",
            "This item names no employee to apply it to (for a certification: no holder "
            "was chosen); choose one, or reject it.",
        )

    @classmethod
    def source_missing(cls) -> "ImportItemDecisionError":
        return cls(
            409,
            "IMPORT_ITEM_SOURCE_MISSING",
            "This import item's source document is gone (the resume, or the certification "
            "sheet); upload it again.",
        )

    @classmethod
    def fingerprint_required(cls) -> "ImportItemDecisionError":
        return cls(
            422,
            "IMPORT_ITEM_FINGERPRINT_REQUIRED",
            "Approving this item needs the fingerprint of the values shown "
            "(target_fingerprint, and candidates_fingerprint for a choice among candidates).",
        )

    @classmethod
    def payload_invalid(cls) -> "ImportItemDecisionError":
        return cls(
            409,
            "IMPORT_ITEM_PAYLOAD_INVALID",
            "This item's extracted fields could not be read, so what approving would change "
            "cannot be shown; reject it, or upload the file again.",
        )

    @classmethod
    def target_changed(cls) -> "ImportItemDecisionError":
        return cls(
            409,
            "IMPORT_ITEM_TARGET_CHANGED",
            "The employee changed after this item was loaded. Review the updated values, "
            "then approve again.",
        )

    @classmethod
    def target_archived(cls) -> "ImportItemDecisionError":
        return cls(
            409,
            "EMPLOYEE_ARCHIVED",
            "The chosen employee is archived (removed from the roster); restore them before "
            "approving.",
        )

    @classmethod
    def candidates_changed(cls) -> "ImportItemDecisionError":
        return cls(
            409,
            "IMPORT_ITEM_CANDIDATES_CHANGED",
            "The employees matching this item changed after it was loaded. Review the "
            "updated list, then decide again.",
        )

    @classmethod
    def not_a_candidate(cls) -> "ImportItemDecisionError":
        return cls(
            409,
            "IMPORT_ITEM_NOT_A_CANDIDATE",
            "That employee is not one this item can go to; choose one of the employees shown.",
        )

    @classmethod
    def strong_match(cls) -> "ImportItemDecisionError":
        return cls(
            409,
            "IMPORT_ITEM_STRONG_MATCH",
            "An employee on file already has this item's email, document or employee code, "
            "so it cannot become a new person; apply it to that employee instead.",
        )

    @classmethod
    def type_unsupported(cls) -> "ImportItemDecisionError":
        return cls(
            409,
            "IMPORT_ITEM_TYPE_UNSUPPORTED",
            "Choosing an employee is for resume, employee-master and certification items, and "
            "importing as a new person for resume and employee-master items.",
        )

    # Plan item 122: the retry route's refusals (routes/knowledge.py,
    # retry_import_item). The type refusal keeps its code and says why for a
    # retry: a spreadsheet or capability statement is imported again by
    # uploading it again.
    @classmethod
    def not_failed(cls, item_status: str) -> "ImportItemDecisionError":
        return cls(
            409,
            "IMPORT_ITEM_NOT_FAILED",
            f"This import item is {item_status}; only a failed item can be retried.",
        )

    @classmethod
    def retry_unsupported(cls) -> "ImportItemDecisionError":
        return cls(
            409,
            "IMPORT_ITEM_TYPE_UNSUPPORTED",
            "Only a resume can be retried here; upload a spreadsheet or capability statement "
            "again to import it again.",
        )

    @classmethod
    def project_links_not_failed(cls, links_status: str | None) -> "ImportItemDecisionError":
        # Plan item 128: Retry linking projects, on links that did not fail.
        state = {
            "pending": "are being linked now",
            "linked": "are already linked",
        }.get(links_status or "", "were never linked by this item")
        return cls(
            409,
            "PROJECT_LINKS_NOT_FAILED",
            f"This resume's projects {state}; only links that failed can be retried.",
        )


class UserNotFoundError(APIError):
    def __init__(self) -> None:
        super().__init__(404, "USER_NOT_FOUND", "No user is registered with that email.")


class AlreadyMemberError(APIError):
    def __init__(self) -> None:
        super().__init__(409, "ALREADY_MEMBER", "User already belongs to this organization.")


class MemberNotFoundError(APIError):
    def __init__(self) -> None:
        super().__init__(404, "MEMBER_NOT_FOUND", "That user is not a member of this organization.")


class LastAdminError(APIError):
    """PR 48 (decision 3): removing or demoting the organization's only
    admin, the admin themself included."""

    def __init__(self) -> None:
        super().__init__(409, "LAST_ADMIN", "An organization needs at least one admin.")


class EmailAlreadyRegisteredError(APIError):
    def __init__(self) -> None:
        super().__init__(409, "EMAIL_ALREADY_REGISTERED", "That email is already registered.")


class PasswordRefusedError(APIError):
    """A new password that breaks core/password_rule.py. The message is the
    rule's own: it says what the length must be and never holds the password."""

    def __init__(self, message: str) -> None:
        super().__init__(422, "PASSWORD_REFUSED", message)


class InvalidCredentialsError(APIError):
    def __init__(self) -> None:
        super().__init__(401, "INVALID_CREDENTIALS", "Incorrect email or password.")


class InvalidTokenError(APIError):
    def __init__(self) -> None:
        super().__init__(401, "INVALID_TOKEN", "Invalid or expired token.")


class CsrfCheckFailedError(APIError):
    # Plan item 34, option 2: login, register, refresh and logout need the
    # web client's header, and a browser Origin of WEB_BASE_URL
    # (session_cookie.require_web_client).
    def __init__(self) -> None:
        super().__init__(
            403, "CSRF_CHECK_FAILED", "This request must come from the TenderOS web app."
        )


class GateAlreadyDecidedError(APIError):
    # Q7 (PR 20): also the answer to another approver's same decision, so
    # the message no longer says "different". details say who decided
    # (decided_by, decided_by_name: their display name, and since PR 49
    # decided_by_role: the role they decided as), when (decided_at, ISO
    # 8601) and what (decision); all but decided_at are None for a gate a
    # cancel closed, and decided_by_role is None for a gate decided before
    # migration 053. The gate panel builds its sentence from them.
    def __init__(
        self,
        decided_by: str | None = None,
        decided_by_name: str | None = None,
        decided_at: str | None = None,
        decision: str | None = None,
        decided_by_role: str | None = None,
    ) -> None:
        super().__init__(
            409,
            "GATE_ALREADY_DECIDED",
            "This gate has already been decided.",
            details={
                "decided_by": decided_by,
                "decided_by_name": decided_by_name,
                "decided_by_role": decided_by_role,
                "decided_at": decided_at,
                "decision": decision,
            },
        )


class DocumentsNotReadyError(APIError):
    def __init__(self) -> None:
        super().__init__(
            409,
            "DOCUMENTS_NOT_READY",
            "All uploaded documents must finish parsing before a workflow run can start.",
        )


class WorkflowRunActiveAPIError(APIError):
    """Phase 4 plan item 43: the tender already has an active run. The id is
    in error.details.active_run_id, so the screen can show that run as if
    it had started it."""

    def __init__(self, active_run_id: str) -> None:
        super().__init__(
            409,
            "WORKFLOW_RUN_ACTIVE",
            "This tender already has a workflow run in progress.",
            details={"active_run_id": active_run_id},
        )


class BidClosedAPIError(APIError):
    """A run, a requirement's check or its compliance check was asked for on
    a closed bid. The bid's status is in error.details.status. Opened again,
    the bid can do all three. The code is the same; the sentence is the
    asker's own."""

    def __init__(
        self, bid_status: str, message: str = "This bid is closed, so a run cannot start."
    ) -> None:
        super().__init__(409, "BID_CLOSED", message, details={"status": bid_status})


class IdempotencyKeyRequiredError(APIError):
    def __init__(self) -> None:
        super().__init__(
            400,
            "IDEMPOTENCY_KEY_REQUIRED",
            "This operation requires an Idempotency-Key header (Part I1).",
        )


class GraphStaleAPIError(APIError):
    """G12: a graph endpoint answers 409 GRAPH_STALE when the projection is
    older than the version the request needs - the API-layer wrapper around domain.
    services.graph_service.GraphStaleError, same "domain exception -> APIError
    subclass -> registered handler" translation every other *NotFoundError
    already goes through in routes/proposal.py etc.
    """

    def __init__(self, current_state_version: int, projected_state_version: int | None) -> None:
        super().__init__(
            409,
            "GRAPH_STALE",
            f"Graph projection is behind (current state_version={current_state_version}, "
            f"last projected={projected_state_version}). Trigger POST .../graph/project and retry.",
        )


class LoginUnavailableError(APIError):
    # Phase 4 plan item 2 (decision 0041): POST /auth/login while the rate
    # limiter cannot reach Redis. The login limit cannot be enforced, so
    # login is refused rather than left unlimited. Returned by main.py's
    # _rate_limit middleware; the web app's login screen shows its own
    # sentence with the wait taken from Retry-After.
    def __init__(self, retry_after_seconds: int) -> None:
        super().__init__(
            503,
            "LOGIN_UNAVAILABLE",
            "Sign-in is briefly unavailable. Please try again shortly.",
            headers={"Retry-After": str(retry_after_seconds)},
        )


class InternalServerError(APIError):
    # Returned by main.py's catch-all middleware for any exception nothing
    # else handled. The message is deliberately generic: the real exception
    # (type, message, traceback) goes to the server log only, never into a
    # response body a client can read.
    def __init__(self) -> None:
        super().__init__(
            500, "INTERNAL_ERROR", "Something went wrong on our side. Please try again."
        )


def error_response(exc: APIError, headers: dict[str, str] | None = None) -> JSONResponse:
    """The one place the {"error": {"code", "message"}} envelope is built.

    Shared by the APIError exception handler below and by main.py's
    middlewares (the 429, the 413 and the catch-all 500), which return
    before or outside FastAPI's exception handling and so cannot raise an
    APIError and let the handler build the body.

    Without `headers`, the error's own headers are sent (Retry-After on
    LOGIN_UNAVAILABLE, say). Before Phase 4 plan item 2 only `headers` was
    sent, so a middleware returning an error that carries its own headers
    lost them (caught by the login 503's route test).
    """
    error: dict[str, object] = {"code": exc.code, "message": exc.message}
    if exc.details is not None:
        error["details"] = exc.details
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": error},
        headers=headers if headers is not None else exc.headers,
    )


async def _api_error_handler(request: Request, exc: APIError) -> JSONResponse:
    return error_response(exc)


async def _http_exception_handler(request: Request, exc: StarletteHTTPException) -> Response:
    """FastAPI's own handler, except for the 400 FastAPI raises when the
    client disconnected while it read a route's body parameter
    (client_disconnect.py)."""
    if isinstance(exc.__cause__, ClientDisconnect):
        return client_closed_response(request)
    return await http_exception_handler(request, exc)


async def _validation_error_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    """A request that breaks its schema: FastAPI's own 422 shape, one
    {type, loc, msg} per error, without what was sent.

    FastAPI's handler also answers "input", the value it was given, and for
    a field that is missing that is the whole body: a sign-in without its
    email came back with the password in it. "ctx" goes too, because it can
    hold the same (a union's tag is the value sent, and a rule's own error
    can quote it). No screen reads either."""
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content={
            "detail": [
                {"type": error["type"], "loc": list(error["loc"]), "msg": error["msg"]}
                for error in exc.errors()
            ]
        },
    )


def register_exception_handlers(app: FastAPI) -> None:
    app.add_exception_handler(APIError, _api_error_handler)  # type: ignore[arg-type]
    app.add_exception_handler(RequestValidationError, _validation_error_handler)  # type: ignore[arg-type]
    app.add_exception_handler(StarletteHTTPException, _http_exception_handler)  # type: ignore[arg-type]
