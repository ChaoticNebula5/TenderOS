"""PR 51 (decision 0147): workflow_runs.step has one writer.

WorkflowRepository.update_run_status writes the step, in the same UPDATE as
the status, and workflow_service.sync_run_status is the one caller that
passes it. A second writer could move the step without the status (or the
other way round), and Home would show a run somewhere it is not. This guard
reads every Python source file the API, the worker and the backend package
ship (migrations aside: 055 backfills the column once) and fails on any
other way of writing the step:

- a subscript store of the key "step" (values["step"] = ...);
- an attribute store of .step (run.step = ...);
- a keyword argument step= in any call;
- a dict literal with the key "step";
- an SQL string that sets step.

Each place allowed below says why. Reading the step (run.step) is not
checked: any code may read it.
"""

import ast
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
SOURCE_ROOTS = [
    REPO_ROOT / "packages/tenderos_backend/src",
    REPO_ROOT / "apps/api/src",
    REPO_ROOT / "apps/worker/src",
]

# (file name, enclosing function, what is allowed there)
ALLOWED = {
    # The one write: the UPDATE's values.
    ("workflow.py", "update_run_status", "subscript step"),
    # The one caller that passes a step.
    ("workflow_service.py", "sync_run_status", "keyword step to update_run_status"),
    # Reads, passed on: the outcome's message names the step a run failed at.
    ("bid_list_service.py", "bid_summaries", "keyword step to run_outcome"),
    # A read, served: the bid list's run summary.
    ("organizations.py", "bid_items", "dict key step"),
}
_SQL_SET_STEP = re.compile(r"\bSET\b[^;]*\bstep\s*=", re.IGNORECASE | re.DOTALL)


def _sources() -> list[Path]:
    return [
        path
        for root in SOURCE_ROOTS
        for path in root.rglob("*.py")
        if "migrations" not in path.parts
    ]


class _StepWrites(ast.NodeVisitor):
    def __init__(self, path: Path) -> None:
        self.path = path
        self.function = "<module>"
        self.found: list[tuple[str, str, str, int]] = []

    def _record(self, what: str, node: ast.AST) -> None:
        self.found.append((self.path.name, self.function, what, getattr(node, "lineno", 0)))

    def _visit_function(self, node: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        outer, self.function = self.function, node.name
        self.generic_visit(node)
        self.function = outer

    visit_FunctionDef = _visit_function
    visit_AsyncFunctionDef = _visit_function

    def visit_Subscript(self, node: ast.Subscript) -> None:
        if (
            isinstance(node.ctx, ast.Store)
            and isinstance(node.slice, ast.Constant)
            and node.slice.value == "step"
        ):
            self._record("subscript step", node)
        self.generic_visit(node)

    def visit_Attribute(self, node: ast.Attribute) -> None:
        if isinstance(node.ctx, ast.Store) and node.attr == "step":
            self._record("attribute step", node)
        self.generic_visit(node)

    def visit_Call(self, node: ast.Call) -> None:
        callee = node.func
        name = (
            callee.attr
            if isinstance(callee, ast.Attribute)
            else callee.id
            if isinstance(callee, ast.Name)
            else "?"
        )
        for keyword in node.keywords:
            if keyword.arg == "step":
                self._record(f"keyword step to {name}", node)
        self.generic_visit(node)

    def visit_Dict(self, node: ast.Dict) -> None:
        for key in node.keys:
            if isinstance(key, ast.Constant) and key.value == "step":
                self._record("dict key step", node)
        self.generic_visit(node)

    def visit_Constant(self, node: ast.Constant) -> None:
        if isinstance(node.value, str) and _SQL_SET_STEP.search(node.value):
            self._record("sql set step", node)


def _step_writes() -> list[tuple[str, str, str, int]]:
    found = []
    for path in _sources():
        visitor = _StepWrites(path)
        visitor.visit(ast.parse(path.read_text(encoding="utf-8"), filename=str(path)))
        found.extend(visitor.found)
    return found


def test_the_guard_reads_the_files_it_names():
    names = {path.name for path in _sources()}
    assert {"workflow.py", "workflow_service.py", "bid_list_service.py", "organizations.py"} <= (
        names
    )


def test_only_update_run_status_writes_the_step():
    found = _step_writes()
    unexpected = [hit for hit in found if hit[:3] not in ALLOWED]
    assert unexpected == [], unexpected
    # Each allowed place is still there: an entry nothing matches is stale.
    assert {hit[:3] for hit in found} == ALLOWED
