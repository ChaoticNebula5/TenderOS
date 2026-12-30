"""What a requirement read serves and what a split and a join send are the same
in the API and in the web client (apps/web/src/api/client.ts).

The two string sets a read serves: why a requirement needs a look, and what
was last done to it. One added on one side fails here until the other has it,
so a page cannot meet a value it has no words for. The two requests: a field
that is renamed, added or made necessary on one side fails here too. The API
ignores a field it does not know, so a wrong name would be lost in silence.
"""

from typing import get_args

import pytest
from client_ts import client_fields, client_union
from pydantic import BaseModel
from tenderos_api.schemas.requirements import (
    MergeRequirementsRequest,
    SplitItemRequest,
    SplitRequirementRequest,
)
from tenderos_backend.domain.requirement_look import NeedsLook
from tenderos_backend.domain.services.requirement_service import ReviewKind


def test_the_client_names_the_same_reasons_for_a_look():
    assert sorted(client_union("RequirementNeedsLook")) == sorted(get_args(NeedsLook))


def test_the_client_names_the_same_kinds_of_review():
    assert sorted(client_union("RequirementReviewKind")) == sorted(get_args(ReviewKind))
    # Written out, sorted: what a page may be told was last done.
    assert sorted(get_args(ReviewKind)) == [
        "brought_back",
        "changed",
        "confirmed",
        "joined",
        "set_aside",
        "split",
    ]


@pytest.mark.parametrize(
    ("interface", "schema"),
    [
        ("MergeRequirementsRequest", MergeRequirementsRequest),
        ("SplitRequirementRequest", SplitRequirementRequest),
        ("SplitRequirementItem", SplitItemRequest),
    ],
)
def test_the_client_sends_a_split_and_a_join_with_the_fields_the_api_reads(
    interface: str, schema: type[BaseModel]
):
    assert client_fields(interface) == {
        name: field.is_required() for name, field in schema.model_fields.items()
    }


def test_what_a_split_and_a_join_need():
    # Written out: that both sides agree does not say on what.
    assert client_fields("MergeRequirementsRequest") == {
        "requirement_ids": True,
        "merged_text": True,
        "category": True,
        "mandatory": True,
    }
    assert client_fields("SplitRequirementRequest") == {"expected_text": True, "new_items": True}
    assert client_fields("SplitRequirementItem") == {
        "requirement_text": True,
        "category": False,
        "mandatory": False,
    }
