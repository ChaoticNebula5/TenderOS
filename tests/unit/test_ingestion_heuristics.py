"""OCR-trigger and document-classification heuristics - pure functions, no
DB, no model load."""

from tenderos_backend.core.document_kinds import NOT_REQUIREMENT_SOURCES
from tenderos_backend.ingestion.classify import classify_document
from tenderos_backend.ingestion.ocr import LOW_TEXT_CHAR_THRESHOLD, page_needs_ocr


def test_page_with_plenty_of_native_text_skips_ocr():
    text = "x" * (LOW_TEXT_CHAR_THRESHOLD + 1)
    assert page_needs_ocr(text, has_embedded_image=False) is False
    # Even with an image present - a text page that also contains a logo or
    # diagram must not pay for OCR it does not need.
    assert page_needs_ocr(text, has_embedded_image=True) is False


def test_low_text_page_with_image_triggers_ocr():
    assert page_needs_ocr("", has_embedded_image=True) is True
    assert page_needs_ocr("Figure 1", has_embedded_image=True) is True


def test_blank_page_without_image_does_not_trigger_ocr():
    """B4's smoke test wants OCR only where a page has little text. A blank
    separator page is also low-text, but OCR cannot recover text that was
    never there, so running it would be pure waste."""
    assert page_needs_ocr("", has_embedded_image=False) is False
    assert page_needs_ocr("   \n\t  ", has_embedded_image=False) is False


def test_whitespace_only_extraction_counts_as_low_text():
    """A scanned page whose text layer holds only whitespace artifacts still
    has zero real characters - measuring the unstripped length would let it
    clear the threshold and silently skip OCR, losing the whole page."""
    whitespace = " \n\t" * 500
    assert len(whitespace) > LOW_TEXT_CHAR_THRESHOLD
    assert page_needs_ocr(whitespace, has_embedded_image=True) is True


def test_threshold_boundary_is_inclusive():
    at_threshold = "x" * LOW_TEXT_CHAR_THRESHOLD
    just_under = "x" * (LOW_TEXT_CHAR_THRESHOLD - 1)
    assert page_needs_ocr(at_threshold, has_embedded_image=True) is False
    assert page_needs_ocr(just_under, has_embedded_image=True) is True


def test_classify_prefers_filename_keywords_over_extension():
    """A PDF named "Addendum-3.pdf" is an amendment, not a generic RFP - the
    keyword pass must win over the extension default."""
    assert classify_document("Addendum-3.pdf", "application/pdf") == "amendment"
    assert classify_document("Corrigendum.pdf", "application/pdf") == "amendment"
    assert classify_document("BOQ-final.pdf", "application/pdf") == "pricing_workbook"
    assert classify_document("Annexure-C.pdf", "application/pdf") == "annexure"


def test_a_corrigendum_is_an_amendment_as_a_document_and_a_workbook_as_a_sheet():
    """A corrigendum changes the tender, as an addendum does. Only a .pdf or
    a .docx: a price workbook issued again is named one too, and it has to
    stay a price workbook, which requirements are not taken from."""
    for name in (
        "Corrigendum_1.docx",
        "corrigenda.pdf",
        "Corrigenda 1 to 3.docx",
        "CORRIGENDUM-2.PDF",
        # As "Addendum to Annexure C.pdf" does: the change comes first.
        "Corrigendum to Annexure C.pdf",
    ):
        assert classify_document(name, None) == "amendment", name
    assert classify_document("Corrigendum_2_BOQ.xlsx", None) == "pricing_workbook"
    assert classify_document("Corrigendum_2.xlsx", None) == "pricing_workbook"
    # The defaults for a name that says nothing are as they were.
    assert classify_document("Corrigendum.txt", None) == "unclassified"


def test_classify_falls_back_to_extension():
    assert classify_document("untitled.pdf", "application/pdf") == "rfp"
    assert classify_document("untitled.docx", None) == "annexure"
    assert classify_document("untitled.xlsx", None) == "pricing_workbook"


def test_classify_unknown_extension():
    assert classify_document("notes.txt", "text/plain") == "unclassified"
    assert classify_document("noextension", None) == "unclassified"


def test_classify_is_case_insensitive():
    assert classify_document("AMENDMENT-1.PDF", "application/pdf") == "amendment"
    assert classify_document("pricing.XLSX", None) == "pricing_workbook"


def test_the_classifiers_workbook_kinds_are_the_ones_extraction_skips():
    # PR 47b: extraction's query filters on NOT_REQUIREMENT_SOURCES, and the
    # classifier is what gives a bid document its kind. Pinned together, so a
    # renamed kind on either side cannot let a price sheet back into
    # extraction, or drop a tender document out of it.
    assert classify_document("pricing_schedule_1.xlsx", None) in NOT_REQUIREMENT_SOURCES
    assert classify_document("BOQ-final.pdf", "application/pdf") in NOT_REQUIREMENT_SOURCES
    assert classify_document("untitled.xlsx", None) in NOT_REQUIREMENT_SOURCES
    for tender_document in ("rfp.pdf", "Addendum-3.pdf", "Annexure-C.docx", "Q&A.pdf", "notes.txt"):
        assert classify_document(tender_document, None) not in NOT_REQUIREMENT_SOURCES
