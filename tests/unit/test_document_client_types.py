"""PR 54 (decision 0150): the two string sets a document read serves are the
same in the API and in the web client (apps/web/src/api/client.ts), so a
state or a failure code added on one side fails here until the other has it.
"""

from typing import get_args

from client_ts import client_field_union, client_union
from tenderos_api.schemas.commercial import AmountUnit
from tenderos_backend.core.document_kinds import (
    BID_SETTABLE_KINDS,
    ExtractionState,
    RestrictedTo,
)
from tenderos_backend.db.models.document import AMOUNT_UNITS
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


def test_the_client_names_the_kinds_a_person_may_set():
    """PR 57: the kinds PATCH /documents/{id} and the upload's `kind` field
    take. A kind added on one side fails here until the other has it."""
    assert sorted(client_union("BidDocumentKind")) == sorted(BID_SETTABLE_KINDS)
    assert len(client_union("BidDocumentKind")) == 10


def test_the_client_names_the_three_units():
    """PR 57: the database's check, the API's request type and the client's
    type name the same three units."""
    assert client_union("AmountUnit") == AMOUNT_UNITS == get_args(AmountUnit)
    assert AMOUNT_UNITS == ("rupees", "lakhs", "crores")


def test_the_clients_line_item_states_are_the_two_the_api_serves():
    assert sorted(client_field_union("PricingLineItemsResponse", "state")) == [
        "ready",
        "validate_again",
    ]
