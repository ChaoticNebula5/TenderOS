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
# PR 57: a document of the bidder's own on a bid that is none of the above
# (a brochure, a covering letter, a signed form). Only a person gives a
# document this kind. Without it such a file could only be called an
# annexure, which requirement extraction reads as the tender's text.
DOC_TYPE_BIDDER_DOCUMENT = "bidder_document"
# The company's own papers in its library, in two groups. The ordinary ones
# are every member's to open.
DOC_TYPE_COMPANY_REGISTRATION = "company_registration"
DOC_TYPE_COMPANY_CERTIFICATE = "company_certificate"
DOC_TYPE_COMPANY_POLICY = "company_policy"
DOC_TYPE_COMPLETION_CERTIFICATE = "completion_certificate"
# Money papers: opened only by the roles holding view_money_papers, and so is
# whatever TenderOS writes after reading one. A paper whose kind nobody has
# said yet is one of them until somebody does.
DOC_TYPE_AUDITED_ACCOUNTS = "audited_accounts"
DOC_TYPE_TURNOVER_CERTIFICATE = "turnover_certificate"
DOC_TYPE_BANK_GUARANTEE = "bank_guarantee"
DOC_TYPE_TAX_PAPER = "tax_paper"
DOC_TYPE_COMPANY_UNSORTED = "company_unsorted"

ORDINARY_PAPER_KINDS: frozenset[str] = frozenset(
    {
        DOC_TYPE_COMPANY_REGISTRATION,
        DOC_TYPE_COMPANY_CERTIFICATE,
        DOC_TYPE_COMPANY_POLICY,
        DOC_TYPE_COMPLETION_CERTIFICATE,
    }
)
MONEY_PAPER_KINDS: frozenset[str] = frozenset(
    {
        DOC_TYPE_AUDITED_ACCOUNTS,
        DOC_TYPE_TURNOVER_CERTIFICATE,
        DOC_TYPE_BANK_GUARANTEE,
        DOC_TYPE_TAX_PAPER,
        DOC_TYPE_COMPANY_UNSORTED,
    }
)
# Every kind a company's paper can have. A compliance check stores which of
# them it gave the model, an ordinary one too: a person can correct a paper's
# kind afterwards, and what was written from it closes or opens with it. The
# capability statement is not one: its kind comes from its own upload and
# nothing changes it.
COMPANY_PAPER_KINDS: frozenset[str] = ORDINARY_PAPER_KINDS | MONEY_PAPER_KINDS

# Every kind the code writes (PR 53, decision 0149). The rule for who reads a
# kind's text and file (tenderos_api.redaction) names each of these, and
# tests/unit/test_document_kinds.py reads the code for a kind written
# anywhere that is not here.
DOCUMENT_KINDS: frozenset[str] = (
    frozenset(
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
            DOC_TYPE_BIDDER_DOCUMENT,
        }
    )
    | COMPANY_PAPER_KINDS
)

# The kinds that can hold a tender's requirements (PR 57, migration 059). A
# positive list: a kind is read because it is named here, so a kind added
# later, or text the code does not know, is not read by accident.
# `unclassified` is on it: a file whose name says nothing was read before
# this list existed, and stays read. The one place this is decided:
# DocumentRepository.list_chunks_for_tender (extraction's only source of bid
# text) and extraction_coverage_for_tender filter on it in their queries,
# extraction_state below reads it, and so does the rule for a requirement's
# source mark (domain/requirement_source.py). Migration 059 marks the
# requirements whose source is on a document of any other kind, from its own
# copy of this list (tests/unit/test_document_kind_lists.py compares the two).
REQUIREMENT_SOURCES: frozenset[str] = frozenset(
    {
        DOC_TYPE_RFP,
        DOC_TYPE_AMENDMENT,
        DOC_TYPE_CLARIFICATION,
        DOC_TYPE_ANNEXURE,
        DOC_TYPE_UNCLASSIFIED,
    }
)

# The known kinds requirement extraction never reads: every kind that is not
# a source. Derived, so a kind added to DOCUMENT_KINDS is skipped until it is
# put on the list above (tests/unit/test_requirement_sources.py writes this
# set out, so that addition is a decision somebody makes). Readiness counts
# each parsed document skipped by kind (documents_skipped_by_kind), a kind
# the code does not know included, so the skip is never silent.
NOT_REQUIREMENT_SOURCES: frozenset[str] = DOCUMENT_KINDS - REQUIREMENT_SOURCES

# PR 57: the kinds a person may give a bid's document, at upload and after.
# Not capability_statement, which is the library's own import.
BID_SETTABLE_KINDS: frozenset[str] = frozenset(
    {
        DOC_TYPE_RFP,
        DOC_TYPE_AMENDMENT,
        DOC_TYPE_CLARIFICATION,
        DOC_TYPE_ANNEXURE,
        DOC_TYPE_UNCLASSIFIED,
        DOC_TYPE_PRICING_WORKBOOK,
        DOC_TYPE_RESUME,
        DOC_TYPE_CERTIFICATION_DOCUMENTS,
        DOC_TYPE_EMPLOYEE_MASTER,
        DOC_TYPE_BIDDER_DOCUMENT,
    }
)

# The kinds not every member can open. When a file is given one of these, its
# older versions are given it too (document_service). Who may open each is
# decided in tenderos_api.redaction.DOCUMENT_RULES, which this package cannot
# import; tests/unit/test_document_kinds.py holds this list to that table.
CLOSED_KINDS: frozenset[str] = (
    frozenset(
        {
            DOC_TYPE_PRICING_WORKBOOK,
            DOC_TYPE_RESUME,
            DOC_TYPE_EMPLOYEE_MASTER,
        }
    )
    | MONEY_PAPER_KINDS
)


def opens_to_every_member(doc_type: str) -> bool:
    """Whether every member can open a file of this kind. False for a kind
    the code does not know: nobody can open one."""
    return doc_type in DOCUMENT_KINDS and doc_type not in CLOSED_KINDS


# The one file type the pricing reader opens (commercial/pricing_parser).
WORKBOOK_EXTENSION = ".xlsx"


def is_workbook_file(filename: str) -> bool:
    return filename.lower().endswith(WORKBOOK_EXTENSION)


def is_priced(doc_type: str, filename: str) -> bool:
    """Whether commercial validation prices this document (PR 57): its kind
    is the pricing workbook AND its file is one the pricing reader opens.
    Both, because the file-name guess calls any name holding a pricing word
    a workbook, a PDF included (ingestion/classify.py), and a person can
    correct a kind but not a file type."""
    return doc_type == DOC_TYPE_PRICING_WORKBOOK and is_workbook_file(filename)


def may_set_kind(doc_type: str, filename: str) -> bool:
    """Whether a person may give this file this kind: a settable kind, and
    the pricing workbook only for a file the pricing reader opens."""
    if doc_type not in BID_SETTABLE_KINDS:
        return False
    return doc_type != DOC_TYPE_PRICING_WORKBOOK or is_workbook_file(filename)


# Whether requirement extraction has read a bid's document (PR 54, decision
# 0150). One function, called by readiness (its "not read" blocker) and by
# the document reads, so the Documents screen and sign-off cannot disagree.
ExtractionState = Literal[
    "not_parsed",
    "not_a_requirement_source",
    "no_text",
    "read",
    "not_read",
    "partly_read",
]

# The states readiness's "not read by extraction" blocker holds a bid on.
EXTRACTION_STATES_BLOCKING: frozenset[str] = frozenset({"no_text", "not_read", "partly_read"})


def extraction_state(
    parse_status: str, doc_type: str, parsed_chunks: int, unread_chunks: int
) -> ExtractionState:
    """What requirement extraction has done with one bid document.

    `parsed_chunks` and `unread_chunks` are the document's entry in
    DocumentRepository.extraction_coverage_for_tender: the file's own
    chunks, and those no completed extraction has marked. The order of the
    checks is the rule:

    - not parsed comes first: nothing can be said about text that is not
      there yet, whatever the kind (readiness's "not parsed" blocker alone);
    - then the kind: a kind extraction never reads is never "not read",
      and since PR 57 that is every kind not on REQUIREMENT_SOURCES, a
      kind the code does not know included;
    - then the counts. No parsed chunks is its own state, not "read": a
      scan whose OCR found nothing looks exactly like an empty file.
    """
    if parse_status != "parsed":
        return "not_parsed"
    if doc_type not in REQUIREMENT_SOURCES:
        return "not_a_requirement_source"
    if parsed_chunks == 0:
        return "no_text"
    if unread_chunks == 0:
        return "read"
    if unread_chunks == parsed_chunks:
        return "not_read"
    return "partly_read"


# Who can read text a caller may not: the screen's wording, never a rule the
# screen works out from the kind.
RestrictedTo = Literal["pricing", "personal_details", "money_papers", "nobody"]
TextRule = Literal["full", "masked", "withheld"]


@dataclass(frozen=True)
class TextAccess:
    """What one caller may read of documents' text (PR 53, decision 0149).

    Built only by tenderos_api.redaction.reader_with from what the caller may
    do, and required by every read that serves a chunk's text, an evidence
    excerpt or a compliance answer, so no such read can be written without
    saying who is asking.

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
        pricing data whatever kind the document holds now: a person can
        change a workbook's kind (PR 57), and the note written while it was
        one is still about the bid's prices. Any other chunk follows its
        document's kind: the file's own text, or a library document's
        imported row.
        """
        if synthetic and on_bid:
            return ("full", None) if self.pricing_notes else ("withheld", "pricing")
        if doc_type in self.full:
            return "full", None
        if doc_type in self.masked:
            return "masked", None
        return "withheld", self.restricted.get(doc_type, "nobody")
