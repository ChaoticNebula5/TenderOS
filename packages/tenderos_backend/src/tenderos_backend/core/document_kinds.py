"""A document's kind (documents.doc_type) and which kinds can hold a tender's
requirements: a domain rule, so it lives here rather than in db/ or
ingestion/, and both of them import it.

The kind is free text (documents.doc_type is TEXT NOT NULL, migration 003).
ingestion/classify.py names a bid document's kind from its file name. The
pricing workbook is the bidder's own price sheet: it is uploaded to the bid
beside the tender's documents (side "client", like them), but it never holds
the tender's requirements (PR 47b, decision 0143).
"""

DOC_TYPE_PRICING_WORKBOOK = "pricing_workbook"

# The kinds requirement extraction never reads. The one place this is decided:
# DocumentRepository.list_chunks_for_tender (extraction's only source of bid
# text) and extraction_coverage_for_tender filter on it in their queries, and
# readiness skips these kinds when it asks what extraction has not read, and
# counts them instead (documents_skipped_by_kind), so the skip is never silent.
NOT_REQUIREMENT_SOURCES: frozenset[str] = frozenset({DOC_TYPE_PRICING_WORKBOOK})
