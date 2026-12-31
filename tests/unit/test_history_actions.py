"""PR 52 (decision 0148): every audit action written is on exactly one list.

A bid's history reads only the actions on domain/history.HISTORY_ACTIONS;
NOT_SHOWN lists every other action written, each with the reason it is not a
bid's history. A new writer whose action is on neither list fails here, so
nobody adds an audit row that silently never shows (or that shows a person's
own sign-up on a bid) without deciding which.

The guard reads every Python source file the API, the worker and the backend
package ship (migrations aside) and finds each audit write:

- a call to `<...>.audit.create(...)` or `<...>._audit.create(...)`, or to
  `create_for_targets` (one act on several targets, a row for each): the
  audit repository's two methods that write, whose `action=` argument it
  resolves: a string literal, either branch of a conditional, a name (read
  from the module that defines it), or a lookup in a dict of names (every
  value);
- anything else that would write a row: an `AuditEvent(...)` call outside
  the audit repository, or SQL that inserts into audit_events.

An `action=` it cannot resolve fails the test: a guard that skips what it
cannot read would pass on exactly the writer it exists to catch.
"""

import ast
import importlib
import re
from pathlib import Path

from tenderos_backend.domain.history import HISTORY_ACTIONS, NOT_SHOWN

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
SOURCE_ROOTS = [
    REPO_ROOT / "packages/tenderos_backend/src",
    REPO_ROOT / "apps/api/src",
    REPO_ROOT / "apps/worker/src",
]
_AUDIT_REPOSITORY = REPO_ROOT / (
    "packages/tenderos_backend/src/tenderos_backend/db/repositories/audit.py"
)
_AUDIT_WRITES = {"create", "create_for_targets"}
_SQL_INSERT_AUDIT = re.compile(r"\bINSERT\s+INTO\s+(public\.)?audit_events\b", re.IGNORECASE)


def _sources() -> list[tuple[Path, str]]:
    """(file, its module name), migrations aside."""
    found = []
    for root in SOURCE_ROOTS:
        for path in root.rglob("*.py"):
            if "migrations" in path.parts:
                continue
            parts = list(path.relative_to(root).with_suffix("").parts)
            if parts[-1] == "__init__":
                parts.pop()
            found.append((path, ".".join(parts)))
    return found


class _AuditWrites(ast.NodeVisitor):
    def __init__(self, path: Path, module: str) -> None:
        self.path = path
        self.module = module
        # (where, the actions that call may write)
        self.writes: list[tuple[str, frozenset[str]]] = []
        # Anything that writes a row some other way, or an action not resolved.
        self.problems: list[str] = []

    def _where(self, node: ast.AST) -> str:
        return f"{self.path.relative_to(REPO_ROOT)}:{getattr(node, 'lineno', 0)}"

    def visit_Call(self, node: ast.Call) -> None:
        callee = node.func
        if (
            isinstance(callee, ast.Attribute)
            and callee.attr in _AUDIT_WRITES
            and isinstance(callee.value, ast.Attribute)
            and callee.value.attr in {"audit", "_audit"}
        ):
            action = next((k.value for k in node.keywords if k.arg == "action"), None)
            if action is None:
                self.problems.append(f"{self._where(node)}: audit write with no action=")
            else:
                actions = self._resolve(action)
                if actions is None:
                    self.problems.append(
                        f"{self._where(node)}: cannot resolve action {ast.unparse(action)}"
                    )
                else:
                    self.writes.append((self._where(node), actions))
        if (
            isinstance(callee, ast.Name)
            and callee.id == "AuditEvent"
            and self.path != _AUDIT_REPOSITORY
        ):
            self.problems.append(f"{self._where(node)}: AuditEvent(...) outside the repository")
        self.generic_visit(node)

    def visit_Constant(self, node: ast.Constant) -> None:
        if isinstance(node.value, str) and _SQL_INSERT_AUDIT.search(node.value):
            self.problems.append(f"{self._where(node)}: SQL insert into audit_events")

    def _resolve(self, node: ast.expr) -> frozenset[str] | None:
        """The actions this expression may evaluate to, or None."""
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            return frozenset({node.value})
        if isinstance(node, ast.IfExp):
            body, orelse = self._resolve(node.body), self._resolve(node.orelse)
            return None if body is None or orelse is None else body | orelse
        if isinstance(node, ast.Name):
            value = self._module_value(node.id)
            return frozenset({value}) if isinstance(value, str) else None
        if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name):
            mapping = self._module_value(node.value.id)
            if isinstance(mapping, dict) and all(isinstance(v, str) for v in mapping.values()):
                # Any key may be looked up: every value may be written.
                return frozenset(mapping.values())
        return None

    def _module_value(self, name: str) -> object:
        """The value a module-level name (defined or imported) holds."""
        return getattr(importlib.import_module(self.module), name, None)


def _scan() -> tuple[list[tuple[str, frozenset[str]]], list[str]]:
    writes, problems = [], []
    for path, module in _sources():
        visitor = _AuditWrites(path, module)
        visitor.visit(ast.parse(path.read_text(encoding="utf-8"), filename=str(path)))
        writes.extend(visitor.writes)
        problems.extend(visitor.problems)
    return writes, problems


def _written() -> set[str]:
    writes, _ = _scan()
    return {action for _, actions in writes for action in actions}


def test_the_guard_reads_the_writers_it_names():
    writes, _ = _scan()
    files = {where.split(":")[0].replace("\\", "/").rsplit("/", 1)[-1] for where, _ in writes}
    # The three writers PR 52 added, and two older ones by name, a constant
    # and a conditional.
    assert {
        "tender_service.py",
        "knowledge_service.py",
        "workflow.py",
        "run_reaper.py",
        "talent_service.py",
    } <= files
    written = _written()
    # The dict lookups resolved to every value.
    assert {"tender_status_submitted", "tender_status_reopened"} <= written
    assert {"requirement_edit", "requirement_confirm", "requirement_reject"} <= written
    # Both branches of a conditional.
    assert {"role_select", "role_deselect", "knowledge_select", "knowledge_deselect"} <= written
    # The one written for several targets at once.
    assert "compliance_confirm_many" in written


def test_the_audit_repository_has_no_third_way_to_write():
    """The visitor knows its methods by name: a new one that adds rows would
    go unread."""
    tree = ast.parse(_AUDIT_REPOSITORY.read_text(encoding="utf-8"))
    writing = {
        function.name
        for function in ast.walk(tree)
        if isinstance(function, ast.AsyncFunctionDef)
        and any(
            (isinstance(node, ast.Name) and node.id == "insert")
            or (isinstance(node, ast.Attribute) and node.attr in {"add", "add_all"})
            for node in ast.walk(function)
        )
    }
    assert writing == _AUDIT_WRITES


def test_every_audit_write_is_resolved_and_goes_through_the_repository():
    _, problems = _scan()
    assert problems == [], problems


def test_every_action_written_is_on_exactly_one_list():
    written = _written()
    shown, not_shown = set(HISTORY_ACTIONS), set(NOT_SHOWN)
    assert shown & not_shown == set(), shown & not_shown
    unlisted = written - shown - not_shown
    assert unlisted == set(), f"on neither list (decide which): {sorted(unlisted)}"


def test_no_list_entry_is_stale():
    # An action nothing writes any more is a list entry to remove.
    stale = (set(HISTORY_ACTIONS) | set(NOT_SHOWN)) - _written()
    assert stale == set(), sorted(stale)


def test_every_reason_not_shown_says_why():
    assert all(reason.strip() for reason in NOT_SHOWN.values())
