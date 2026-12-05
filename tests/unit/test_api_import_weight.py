"""PR 55: the API process does not load the PDF and OCR libraries.

The API's document schema imports domain/ingestion_failures.py to serve the
sentence for a stored failure code. Until PR 55 that module imported
pytesseract and pdfminer at the top (to tell a password or OCR failure from
another), so every API process loaded both to look up a sentence. The
mapping that needs them is now the worker's.

Each import runs in a child interpreter: this test process has both
libraries loaded already (other tests import the parsers), so sys.modules
here says nothing about what one import pulls in.
"""

import json
import subprocess
import sys

import pytest

HEAVY = ("pdfminer", "pdfplumber", "pytesseract")

_PROBE = """
import importlib, json, sys
importlib.import_module(sys.argv[1])
heavy = sys.argv[2].split(",")
print(json.dumps(sorted({name.split(".")[0] for name in sys.modules} & set(heavy))))
"""


def _loaded_by(module: str) -> list[str]:
    result = subprocess.run(
        [sys.executable, "-c", _PROBE, module, ",".join(HEAVY)],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(result.stdout.strip().splitlines()[-1])


@pytest.mark.parametrize(
    "module",
    [
        # What the task named: the schema that serves the sentence.
        "tenderos_api.schemas.documents",
        # The module it reads the sentence from.
        "tenderos_backend.domain.ingestion_failures",
        # The whole app: measured clean when the mapping moved, pinned so
        # another route's import cannot bring the libraries back unseen.
        "tenderos_api.main",
    ],
)
def test_the_api_side_loads_no_pdf_or_ocr_library(module):
    assert _loaded_by(module) == []


def test_the_probe_sees_the_libraries_when_they_are_loaded():
    # The worker's mapping does import them; if the probe could not see
    # that, the test above would pass for the wrong reason.
    loaded = _loaded_by("tenderos_worker.jobs.ingestion_failure_mapping")
    assert "pdfminer" in loaded and "pytesseract" in loaded
