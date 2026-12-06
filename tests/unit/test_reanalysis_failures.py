"""PR 56: what the claims read serves for a failed reanalysis claim
(domain/reanalysis_failures.py): one of four codes and its fixed sentence.

The stored code is one of the four since migration 058. served_code and
message_for are the guard behind that: whatever a row holds, nothing but one
of the four codes and one of the four sentences reaches a response. An
exception's class name, which the job stored before PR 56, names the code's
internals.
"""

import pytest
from tenderos_backend.domain.reanalysis_failures import (
    CODES,
    MESSAGES,
    message_for,
    served_code,
)

# Written by hand: a sentence is part of what the API serves.
_SENTENCES = {
    "EVALUATION_FAILED": "Some compliance answers could not be worked out again.",
    "GRAPH_STALE": "The bid kept changing while the change was being applied.",
    "INTERNAL_ERROR": "Something went wrong on our side.",
    "WORKER_LOST": "The background job stopped before finishing.",
}


@pytest.mark.parametrize("code", sorted(_SENTENCES))
def test_each_of_the_four_is_served_as_itself_with_its_sentence(code):
    assert served_code(code) == code
    assert message_for(code) == _SENTENCES[code]


def test_the_sentences_are_exactly_these_four():
    assert MESSAGES == _SENTENCES
    assert set(_SENTENCES) == CODES


def test_a_claim_that_did_not_fail_has_no_code_and_no_sentence():
    assert served_code(None) is None
    assert message_for(None) is None


@pytest.mark.parametrize(
    "stored",
    [
        # What the job stored before PR 56: an exception's class name.
        "ServiceUnavailable",
        "_Neo4jDown",
        "IntegrityError",
        # The label the metric used before PR 56; never a stored code.
        "JOB_ERROR",
        # Not one of the four either: codes are compared exactly.
        "graph_stale",
        "",
    ],
)
def test_anything_else_is_served_as_internal_error_never_as_itself(stored):
    assert served_code(stored) == "INTERNAL_ERROR"
    assert message_for(stored) == _SENTENCES["INTERNAL_ERROR"]


def test_no_sentence_names_a_code_a_class_or_a_rule():
    for sentence in MESSAGES.values():
        assert "_" not in sentence
        assert "Error" not in sentence
        assert sentence.endswith(".")
