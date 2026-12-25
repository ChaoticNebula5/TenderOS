"""Why a document's parse failed: a closed set of codes, each with the fixed
sentence the Documents screen shows (PR 54, decision 0150). The pattern is
domain/import_failures.py's, for resume imports.

Only the code is stored (document_ingestion_runs.error_code, held to this
set by a check constraint); the API looks the sentence up. The sentence is
never the exception's own text: a database error's message quotes its
statement and parameters, and a parser's can quote the file. The class name
stays in the worker's log line (jobs/ingestion.py logs the traceback).

Read by the API's document schema, which serves the sentence, and by the
parse job, which maps its exception to a code. That mapping is the
worker's (tenderos_worker.jobs.ingestion_failure_mapping, PR 55): it needs
pdfminer's and pytesseract's exception classes, and this module imports
neither, so the API process does not load the PDF and OCR libraries to look
up a sentence (tests/unit/test_api_import_weight.py). Keep it that way: no
third-party import here.
"""

from typing import Literal

from tenderos_backend.db.models.document import INGESTION_FAILURE_CODES

# PR 57b (D20): not a failure of the file. The document was on a running
# requirement extraction's list when its re-parse came to write, so the
# re-parse wrote nothing: the extraction, and a retry of it, must read the
# chunks it began with. The document keeps its chunks and its parse status
# stays "parsed", so nothing shows it as failed; this code is on the run
# only, for the record and the log.
BEING_READ = "BEING_READ"
FILE_PROTECTED = "FILE_PROTECTED"
FILE_UNREADABLE = "FILE_UNREADABLE"
INTERNAL_ERROR = "INTERNAL_ERROR"
STORAGE_UNAVAILABLE = "STORAGE_UNAVAILABLE"
TEXT_RECOGNITION_FAILED = "TEXT_RECOGNITION_FAILED"
UNSUPPORTED_TYPE = "UNSUPPORTED_TYPE"

MESSAGES: dict[str, str] = {
    BEING_READ: (
        "This file was being read by a requirement extraction, so it was not processed "
        "again. Process it again once the run has moved on."
    ),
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

# The same seven the check constraint allows (the model's tuple, which
# migration 060 copies; 057 copied the first six); tests/unit/
# test_ingestion_failures.py compares them.
CODES: frozenset[str] = frozenset(INGESTION_FAILURE_CODES)

Stage = Literal["fetch", "read", "process"]


class ReparseWhileBeingReadError(RuntimeError):
    """PR 57b (D20): raised by the parse job's reconcile when, under the
    bid's requirement-set lock, it finds its document on a running
    requirement extraction's list. Nothing was written; the job ends the
    run with BEING_READ and puts the document back to "parsed"."""


class UnsupportedDocumentTypeError(ValueError):
    """The parse job has no reader for this file's extension. Upload accepts
    .csv for the employee master only, whose import never reaches the parse
    job; a .csv that does reach it (one uploaded to a bid before the upload
    routes refused it) ends here."""


def message_for(code: str | None) -> str | None:
    """The sentence for a stored code, None for none. A code this module
    does not know (the check constraint allows none) gets the internal-error
    sentence, so a failure never shows without a reason."""
    if code is None:
        return None
    return MESSAGES.get(code, MESSAGES[INTERNAL_ERROR])
