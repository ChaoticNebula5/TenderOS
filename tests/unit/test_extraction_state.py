"""PR 54 (decision 0150): what requirement extraction has done with one bid
document, as one function (core/document_kinds.extraction_state) that both
readiness and the document reads call.

The table below is written by hand, state by state. The order of the
function's checks is the rule, so each row that only one ordering gets
right says which.
"""

import pytest
from tenderos_backend.core.document_kinds import (
    EXTRACTION_STATES_BLOCKING,
    NOT_REQUIREMENT_SOURCES,
    extraction_state,
)

# (parse_status, doc_type, parsed_chunks, unread_chunks) -> state
CASES = [
    # Read: every chunk marked by a completed extraction.
    (("parsed", "rfp", 4, 0), "read"),
    (("parsed", "amendment", 1, 0), "read"),
    # Not read: none marked.
    (("parsed", "rfp", 4, 4), "not_read"),
    (("parsed", "amendment", 1, 1), "not_read"),
    # Partly read: some marked.
    (("parsed", "rfp", 4, 1), "partly_read"),
    (("parsed", "rfp", 4, 3), "partly_read"),
    # No text: parsed with no chunks. Not "read", though nothing is unread.
    (("parsed", "rfp", 0, 0), "no_text"),
    (("parsed", "unclassified", 0, 0), "no_text"),
    # A kind extraction never reads, whatever its chunks say.
    (("parsed", "pricing_workbook", 3, 3), "not_a_requirement_source"),
    (("parsed", "pricing_workbook", 0, 0), "not_a_requirement_source"),
    (("parsed", "pricing_workbook", 3, 0), "not_a_requirement_source"),
    # Not parsed comes before everything: the kind and the counts say
    # nothing about text that is not there yet.
    (("uploaded", "rfp", 0, 0), "not_parsed"),
    (("parsing", "rfp", 4, 4), "not_parsed"),
    (("failed", "rfp", 4, 0), "not_parsed"),
    (("failed", "pricing_workbook", 0, 0), "not_parsed"),
    (("uploaded", "pricing_workbook", 3, 3), "not_parsed"),
]


@pytest.mark.parametrize(("facts", "state"), CASES)
def test_each_state(facts, state):
    assert extraction_state(*facts) == state


def test_the_states_readiness_holds_a_bid_on():
    # Written out, not read from the module: these three stop sign-off.
    assert frozenset({"no_text", "not_read", "partly_read"}) == EXTRACTION_STATES_BLOCKING
    # A document that is read, of a skipped kind, or not parsed yet (its own
    # blocker) is not one of them.
    for state in ("read", "not_a_requirement_source", "not_parsed"):
        assert state not in EXTRACTION_STATES_BLOCKING


def test_the_table_covers_every_state_and_the_skipped_kind():
    assert {state for _, state in CASES} == {
        "no_text",
        "not_a_requirement_source",
        "not_parsed",
        "not_read",
        "partly_read",
        "read",
    }
    assert frozenset({"pricing_workbook"}) == NOT_REQUIREMENT_SOURCES
