"""The two string sets a requirement read serves are the same in the API and
in the web client (apps/web/src/api/client.ts): why a requirement needs a
look, and what was last done to it. One added on one side fails here until
the other has it, so a page cannot meet a value it has no words for.
"""

from typing import get_args

from client_ts import client_union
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
