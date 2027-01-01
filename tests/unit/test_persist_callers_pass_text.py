"""PR 56 (D6, check 3): every caller of persist_compliance_decision outside
the tests passes evaluated_text, the wording the model was given.

persist_compliance_decision stores that wording's hash on every write and
null when it is given none (compliance_service.py), so the entry always says
which wording its answer is for. A caller that leaves the text out would
write an answer that reads as "not analysed for the current wording" for
ever, and nothing at run time would say so. This test reads the source
instead: each call under packages/, apps/ and scripts/ must name the
keyword.

Migration 069: the same for documents_read, the documents the model was
given a page of. A caller that leaves them out would store a sentence with
nothing to say it was written from the company's accounts, and every member
would read it.

Tests call it directly without either on purpose (a decision written by hand
compares nothing and read nothing), so tests/ is not read.
"""

import ast
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
ROOTS = ("packages", "apps", "scripts")
SKIPPED_PARTS = {".venv", "node_modules", "__pycache__"}
FUNCTION = "persist_compliance_decision"

# The call sites when this was written: the evaluation's write and its one
# retry (change A), and the injection measurement script. A positive
# control: if the walk below finds fewer, it is not reading what it should.
KNOWN_SITES = {
    "packages/tenderos_backend/src/tenderos_backend/domain/services/compliance_service.py": 2,
    "scripts/verify_prompt_injection_resistance.py": 1,
}


def _calls() -> list[tuple[str, int, set[str]]]:
    """(file, line, keyword names) for every call of the function."""
    found = []
    for root in ROOTS:
        for path in sorted((REPO_ROOT / root).rglob("*.py")):
            if SKIPPED_PARTS & set(path.parts):
                continue
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
            for node in ast.walk(tree):
                if not isinstance(node, ast.Call):
                    continue
                func = node.func
                name = func.id if isinstance(func, ast.Name) else getattr(func, "attr", None)
                if name != FUNCTION:
                    continue
                relative = path.relative_to(REPO_ROOT).as_posix()
                found.append((relative, node.lineno, {k.arg for k in node.keywords if k.arg}))
    return found


def test_the_walk_finds_the_known_call_sites():
    per_file: dict[str, int] = {}
    for file, _line, _keywords in _calls():
        per_file[file] = per_file.get(file, 0) + 1
    for file, count in KNOWN_SITES.items():
        assert per_file.get(file, 0) >= count, f"{file}: expected at least {count} call(s)"


def test_every_call_outside_the_tests_passes_the_wording_it_evaluated():
    missing = [
        f"{file}:{line}" for file, line, keywords in _calls() if "evaluated_text" not in keywords
    ]
    assert missing == [], (
        "persist_compliance_decision called without evaluated_text (the entry would not "
        f"record which wording its answer is for): {missing}"
    )


def test_every_call_outside_the_tests_passes_the_documents_the_model_read():
    missing = [
        f"{file}:{line}" for file, line, keywords in _calls() if "documents_read" not in keywords
    ]
    assert missing == [], (
        "persist_compliance_decision called without documents_read (the sentence would be "
        f"open to every member, whatever it was written from): {missing}"
    )
