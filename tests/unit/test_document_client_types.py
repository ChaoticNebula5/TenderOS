"""PR 54 (decision 0150): the two string sets a document read serves are the
same in the API and in the web client (apps/web/src/api/client.ts), so a
state or a failure code added on one side fails here until the other has it.
"""

from typing import get_args

from client_ts import CLIENT_TS, client_field_union, client_union
from tenderos_api.schemas.commercial import AmountUnit
from tenderos_backend.core.document_kinds import (
    BID_SETTABLE_KINDS,
    ExtractionState,
    RestrictedTo,
)
from tenderos_backend.db.models.document import AMOUNT_UNITS
from tenderos_backend.db.models.requirement import SOURCE_MARK_REASONS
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


def test_the_client_names_the_three_reasons_a_source_is_marked_for():
    """PR 57b: a requirement's source_mark_reason, also its readiness
    blocker's reason."""
    assert sorted(client_union("SourceMarkReason")) == sorted(SOURCE_MARK_REASONS)
    assert sorted(SOURCE_MARK_REASONS) == ["not_a_source", "replaced", "text_gone"]


def test_the_client_has_the_replace_and_remove_types():
    """PR 57b: the version fields on a document, the two flags on a cited
    source and on evidence, the four refusal codes, and the two calls."""
    source = CLIENT_TS.read_text(encoding="utf-8")
    for field in (
        "is_current?: boolean;",
        "superseded_at?: string | null;",
        "supersedes_document_id?: string | null;",
        "superseded_by_document_id?: string | null;",
    ):
        assert field in source, field
    assert source.count("no_longer_in_file?: boolean;") == 2
    assert source.count("document_superseded?: boolean;") == 2
    for code in (
        "DOCUMENT_SUPERSEDED",
        "DOCUMENT_DUPLICATE",
        "DOCUMENT_IN_USE",
        "PRICING_FINDING_SUPERSEDED",
    ):
        assert f'export const {code} = "{code}";' in source, code
    assert "export function replaceDocument(" in source
    assert "export function removeDocument(documentId: string): Promise<void>" in source
    assert "`/documents/${documentId}/replacement`" in source
    assert '{ method: "DELETE" }' in source
    assert "?include_superseded=true" in source
