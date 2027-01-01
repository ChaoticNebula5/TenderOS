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
    # PR 57: a kind is read because it is on the list of sources, so every
    # other kind is skipped: the kinds a person can now give a bid's
    # document, the library's own, and one this code does not know.
    (("parsed", "resume", 2, 2), "not_a_requirement_source"),
    (("parsed", "certification_documents", 2, 2), "not_a_requirement_source"),
    (("parsed", "employee_master", 2, 0), "not_a_requirement_source"),
    (("parsed", "capability_statement", 2, 2), "not_a_requirement_source"),
    (("parsed", "bidder_document", 5, 5), "not_a_requirement_source"),
    (("parsed", "bidder_document", 0, 0), "not_a_requirement_source"),
    (("parsed", "a_kind_added_later", 4, 4), "not_a_requirement_source"),
    # The company's own papers, in its library.
    (("parsed", "company_registration", 2, 2), "not_a_requirement_source"),
    (("parsed", "company_certificate", 2, 2), "not_a_requirement_source"),
    (("parsed", "company_policy", 2, 2), "not_a_requirement_source"),
    (("parsed", "completion_certificate", 2, 2), "not_a_requirement_source"),
    (("parsed", "audited_accounts", 60, 60), "not_a_requirement_source"),
    (("parsed", "turnover_certificate", 1, 1), "not_a_requirement_source"),
    (("parsed", "bank_guarantee", 1, 1), "not_a_requirement_source"),
    (("parsed", "tax_paper", 2, 2), "not_a_requirement_source"),
    (("parsed", "company_unsorted", 2, 2), "not_a_requirement_source"),
    # The two the list must not lose: a name that says nothing, and the
    # client's answers.
    (("parsed", "unclassified", 3, 3), "not_read"),
    (("parsed", "clarification", 3, 0), "read"),
    (("parsed", "annexure", 3, 2), "partly_read"),
    # Not parsed comes before everything: the kind and the counts say
    # nothing about text that is not there yet.
    (("uploaded", "rfp", 0, 0), "not_parsed"),
    (("parsing", "rfp", 4, 4), "not_parsed"),
    (("failed", "rfp", 4, 0), "not_parsed"),
    (("failed", "pricing_workbook", 0, 0), "not_parsed"),
    (("uploaded", "pricing_workbook", 3, 3), "not_parsed"),
    (("failed", "bidder_document", 0, 0), "not_parsed"),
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
    # PR 57: written out. Before it this was the pricing workbook alone;
    # every known kind that is not a source is skipped now. The company's own
    # papers are such kinds too.
    assert (
        frozenset(
            {
                "audited_accounts",
                "bank_guarantee",
                "bidder_document",
                "capability_statement",
                "certification_documents",
                "company_certificate",
                "company_policy",
                "company_registration",
                "company_unsorted",
                "completion_certificate",
                "employee_master",
                "pricing_workbook",
                "resume",
                "tax_paper",
                "turnover_certificate",
            }
        )
        == NOT_REQUIREMENT_SOURCES
    )
    skipped = {facts[1] for facts, state in CASES if state == "not_a_requirement_source"}
    assert skipped == NOT_REQUIREMENT_SOURCES | {"a_kind_added_later"}
