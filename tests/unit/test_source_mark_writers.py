"""PR 57: who may write a requirement's source mark, read from the source.

The rule (domain/requirement_source.py) is safe only while every automatic
writer goes through one door:

- `settle` is called from requirement_service.settle_source_marks and
  nowhere else;
- RequirementRepository.set_source_marks, the one statement that writes the
  two columns for an automatic writer, is called from settle_source_marks
  and nowhere else;
- the two columns are written nowhere else, except a person's clear in
  patch_requirement (a confirm, an edit or a set aside), which is
  unconditional and so does not call `settle`.

A writer added later that sets or clears the mark by itself (clearing on its
own event is the mistake the rule exists to prevent) fails here until it
calls settle_source_marks instead. Migrations and the model's own column
definitions are not writers and are not read.
"""

import ast
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
SOURCE_ROOTS = [
    REPO_ROOT / "packages/tenderos_backend/src",
    REPO_ROOT / "apps/api/src",
    REPO_ROOT / "apps/worker/src",
]

COLUMNS = frozenset({"source_marked_at", "source_mark_reason"})

SERVICE = "tenderos_backend/domain/services/requirement_service.py"
REPOSITORY = "tenderos_backend/db/repositories/requirements.py"
RULE = "tenderos_backend/domain/requirement_source.py"

# Every place the two column names are written as a field to set: a keyword
# argument, a key of a dict literal, or an attribute assigned to.
COLUMN_WRITES = {
    # The UPDATE's .values(source_mark_reason=..., source_marked_at=...).
    (REPOSITORY, "set_source_marks"),
    # _SOURCE_MARK_CLEARED, the two nulls a person's review writes.
    (SERVICE, None),
    # Not a write: the audit row's before and after read the reason, so a
    # confirm that only clears a mark is recorded as a change.
    (SERVICE, "_review_snapshot"),
    # Not a write (PR 61): the submission pack's snapshot reader copies the
    # stored reason into its frozen RequirementInput, for the compliance
    # statement's note and the pack's basis.
    ("tenderos_backend/submission_pack/reader.py", "read_inputs"),
}


def _sources():
    for root in SOURCE_ROOTS:
        for path in root.rglob("*.py"):
            rel = path.relative_to(root).as_posix()
            if "/db/migrations/" in rel or "/db/models/" in rel:
                continue
            yield rel, ast.parse(path.read_text(encoding="utf-8"))


def _visit(node: ast.AST, function: str | None, seen) -> None:
    """Calls `seen(child, function)` for every node, with the name of the
    innermost function it is inside (None at module level)."""
    for child in ast.iter_child_nodes(node):
        inner = (
            child.name if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)) else function
        )
        seen(child, function)
        _visit(child, inner, seen)


def _called_name(node: ast.AST) -> str | None:
    if not isinstance(node, ast.Call):
        return None
    callee = node.func
    if isinstance(callee, ast.Attribute):
        return callee.attr
    if isinstance(callee, ast.Name):
        return callee.id
    return None


def _callers_of(name: str) -> set[tuple[str, str | None]]:
    found: set[tuple[str, str | None]] = set()
    for rel, tree in _sources():
        _visit(
            tree,
            None,
            lambda node, function, rel=rel: (
                found.add((rel, function)) if _called_name(node) == name else None
            ),
        )
    return found


def test_only_settle_source_marks_calls_the_repository_writer():
    assert _callers_of("set_source_marks") == {(SERVICE, "settle_source_marks")}


def test_only_settle_source_marks_calls_the_rule():
    importers = {
        rel
        for rel, tree in _sources()
        for node in ast.walk(tree)
        if isinstance(node, ast.ImportFrom)
        and (node.module or "").endswith("requirement_source")
        and any(alias.name == "settle" for alias in node.names)
    }
    assert importers == {SERVICE}, "settle is imported outside requirement_service"
    in_service = {
        (rel, function) for rel, function in _callers_of("settle") if rel in (SERVICE, RULE)
    }
    assert in_service == {(SERVICE, "settle_source_marks")}


def _column_writes() -> set[tuple[str, str | None]]:
    found: set[tuple[str, str | None]] = set()

    def seen(node: ast.AST, function: str | None, rel: str) -> None:
        if isinstance(node, ast.keyword) and node.arg in COLUMNS:
            found.add((rel, function))
        elif isinstance(node, ast.Dict):
            if any(isinstance(key, ast.Constant) and key.value in COLUMNS for key in node.keys):
                found.add((rel, function))
        elif isinstance(node, ast.Attribute) and node.attr in COLUMNS:
            if isinstance(node.ctx, (ast.Store, ast.Del)):
                found.add((rel, function))
        elif isinstance(node, ast.Call) and _called_name(node) == "setattr":
            args = node.args
            if len(args) > 1 and isinstance(args[1], ast.Constant) and args[1].value in COLUMNS:
                found.add((rel, function))

    for rel, tree in _sources():
        _visit(tree, None, lambda node, function, rel=rel: seen(node, function, rel))
    return found


def test_the_two_columns_are_written_only_by_the_rule_and_a_persons_clear():
    assert _column_writes() == COLUMN_WRITES, (
        "source_marked_at or source_mark_reason is written somewhere new: an automatic "
        "writer must call requirement_service.settle_source_marks instead"
    )


def test_a_persons_clear_is_used_only_by_the_review():
    """_SOURCE_MARK_CLEARED is the unconditional clear. It belongs to a
    person's confirm, edit or set aside (patch_requirement) and to nothing
    automatic."""
    users: set[tuple[str, str | None]] = set()
    for rel, tree in _sources():
        _visit(
            tree,
            None,
            lambda node, function, rel=rel: (
                users.add((rel, function))
                if isinstance(node, ast.Name)
                and node.id == "_SOURCE_MARK_CLEARED"
                and isinstance(node.ctx, ast.Load)
                else None
            ),
        )
    assert users == {(SERVICE, "patch_requirement")}


def test_the_guard_reads_the_real_names():
    """Not passing on a rename: the functions and the constant this guard
    looks for exist, under these names, where it expects them."""
    service = ast.parse((SOURCE_ROOTS[0] / SERVICE).read_text(encoding="utf-8"))
    repository = ast.parse((SOURCE_ROOTS[0] / REPOSITORY).read_text(encoding="utf-8"))
    rule = ast.parse((SOURCE_ROOTS[0] / RULE).read_text(encoding="utf-8"))

    def functions(tree: ast.AST) -> set[str]:
        return {
            node.name
            for node in ast.walk(tree)
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
        }

    assert {"settle_source_marks", "patch_requirement", "_review_snapshot"} <= functions(service)
    assert "set_source_marks" in functions(repository)
    assert "settle" in functions(rule)
    assigned = {
        target.id
        for node in ast.walk(service)
        if isinstance(node, (ast.Assign, ast.AnnAssign))
        for target in (node.targets if isinstance(node, ast.Assign) else [node.target])
        if isinstance(target, ast.Name)
    }
    assert "_SOURCE_MARK_CLEARED" in assigned
