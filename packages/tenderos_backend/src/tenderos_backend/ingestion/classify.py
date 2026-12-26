import re

from tenderos_backend.core.document_kinds import DOC_TYPE_PRICING_WORKBOOK

# Filename-keyword heuristic, checked before the extension default - a
# ".pdf" named "Addendum-3.pdf" should classify as an amendment, not fall
# through to the generic PDF default. No locked doc_type enum exists (Part C
# leaves documents.doc_type as free TEXT), so these values are a reasonable
# starting vocabulary, not a spec-mandated list.
_KEYWORD_TYPES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"addendum|amendment", re.IGNORECASE), "amendment"),
    (
        re.compile(r"boq|bill.?of.?quantities|pricing|rate.?schedule", re.IGNORECASE),
        DOC_TYPE_PRICING_WORKBOOK,
    ),
    (re.compile(r"clarification|q.?&.?a", re.IGNORECASE), "clarification"),
    (re.compile(r"annex|appendix", re.IGNORECASE), "annexure"),
    (re.compile(r"\brfp\b|request.?for.?proposal|tender.?notice", re.IGNORECASE), "rfp"),
]

# A corrigendum changes the tender, as an addendum does: it is an amendment.
# Only as a .pdf or a .docx. A "Corrigendum_2_BOQ.xlsx" is the price workbook
# issued again, and has to stay one: TenderOS prices from it and takes no
# requirements from it. Checked before the table, as "addendum" is first in it.
_CORRIGENDUM = re.compile(r"corrigend(?:um|a)", re.IGNORECASE)
_CORRIGENDUM_EXTENSIONS = frozenset({".pdf", ".docx"})

_EXTENSION_DEFAULTS = {
    ".pdf": "rfp",
    ".docx": "annexure",
    ".xlsx": DOC_TYPE_PRICING_WORKBOOK,
}


def classify_document(filename: str, mime_type: str | None) -> str:
    extension = _extension_of(filename)
    if extension in _CORRIGENDUM_EXTENSIONS and _CORRIGENDUM.search(filename):
        return "amendment"
    for pattern, doc_type in _KEYWORD_TYPES:
        if pattern.search(filename):
            return doc_type
    return _EXTENSION_DEFAULTS.get(extension, "unclassified")


def _extension_of(filename: str) -> str:
    dot_index = filename.rfind(".")
    return filename[dot_index:].lower() if dot_index != -1 else ""
