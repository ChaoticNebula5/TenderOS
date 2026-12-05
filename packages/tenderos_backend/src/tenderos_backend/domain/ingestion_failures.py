"""Why a document's parse failed: a closed set of codes, each with the fixed
sentence the Documents screen shows (PR 54, decision 0150). The pattern is
domain/import_failures.py's, for resume imports.

Only the code is stored (document_ingestion_runs.error_code, held to this
set by a check constraint); the API looks the sentence up. The sentence is
never the exception's own text: a database error's message quotes its
statement and parameters, and a parser's can quote the file. The class name
stays in the worker's log line (jobs/ingestion.py logs the traceback).

The code comes from the stage the job was in, then from the exception:

- "fetch": reading the file out of object storage. Whatever went wrong, the
  file itself is not at fault and processing it again can work.
- "read": opening the file and reading its text. A known cause gets its own
  code; anything else a reader raises on a file means that file could not
  be read as its type, so FILE_UNREADABLE is the default here and not
  INTERNAL_ERROR.
- "process": chunking, embedding, storing. Never the file's fault.

Read by the parse job, which maps its exception, and by the API's document
schema, which serves the sentence.
"""

from typing import Literal

import pytesseract
from pdfminer.pdfdocument import PDFEncryptionError, PDFPasswordIncorrect

from tenderos_backend.db.models.document import INGESTION_FAILURE_CODES

FILE_PROTECTED = "FILE_PROTECTED"
FILE_UNREADABLE = "FILE_UNREADABLE"
INTERNAL_ERROR = "INTERNAL_ERROR"
STORAGE_UNAVAILABLE = "STORAGE_UNAVAILABLE"
TEXT_RECOGNITION_FAILED = "TEXT_RECOGNITION_FAILED"
UNSUPPORTED_TYPE = "UNSUPPORTED_TYPE"

MESSAGES: dict[str, str] = {
    FILE_PROTECTED: "The file is password-protected. Upload a copy without a password.",
    FILE_UNREADABLE: ("The file could not be opened. It may be damaged. Upload a different copy."),
    INTERNAL_ERROR: (
        "Processing failed with an internal error. Process the document again; if it fails "
        "again, an administrator can find the cause in the worker's log."
    ),
    STORAGE_UNAVAILABLE: "The file could not be fetched. Process the document again.",
    TEXT_RECOGNITION_FAILED: (
        "The scanned pages could not be read. Process the document again, or upload a text PDF."
    ),
    UNSUPPORTED_TYPE: ("TenderOS cannot read this type of file. Upload it as PDF, Word or Excel."),
}

# The same six the check constraint allows (the model's tuple, which
# migration 057 copies); tests/unit/test_ingestion_failures.py compares all
# three.
CODES: frozenset[str] = frozenset(INGESTION_FAILURE_CODES)

Stage = Literal["fetch", "read", "process"]


class UnsupportedDocumentTypeError(ValueError):
    """The parse job has no reader for this file's extension. Upload accepts
    .csv for the library's imports, which never reach the parse job; a .csv
    that does reach it ends here."""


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
    return INTERNAL_ERROR


def message_for(code: str | None) -> str | None:
    """The sentence for a stored code, None for none. A code this module
    does not know (the check constraint allows none) gets the internal-error
    sentence, so a failure never shows without a reason."""
    if code is None:
        return None
    return MESSAGES.get(code, MESSAGES[INTERNAL_ERROR])
