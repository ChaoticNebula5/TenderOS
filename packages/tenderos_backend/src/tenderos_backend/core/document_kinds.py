"""A document's kind (documents.doc_type) and which kinds can hold a tender's
requirements: a domain rule, so it lives here rather than in db/ or
ingestion/, and both of them import it.

The kind is free text (documents.doc_type is TEXT NOT NULL, migration 003).
ingestion/classify.py names a bid document's kind from its file name. The
pricing workbook is the bidder's own price sheet: it is uploaded to the bid
beside the tender's documents (side "client", like them), but it never holds
the tender's requirements (PR 47b, decision 0143).
"""

from dataclasses import dataclass, field
from typing import Literal

# A bid's documents (ingestion/classify.py names each from its file name).
DOC_TYPE_RFP = "rfp"
DOC_TYPE_AMENDMENT = "amendment"
DOC_TYPE_CLARIFICATION = "clarification"
DOC_TYPE_ANNEXURE = "annexure"
DOC_TYPE_UNCLASSIFIED = "unclassified"
DOC_TYPE_PRICING_WORKBOOK = "pricing_workbook"
# The organization's library (routes/knowledge.py and the resume import name
# each by the upload it came through).
DOC_TYPE_EMPLOYEE_MASTER = "employee_master"
DOC_TYPE_CERTIFICATION_DOCUMENTS = "certification_documents"
DOC_TYPE_RESUME = "resume"
DOC_TYPE_CAPABILITY_STATEMENT = "capability_statement"

# Every kind the code writes (PR 53, decision 0149). The rule for who reads a
# kind's text and file (tenderos_api.redaction) names each of these, and
# tests/unit/test_document_kinds.py reads the code for a kind written
# anywhere that is not here.
DOCUMENT_KINDS: frozenset[str] = frozenset(
    {
        DOC_TYPE_RFP,
        DOC_TYPE_AMENDMENT,
        DOC_TYPE_CLARIFICATION,
        DOC_TYPE_ANNEXURE,
        DOC_TYPE_UNCLASSIFIED,
        DOC_TYPE_PRICING_WORKBOOK,
        DOC_TYPE_EMPLOYEE_MASTER,
        DOC_TYPE_CERTIFICATION_DOCUMENTS,
        DOC_TYPE_RESUME,
        DOC_TYPE_CAPABILITY_STATEMENT,
    }
)

# The kinds requirement extraction never reads. The one place this is decided:
# DocumentRepository.list_chunks_for_tender (extraction's only source of bid
# text) and extraction_coverage_for_tender filter on it in their queries, and
# readiness skips these kinds when it asks what extraction has not read, and
# counts them instead (documents_skipped_by_kind), so the skip is never silent.
NOT_REQUIREMENT_SOURCES: frozenset[str] = frozenset({DOC_TYPE_PRICING_WORKBOOK})

# Who can read text a caller may not: the screen's wording, never a rule the
# screen works out from the kind.
RestrictedTo = Literal["pricing", "personal_details", "nobody"]
TextRule = Literal["full", "masked", "withheld"]


@dataclass(frozen=True)
class TextAccess:
    """What one caller may read of documents' text (PR 53, decision 0149).

    Built only by tenderos_api.redaction.text_access from the caller's role,
    and required by every read that serves a chunk's text or an evidence
    excerpt, so no such read can be written without saying who is asking.

    `full`: kinds whose text the caller reads as written. `masked`: kinds
    read with contact details hidden (a resume, for a role without personal
    details). Any other kind is withheld, a kind no rule names included.
    `pricing_notes`: whether the caller reads a resolved pricing finding's
    note. `restricted`: for a kind the caller may not read, who can.
    """

    full: frozenset[str]
    masked: frozenset[str]
    pricing_notes: bool
    restricted: dict[str, RestrictedTo] = field(default_factory=dict)

    @property
    def loadable(self) -> frozenset[str]:
        """The kinds whose text a query may select for this caller."""
        return self.full | self.masked

    def rule_for(
        self, doc_type: str, *, synthetic: bool, on_bid: bool
    ) -> tuple[TextRule, RestrictedTo | None]:
        """What this caller gets of one chunk's text, and who can read it
        when that is nothing.

        A synthetic chunk on a bid's document is a resolved pricing finding's
        note (commercial_service is the only writer of one there), so it is
        pricing data whatever kind the classifier gave the document:
        commercial validation prices every .xlsx until kinds are set by
        people (B8). Any other chunk follows its document's kind: the file's
        own text, or a library document's imported row.
        """
        if synthetic and on_bid:
            return ("full", None) if self.pricing_notes else ("withheld", "pricing")
        if doc_type in self.full:
            return "full", None
        if doc_type in self.masked:
            return "masked", None
        return "withheld", self.restricted.get(doc_type, "nobody")
