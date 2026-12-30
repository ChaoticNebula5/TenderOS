"""What a compliance read serves and what a person's act sends are the same in
the API and in the web client (apps/web/src/api/client.ts).

The four string sets a read serves, and the fields of the answer, of the
review's counts and of a change: one that is renamed, added or made necessary
on one side fails here until the other has it. A page then cannot meet a value
it has no words for, and a change cannot be sent without naming the answer the
person saw.
"""

import re
from typing import get_args

import pytest
from client_ts import CLIENT_TS, client_fields, client_union
from tenderos_api.schemas.compliance import (
    ApproveComplianceRequest,
    ComplianceResponse,
    LastDecisionResponse,
    PatchComplianceRequest,
)
from tenderos_api.schemas.gates import ComplianceReviewSummary
from tenderos_backend.domain.compliance_look import (
    ComplianceBlock,
    ComplianceNeedsLook,
    LoweredBecause,
)
from tenderos_backend.domain.services.compliance_answers import DecisionKind


@pytest.mark.parametrize(
    ("client", "api"),
    [
        ("ComplianceNeedsLook", ComplianceNeedsLook),
        ("ComplianceBlock", ComplianceBlock),
        ("ComplianceLoweredBecause", LoweredBecause),
        ("ComplianceDecisionKind", DecisionKind),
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


def test_the_client_has_every_count_of_the_review():
    assert client_fields("ComplianceReviewSummary") == {
        name: field.is_required() for name, field in ComplianceReviewSummary.model_fields.items()
    }


def test_a_change_and_an_approval_name_the_answer_the_person_saw():
    assert client_fields("PatchComplianceRequest") == {
        name: field.is_required() for name, field in PatchComplianceRequest.model_fields.items()
    }
    # Written out: that both sides agree does not say on what.
    assert client_fields("PatchComplianceRequest") == {
        "updated_at": True,
        "status": False,
        "reasoning_summary": False,
    }
    # An approval's body has no type of its own in the client.
    assert list(ApproveComplianceRequest.model_fields) == ["updated_at"]
    approve = re.search(
        r"^export function approveCompliance\((.*?)^\}",
        CLIENT_TS.read_text(encoding="utf-8"),
        re.M | re.S,
    )
    assert approve is not None
    assert "body: { updated_at: shownUpdatedAt }" in approve.group(1)
