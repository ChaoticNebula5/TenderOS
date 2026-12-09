"""Which failure code a parse job's exception gets (PR 54, decision 0150;
moved here in PR 55).

The codes and the sentence a person reads for each are in
tenderos_backend.domain.ingestion_failures, which the API also imports to
serve the sentence. This mapping is only the parse job's: it is the one
place that catches these exceptions. Telling a password failure or an OCR
failure from any other needs pdfminer's and pytesseract's exception classes,
and importing those here keeps the API process from loading the PDF and OCR
libraries to look up a sentence (tests/unit/test_api_import_weight.py).

The code comes from the stage the job was in, then from the exception:

- "fetch": reading the file out of object storage. Whatever went wrong, the
  file itself is not at fault and processing it again can work.
- "read": opening the file and reading its text. A known cause gets its own
  code; anything else a reader raises on a file means that file could not
  be read as its type, so FILE_UNREADABLE is the default here and not
  INTERNAL_ERROR.
- "process": chunking, embedding, storing. Never the file's fault. One
  outcome is not a fault at all (PR 57b, D20): the reconcile found the
  document on a running requirement extraction's list and wrote nothing.
"""

import pytesseract
from pdfminer.pdfdocument import PDFEncryptionError, PDFPasswordIncorrect
from tenderos_backend.domain.ingestion_failures import (
    BEING_READ,
    FILE_PROTECTED,
    FILE_UNREADABLE,
    INTERNAL_ERROR,
    STORAGE_UNAVAILABLE,
    TEXT_RECOGNITION_FAILED,
    UNSUPPORTED_TYPE,
    ReparseWhileBeingReadError,
    Stage,
    UnsupportedDocumentTypeError,
)


def _is_password_failure(exc: BaseException) -> bool:
    """pdfplumber wraps whatever pdfminer raised while opening the file
    (PdfminerException(original)), so the cause is looked for one level
    down as well."""
    candidates = [exc, *(arg for arg in exc.args if isinstance(arg, BaseException))]
    return any(isinstance(c, PDFPasswordIncorrect | PDFEncryptionError) for c in candidates)


def failure_code(stage: Stage, exc: BaseException) -> str:
    """The code for an exception the parse job caught while in `stage`."""
    if stage == "fetch":
        return STORAGE_UNAVAILABLE
    if stage == "read":
        if isinstance(exc, UnsupportedDocumentTypeError):
            return UNSUPPORTED_TYPE
        if _is_password_failure(exc):
            return FILE_PROTECTED
        if isinstance(exc, pytesseract.TesseractError | pytesseract.TesseractNotFoundError):
            return TEXT_RECOGNITION_FAILED
        return FILE_UNREADABLE
    if isinstance(exc, ReparseWhileBeingReadError):
        return BEING_READ
    return INTERNAL_ERROR
