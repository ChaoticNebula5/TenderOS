"""PR 54 (decision 0150): the two string sets a document read serves are the
same in the API and in the web client (apps/web/src/api/client.ts), so a
state or a failure code added on one side fails here until the other has it.
"""

from typing import get_args

from client_ts import client_field_union, client_union
from tenderos_backend.core.document_kinds import ExtractionState, RestrictedTo
from tenderos_backend.domain.ingestion_failures import CODES


def test_the_client_names_the_same_extraction_states():
    assert sorted(client_union("ExtractionState")) == sorted(get_args(ExtractionState))
    # Written out, sorted: the six states a bid's document can be in.
    assert sorted(get_args(ExtractionState)) == [
        "no_text",
        "not_a_requirement_source",
        "not_parsed",
        "not_read",
        "partly_read",
        "read",
    ]


def test_the_client_names_the_same_failure_codes():
    assert sorted(client_union("IngestionFailureCode")) == sorted(CODES)


def test_the_client_names_the_same_words_for_who_can_open_a_file():
    assert sorted(client_union("DocumentRestrictedTo")) == sorted(get_args(RestrictedTo))


def test_the_clients_line_item_states_are_the_two_the_api_serves():
    assert sorted(client_field_union("PricingLineItemsResponse", "state")) == [
        "ready",
        "validate_again",
    ]
