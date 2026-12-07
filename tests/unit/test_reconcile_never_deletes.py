"""PR 57b: the reconcile never deletes a chunk.

Every table that names a chunk by id keeps naming it only if no re-parse
ever removes the row. The reconcile (the ingestion job's _persist_chunks)
retires a chunk the new parse no longer produces. This reads its source and
the source of every DocumentRepository method it calls, and fails if any of
them deletes: a delete there would be refused by migration 060's foreign
keys, failing the parse for ever, or would silently take what points at the
chunk with it.

DocumentRepository.delete_chunks, the delete the reconcile used before, is
gone; a test below holds that too.
"""

import ast
import inspect
import textwrap

from tenderos_backend.db.repositories.documents import DocumentRepository
from tenderos_worker.jobs import ingestion as ingestion_job

DELETE_MARKERS = ("delete(", ".delete", "DELETE", "truncate", "TRUNCATE")


def _called_repository_methods(function) -> set[str]:
    """The names called as uow.documents.<name>(...) in the function."""
    tree = ast.parse(textwrap.dedent(inspect.getsource(function)))
    names = set()
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Attribute)
            and isinstance(node.value, ast.Attribute)
            and node.value.attr == "documents"
        ):
            names.add(node.attr)
    return names


def _code_without_docstrings(function) -> str:
    """The function's code, its docstrings and comments left out, so a
    sentence that says "never deleted" is not read as a delete."""
    tree = ast.parse(textwrap.dedent(inspect.getsource(function)))
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
            and node.body
            and isinstance(node.body[0], ast.Expr)
            and isinstance(node.body[0].value, ast.Constant)
        ):
            node.body = node.body[1:] or [ast.Pass()]
    return ast.unparse(tree)


def test_the_reconcile_and_the_repository_methods_it_calls_never_delete():
    reconcile = ingestion_job._persist_chunks
    called = _called_repository_methods(reconcile)
    # The reconcile's own writes, so a rename here cannot make this vacuous.
    assert {
        "list_chunks_for_document",
        "park_parsed_chunks",
        "revise_chunk",
        "retire_chunks",
        "create_chunk",
        "number_chunks",
    } <= called
    for function in [reconcile, *(getattr(DocumentRepository, name) for name in sorted(called))]:
        code = _code_without_docstrings(function)
        for marker in DELETE_MARKERS:
            assert marker not in code, f"{function.__qualname__} holds {marker!r}"


def test_the_repository_has_no_method_that_deletes_chunks():
    assert not hasattr(DocumentRepository, "delete_chunks")
    for name, member in inspect.getmembers(DocumentRepository, inspect.iscoroutinefunction):
        code = _code_without_docstrings(member)
        assert "delete(DocumentChunk" not in code, name
        assert "self._session.delete(" not in code, name
