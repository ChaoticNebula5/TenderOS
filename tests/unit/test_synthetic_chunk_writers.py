"""PR 53 (decision 0149): every writer of a synthetic chunk has a rule for
who reads its text.

A synthetic chunk is text the system wrote onto a document, not the file's
own. The rule for one (TextAccess.rule_for) goes by where it sits:
- on a bid's document it is a resolved pricing finding's note and needs
  view_pricing, whatever kind the document has;
- on a library document it follows the document's kind.

That is right only while the writers below are the only ones: "a synthetic
chunk on a bid's document is a pricing note" is a fact about
commercial_service, not about the schema. So the callers of
create_synthetic_chunk are read from the source, and a third one fails here
until it is added to WRITERS with what its text holds and the rule it
follows (and, if it writes onto a bid's document something that is not
pricing data, until rule_for is changed first).
"""

import ast
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
SOURCE_ROOTS = [
    REPO_ROOT / "packages/tenderos_backend/src",
    REPO_ROOT / "apps/api/src",
    REPO_ROOT / "apps/worker/src",
]

# (file, function) -> the document it writes onto, what the text holds, the rule.
WRITERS = {
    (
        "tenderos_backend/domain/services/commercial_service.py",
        "_materialize_one_pricing_evidence_link",
    ): (
        "the priced workbook, a bid's document; "
        "a resolved pricing finding's note, which can carry amounts; "
        "view_pricing, whatever the document's kind"
    ),
    (
        "tenderos_backend/domain/services/knowledge_service.py",
        "_create_certificate_from_row",
    ): (
        "the certificates sheet, a library document; "
        "one sentence: name, issuer, valid from and to, no holder and no contact; "
        "follows its document's kind (certification_documents: every member's)"
    ),
}

_DEFINITION = ("tenderos_backend/domain/services/document_service.py", "create_synthetic_chunk")


def _callers() -> set[tuple[str, str | None]]:
    found: set[tuple[str, str | None]] = set()
    for root in SOURCE_ROOTS:
        for path in root.rglob("*.py"):
            if "migrations" in path.parts:
                continue
            rel = path.relative_to(root).as_posix()
            _walk(ast.parse(path.read_text(encoding="utf-8")), rel, None, found)
    return found


def _walk(node: ast.AST, rel: str, function: str | None, found: set) -> None:
    for child in ast.iter_child_nodes(node):
        if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
            _walk(child, rel, child.name, found)
            continue
        if isinstance(child, ast.Call):
            callee = child.func
            name = (
                callee.attr
                if isinstance(callee, ast.Attribute)
                else callee.id
                if isinstance(callee, ast.Name)
                else None
            )
            if name == "create_synthetic_chunk":
                found.add((rel, function))
        _walk(child, rel, function, found)


def test_every_writer_of_a_synthetic_chunk_has_a_rule():
    assert _callers() == set(WRITERS), (
        "a caller of create_synthetic_chunk is not in WRITERS (or one listed is gone): "
        "say what its text holds and which rule it follows before it ships"
    )


def test_the_guard_reads_the_real_function():
    """Not passing on a renamed function: the definition it looks for
    callers of exists, under that name, where the guard expects it."""
    path = SOURCE_ROOTS[0] / _DEFINITION[0]
    names = {
        node.name
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.AsyncFunctionDef)
    }
    assert _DEFINITION[1] in names
