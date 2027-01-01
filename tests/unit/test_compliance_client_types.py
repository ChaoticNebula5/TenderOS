"""What a compliance read serves and what a person's act sends are the same in
the API and in the web client (apps/web/src/api/client.ts).

The string sets a read serves and a refusal gives, the fields of the answer, of its
proof, of the review's counts and of each act, and the two limits: one that is
renamed, added or made necessary on one side fails here until the other has it. A
page then cannot meet a value it has no words for, and nothing can be sent without
naming the answer the person saw.
"""

import re
from typing import get_args

import pytest
from client_ts import CLIENT_TS, client_fields, client_union
from pydantic import BaseModel
from tenderos_api.schemas.compliance import (
    CONFIRM_MAX_ANSWERS,
    REASON_MAX_CHARS,
    ApproveComplianceRequest,
    ComplianceResponse,
    ComplianceTraceResponse,
    ConfirmComplianceItem,
    ConfirmComplianceRequest,
    ConfirmComplianceResponse,
    EvidenceTraceResponse,
    LastDecisionResponse,
    LeftOutAnswer,
    MoneyPaperRead,
    PatchComplianceRequest,
    TakeTenderosAnswerRequest,
)
from tenderos_api.schemas.gates import ComplianceReviewSummary, LiveComplianceReviewSummary
from tenderos_api.schemas.tenders import OpenComplianceReview
from tenderos_backend.domain.compliance_look import (
    ComplianceBlock,
    ComplianceNeedsLook,
    LoweredBecause,
)
from tenderos_backend.domain.services.compliance_answers import DecisionKind
from tenderos_backend.domain.services.compliance_service import LeftOutBecause, NotOfferedBecause


@pytest.mark.parametrize(
    ("client", "api"),
    [
        ("ComplianceNeedsLook", ComplianceNeedsLook),
        ("ComplianceBlock", ComplianceBlock),
        ("ComplianceLoweredBecause", LoweredBecause),
        ("ComplianceDecisionKind", DecisionKind),
        ("ComplianceLeftOutBecause", LeftOutBecause),
        ("AnswerNotOffered", NotOfferedBecause),
    ],
)
def test_the_client_names_what_the_api_can_say_of_an_answer(client: str, api: object):
    # In the api's order too: the first of the reasons that is true is served.
    assert client_union(client) == get_args(api)


def test_the_client_has_every_field_of_an_answer():
    fields = client_fields("ComplianceResponse")
    assert set(fields) == set(ComplianceResponse.model_fields)
    # Optional in the client from before this test; every other one is not.
    assert [name for name, needed in fields.items() if not needed] == [
        "analysis_for_current_wording"
    ]
    assert set(client_fields("ComplianceLastDecision")) == set(LastDecisionResponse.model_fields)
    # What closes an answer to a member: every field is always there.
    assert client_fields("MoneyPaperRead") == dict.fromkeys(MoneyPaperRead.model_fields, True)


def test_the_client_has_every_field_of_an_answers_proof():
    trace = client_fields("ComplianceTraceResponse")
    assert set(trace) == set(ComplianceTraceResponse.model_fields)
    # The page reads both sets as they come, so neither is optional there.
    assert all(trace.values())
    # The two traces serve one set of fields (schemas/sources.py), and the
    # client has one type for them.
    assert "export type EvidenceTraceResponse = ClaimEvidenceTraceResponse;" in (
        CLIENT_TS.read_text(encoding="utf-8")
    )
    assert set(client_fields("ClaimEvidenceTraceResponse")) == set(
        EvidenceTraceResponse.model_fields
    )


def test_the_client_has_every_count_of_the_review():
    assert client_fields("ComplianceReviewSummary") == {
        name: field.is_required() for name, field in ComplianceReviewSummary.model_fields.items()
    }


@pytest.mark.parametrize(
    ("client", "api"),
    [
        ("LiveComplianceReviewSummary", LiveComplianceReviewSummary),
        ("OpenComplianceReview", OpenComplianceReview),
    ],
)
def test_the_client_has_the_readers_own_count_where_the_api_serves_it(
    client: str, api: type[BaseModel]
):
    """Beside the counts as they are now, on the review and on the bid, and
    not among the counts a review is stored with."""
    [base] = api.__bases__
    assert client_fields(client) == {
        name: field.is_required()
        for name, field in api.model_fields.items()
        if name not in base.model_fields
    }
    assert client_fields(client)["closed_needs_judgement_count"] is True
    assert "closed_needs_judgement_count" not in ComplianceReviewSummary.model_fields


def test_confirming_many_names_each_answer_and_hears_of_each():
    assert client_fields("ConfirmComplianceItem") == {
        name: field.is_required() for name, field in ConfirmComplianceItem.model_fields.items()
    }
    # Written out: that both sides agree does not say on what.
    assert client_fields("ConfirmComplianceItem") == {"id": True, "updated_at": True}
    assert set(client_fields("ConfirmComplianceResponse")) == set(
        ConfirmComplianceResponse.model_fields
    )
    assert set(LeftOutAnswer.model_fields) == {"id", "reason"}
    source = CLIENT_TS.read_text(encoding="utf-8")
    assert "left_out: { id: string; reason: ComplianceLeftOutBecause }[];" in source
    # The request's body has no type of its own in the client.
    assert list(ConfirmComplianceRequest.model_fields) == ["entries"]
    assert "body: { entries }," in _function("confirmCompliance")


def test_the_client_holds_the_apis_two_limits():
    source = CLIENT_TS.read_text(encoding="utf-8")
    assert f"export const CONFIRM_MAX_ANSWERS = {CONFIRM_MAX_ANSWERS};" in source
    # A reason is typed in the box of a review's note, which has the same limit.
    note = CLIENT_TS.parent.parent / "components/ui/note.ts"
    assert f"export const NOTE_LIMIT = {REASON_MAX_CHARS};" in note.read_text(encoding="utf-8")


def _function(name: str) -> str:
    """The body of an exported function of client.ts."""
    found = re.search(
        rf"^export function {name}\((.*?)^\}}",
        CLIENT_TS.read_text(encoding="utf-8"),
        re.M | re.S,
    )
    assert found is not None, f"client.ts has no function {name}"
    return found.group(1)


@pytest.mark.parametrize(
    ("function", "request_body"),
    [
        ("approveCompliance", ApproveComplianceRequest),
        ("takeTenderosAnswer", TakeTenderosAnswerRequest),
    ],
)
def test_an_approval_and_taking_tenderos_answer_send_the_time_and_nothing_else(
    function: str, request_body: type[BaseModel]
):
    # Their bodies have no type of their own in the client.
    assert list(request_body.model_fields) == ["updated_at"]
    assert "body: { updated_at: shownUpdatedAt }" in _function(function)


def test_a_change_names_the_answer_the_person_saw():
    assert client_fields("PatchComplianceRequest") == {
        name: field.is_required() for name, field in PatchComplianceRequest.model_fields.items()
    }
    # Written out: that both sides agree does not say on what.
    assert client_fields("PatchComplianceRequest") == {
        "updated_at": True,
        "status": False,
        "reasoning_summary": False,
    }
