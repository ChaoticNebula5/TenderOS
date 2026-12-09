"""PR 54 (decision 0150): why a parse failed is one of seven fixed codes
(six until PR 57b added BEING_READ), each with one fixed sentence (domain/ingestion_failures.py; the mapping from an
exception to a code is the worker's, jobs/ingestion_failure_mapping.py).

- The codes are written in places that cannot import each other's list
  safely (the model, migrations 057 and 060, the messages). The model, 060
  and the messages name the same seven; 057, which is history, the first
  six.
- The code comes from the stage the job was in, then the exception. Each
  mapping is a row below, written by hand.
- No sentence is built from the exception: a sentence is the same whatever
  the exception said.
"""

import importlib.util
import zipfile
from pathlib import Path

import pytesseract
import pytest
from pdfminer.pdfdocument import PDFEncryptionError, PDFPasswordIncorrect
from pdfplumber.utils.exceptions import PdfminerException
from sqlalchemy.exc import IntegrityError
from tenderos_backend.db.models.document import INGESTION_FAILURE_CODES
from tenderos_backend.domain import ingestion_failures
from tenderos_backend.domain.ingestion_failures import (
    CODES,
    MESSAGES,
    ReparseWhileBeingReadError,
    UnsupportedDocumentTypeError,
    message_for,
)

# PR 55: the mapping from an exception to a code is the worker's; the codes
# and sentences stay in the domain module the API reads.
from tenderos_worker.jobs.ingestion_failure_mapping import failure_code

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
VERSIONS = REPO_ROOT / "packages/tenderos_backend/src/tenderos_backend/db/migrations/versions"

# Written by hand, sorted.
THE_SEVEN = (
    "BEING_READ",
    "FILE_PROTECTED",
    "FILE_UNREADABLE",
    "INTERNAL_ERROR",
    "STORAGE_UNAVAILABLE",
    "TEXT_RECOGNITION_FAILED",
    "UNSUPPORTED_TYPE",
)


def _migration(file_name: str):
    spec = importlib.util.spec_from_file_location(file_name[:-3], VERSIONS / file_name)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_model_the_migration_and_the_messages_name_the_same_seven():
    assert INGESTION_FAILURE_CODES == THE_SEVEN
    assert _migration("060_document_versions.py")._FAILURE_CODES == THE_SEVEN
    assert sorted(MESSAGES) == list(THE_SEVEN)
    assert frozenset(THE_SEVEN) == CODES
    # Each constant is its own name, so a typo in one cannot pass.
    for code in THE_SEVEN:
        assert getattr(ingestion_failures, code) == code


def test_the_earlier_migrations_copy_is_the_first_six_and_060_restores_it():
    """057 is history: it allowed the six that existed then, and 060's
    downgrade gives the check back exactly those."""
    six = tuple(code for code in THE_SEVEN if code != "BEING_READ")
    assert _migration("057_document_files.py")._FAILURE_CODES == six
    assert _migration("060_document_versions.py")._FAILURE_CODES_BEFORE == six


_INTEGRITY = IntegrityError("DELETE FROM document_chunks", {"id": "secret"}, Exception("fk"))

# (stage, exception) -> code
MAPPINGS = [
    # fetch: storage is at fault whatever was raised.
    (("fetch", ConnectionError("s3 down")), "STORAGE_UNAVAILABLE"),
    (("fetch", ValueError("anything")), "STORAGE_UNAVAILABLE"),
    (("fetch", zipfile.BadZipFile("not a zip")), "STORAGE_UNAVAILABLE"),
    # read: a known cause has its own code.
    (
        ("read", UnsupportedDocumentTypeError("Unsupported document extension: a.csv")),
        "UNSUPPORTED_TYPE",
    ),
    (("read", PDFPasswordIncorrect()), "FILE_PROTECTED"),
    (("read", PDFEncryptionError("unknown algorithm")), "FILE_PROTECTED"),
    # pdfplumber wraps what pdfminer raised.
    (("read", PdfminerException(PDFPasswordIncorrect())), "FILE_PROTECTED"),
    (("read", pytesseract.TesseractError(1, "tesseract failed")), "TEXT_RECOGNITION_FAILED"),
    (("read", pytesseract.TesseractNotFoundError()), "TEXT_RECOGNITION_FAILED"),
    # read: anything else a reader raises means the file could not be read.
    (("read", zipfile.BadZipFile("File is not a zip file")), "FILE_UNREADABLE"),
    (("read", ValueError("bad xref")), "FILE_UNREADABLE"),
    (("read", KeyError("word/document.xml")), "FILE_UNREADABLE"),
    (("read", PdfminerException(ValueError("no /Root"))), "FILE_UNREADABLE"),
    # process: never the file's fault, whatever the exception looks like.
    (("process", _INTEGRITY), "INTERNAL_ERROR"),
    (("process", zipfile.BadZipFile("x")), "INTERNAL_ERROR"),
    (("process", UnsupportedDocumentTypeError("x")), "INTERNAL_ERROR"),
    (("process", PDFPasswordIncorrect()), "INTERNAL_ERROR"),
    (("process", RuntimeError("embedding model")), "INTERNAL_ERROR"),
    # PR 57b (D20): the reconcile found its document being read and wrote
    # nothing. Only the reconcile raises it, in "process".
    (("process", ReparseWhileBeingReadError()), "BEING_READ"),
]


@pytest.mark.parametrize(("case", "code"), MAPPINGS)
def test_the_code_for_a_stage_and_an_exception(case, code):
    stage, exc = case
    assert failure_code(stage, exc) == code


def test_every_code_is_reached_by_some_mapping():
    assert {code for _, code in MAPPINGS} == set(THE_SEVEN)


def test_an_unsupported_type_is_still_a_value_error():
    # Code that caught ValueError from the old reader keeps working.
    assert issubclass(UnsupportedDocumentTypeError, ValueError)


def test_a_sentence_never_carries_the_exceptions_text():
    # The sentence is looked up by the code alone, so the same code gives
    # the same sentence for two different exceptions; nothing of either
    # exception's text is in it.
    first = message_for(failure_code("process", _INTEGRITY))
    second = message_for(failure_code("process", RuntimeError("ZXLEAK")))
    assert first == second == MESSAGES["INTERNAL_ERROR"]
    for sentence in MESSAGES.values():
        assert "DELETE" not in sentence and "ZXLEAK" not in sentence
        assert "{" not in sentence and "%" not in sentence, "a sentence is not a template"
        assert sentence.endswith("."), sentence


def test_no_code_has_no_sentence_and_an_unknown_one_has_the_internal_one():
    assert message_for(None) is None
    for code in THE_SEVEN:
        assert message_for(code) == MESSAGES[code]
    assert message_for("IntegrityError") == MESSAGES["INTERNAL_ERROR"]
