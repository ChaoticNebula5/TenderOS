"""PR 57: which kinds of document requirement extraction reads, as a
positive list (core/document_kinds.REQUIREMENT_SOURCES).

Before PR 57 the rule was "every kind but the pricing workbook". A person
can now give a bid's document any settable kind, so "every kind but one"
would read a resume as tender text. The list is written out here by hand:
a change to it, or a kind added to DOCUMENT_KINDS, fails until somebody
decides which side the kind is on.

The one thing the positive list must not do is stop reading a file that is
read today. So the classifier's whole range is read from its own tables and
held against the list.
"""

import pytest
from tenderos_backend.core.document_kinds import (
    BID_SETTABLE_KINDS,
    DOCUMENT_KINDS,
    NOT_REQUIREMENT_SOURCES,
    REQUIREMENT_SOURCES,
    is_priced,
    may_set_kind,
)
from tenderos_backend.ingestion import classify

SOURCES = {"rfp", "amendment", "clarification", "annexure", "unclassified"}
NOT_SOURCES = {
    "pricing_workbook",
    "resume",
    "certification_documents",
    "employee_master",
    "capability_statement",
    "bidder_document",
    # The company's own papers: in its library, never on a bid.
    "company_registration",
    "company_certificate",
    "company_policy",
    "completion_certificate",
    "audited_accounts",
    "turnover_certificate",
    "bank_guarantee",
    "tax_paper",
    "company_unsorted",
}
SETTABLE = {
    "rfp",
    "amendment",
    "clarification",
    "annexure",
    "unclassified",
    "pricing_workbook",
    "resume",
    "certification_documents",
    "employee_master",
    "bidder_document",
}


def _classifier_range() -> set[str]:
    """Every kind classify_document can return, read from its tables and
    its fallback, not written out here."""
    kinds = {kind for _pattern, kind in classify._KEYWORD_TYPES}
    kinds |= set(classify._EXTENSION_DEFAULTS.values())
    kinds.add(classify.classify_document("a-name-with-no-extension", None))
    return kinds


def test_the_sources_are_these_five():
    assert set(REQUIREMENT_SOURCES) == SOURCES
    # The two a narrower list would most easily drop: a file whose name says
    # nothing, and the client's answers to questions.
    assert {"unclassified", "clarification"} <= REQUIREMENT_SOURCES


def test_every_known_kind_is_on_exactly_one_side():
    assert set(NOT_REQUIREMENT_SOURCES) == NOT_SOURCES
    assert SOURCES | NOT_SOURCES == set(DOCUMENT_KINDS), (
        "a kind was added to DOCUMENT_KINDS: decide whether extraction reads it"
    )
    assert not SOURCES & NOT_SOURCES


def test_every_kind_the_classifier_gives_is_read_but_the_workbook():
    """No upload that was read before the positive list stops being read:
    the classifier's range, less the pricing workbook (skipped since PR
    47b), is inside the list."""
    classified = _classifier_range()
    assert classified == SOURCES | {"pricing_workbook"}, "the classifier's range changed"
    assert classified - {"pricing_workbook"} <= REQUIREMENT_SOURCES


def test_the_one_exception_is_a_pricing_word_in_a_name_that_is_not_a_workbook():
    """The keyword is checked before the extension, so a PDF named for a
    bill of quantities is called a pricing workbook: not read for
    requirements (as before PR 57), and not priced either, because the
    pricing reader opens only .xlsx. Recorded in KNOWN_LIMITATIONS; a person
    corrects the kind."""
    for name in ("BOQ-final.pdf", "rate schedule.docx"):
        kind = classify.classify_document(name, None)
        assert kind == "pricing_workbook"
        assert kind not in REQUIREMENT_SOURCES
        assert not is_priced(kind, name)


def test_the_kinds_a_person_may_set():
    assert set(BID_SETTABLE_KINDS) == SETTABLE
    # The library's import and the company's own papers are not a bid
    # document's kinds.
    assert set(DOCUMENT_KINDS) - set(BID_SETTABLE_KINDS) == {
        "capability_statement",
        "company_registration",
        "company_certificate",
        "company_policy",
        "completion_certificate",
        "audited_accounts",
        "turnover_certificate",
        "bank_guarantee",
        "tax_paper",
        "company_unsorted",
    }


@pytest.mark.parametrize("kind", sorted(SETTABLE - {"pricing_workbook"}))
@pytest.mark.parametrize("name", ["tender.pdf", "annex.docx", "sheet.xlsx", "list.csv", "noext"])
def test_any_settable_kind_but_the_workbook_fits_any_file(kind, name):
    assert may_set_kind(kind, name)
    assert not is_priced(kind, name), "only a pricing workbook is priced"


@pytest.mark.parametrize(
    ("name", "fits"),
    [
        ("prices.xlsx", True),
        ("PRICES.XLSX", True),
        ("prices.xls", False),
        ("prices.pdf", False),
        ("prices.xlsx.pdf", False),
        ("xlsx", False),
    ],
)
def test_the_pricing_workbook_fits_only_a_file_the_pricing_reader_opens(name, fits):
    assert may_set_kind("pricing_workbook", name) is fits
    assert is_priced("pricing_workbook", name) is fits


@pytest.mark.parametrize("kind", ["capability_statement", "site_photographs", "", "RFP"])
def test_a_kind_that_is_not_settable_fits_no_file(kind):
    assert not may_set_kind(kind, "tender.pdf")
    assert not may_set_kind(kind, "sheet.xlsx")
