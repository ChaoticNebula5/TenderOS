"""PR 57b: who writes the stored verified and validity_status of an evidence
link with no knowledge item.

The only such links on a bid are resolved pricing notes, created valid and
verified by commercial_service._materialize_one_pricing_evidence_link. A
replace sets the old version's ones invalid and unverified, and removing
the replacement sets them valid and verified again (D8). That restore is
exact only if nothing else ever writes those two values on such a link, so
"every item-less link on the version's chunks" is exactly the set the
replace changed. This reads the source of packages/ and apps/ and holds it:

- an EvidenceLink row is built in two places, the repository's
  create_evidence_link and find_or_create_evidence_link, and every caller of
  either passes a knowledge item, except the pricing note's, which writes
  valid and verified;
- the two values are updated by two statements: refresh_evidence_link_signals
  (called only by compliance evaluation, for links it materialised from
  knowledge items) and set_item_less_links_on_document (called only by
  replace and remove);
- no code assigns either attribute on a loaded object.
"""

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCES = [
    *sorted((ROOT / "packages").rglob("*.py")),
    *sorted((ROOT / "apps").rglob("*.py")),
]
SOURCES = [
    path
    for path in SOURCES
    if "migrations" not in path.parts
    and "node_modules" not in path.parts
    and ".venv" not in path.parts
]

PRICING_NOTE = "_materialize_one_pricing_evidence_link"


def _functions() -> list[tuple[str, ast.AST]]:
    """(module path :: function name, node) for every function."""
    found = []
    for path in SOURCES:
        tree = ast.parse(path.read_text(encoding="utf-8"))
        name = path.relative_to(ROOT).as_posix()
        for node in ast.walk(tree):
            if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
                found.append((f"{name}::{node.name}", node))
    return found


def _calls(function: ast.AST, method: str) -> list[ast.Call]:
    return [
        node
        for node in ast.walk(function)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == method
    ]


def _callers(method: str) -> dict[str, list[ast.Call]]:
    return {
        name: calls
        for name, function in _functions()
        if (calls := _calls(function, method)) and not name.endswith(f"::{method}")
    }


def _keyword(call: ast.Call, name: str) -> ast.expr | None:
    return next((k.value for k in call.keywords if k.arg == name), None)


def test_a_link_is_built_in_two_places():
    """As an object, or as an INSERT statement naming the model."""
    builders = {
        name
        for name, function in _functions()
        for node in ast.walk(function)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and (
            node.func.id == "EvidenceLink"
            or (
                node.func.id in {"insert", "pg_insert"}
                and node.args
                and isinstance(node.args[0], ast.Name)
                and node.args[0].id == "EvidenceLink"
            )
        )
    }
    repository = "packages/tenderos_backend/src/tenderos_backend/db/repositories/compliance.py"
    assert builders == {
        f"{repository}::create_evidence_link",
        f"{repository}::find_or_create_evidence_link",
    }


def test_every_link_created_has_a_knowledge_item_but_the_pricing_notes():
    service = "packages/tenderos_backend/src/tenderos_backend/domain/services"
    creates = _callers("create_evidence_link")
    assert set(creates) == {
        f"{service}/talent_service.py::evaluate_role_match",
        f"{service}/commercial_service.py::{PRICING_NOTE}",
    }
    finds = _callers("find_or_create_evidence_link")
    assert set(finds) == {f"{service}/compliance_service.py::materialize_evidence"}
    for name, calls in {**creates, **finds}.items():
        for call in calls:
            if name.endswith(f"::{PRICING_NOTE}"):
                assert _keyword(call, "knowledge_item_id") is None
                assert ast.literal_eval(_keyword(call, "verified")) is True
                assert ast.literal_eval(_keyword(call, "validity_status")) == "valid"
            else:
                assert _keyword(call, "knowledge_item_id") is not None, name


def test_the_two_values_are_updated_by_two_statements_and_their_known_callers():
    updates = {
        name
        for name, function in _functions()
        for node in ast.walk(function)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "update"
        and node.args
        and isinstance(node.args[0], ast.Name)
        and node.args[0].id == "EvidenceLink"
    }
    repository = "packages/tenderos_backend/src/tenderos_backend/db/repositories/compliance.py"
    assert updates == {
        f"{repository}::refresh_evidence_link_signals",
        f"{repository}::set_item_less_links_on_document",
    }
    service = "packages/tenderos_backend/src/tenderos_backend/domain/services"
    # Compliance evaluation refreshes the links it materialised from
    # knowledge items, never a pricing note's.
    assert set(_callers("refresh_evidence_link_signals")) == {
        f"{service}/compliance_service.py::persist_compliance_decision"
    }
    setters = _callers("set_item_less_links_on_document")
    assert set(setters) == {
        f"{service}/document_service.py::replace_document",
        f"{service}/document_service.py::remove_document",
    }
    for name, calls in setters.items():
        (call,) = calls
        expected = name.endswith("::remove_document")
        assert ast.literal_eval(_keyword(call, "valid")) is expected, name


def test_no_code_assigns_either_value_on_a_loaded_object():
    for name, function in _functions():
        for node in ast.walk(function):
            targets = (
                node.targets
                if isinstance(node, ast.Assign)
                else [node.target]
                if isinstance(node, ast.AugAssign | ast.AnnAssign)
                else []
            )
            for target in targets:
                if isinstance(target, ast.Attribute):
                    assert target.attr not in {"verified", "validity_status"} or (
                        isinstance(target.value, ast.Name) and target.value.id == "self"
                    ), name
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Name)
                and node.func.id == "setattr"
                and len(node.args) >= 2
                and isinstance(node.args[1], ast.Constant)
            ):
                assert node.args[1].value not in {"verified", "validity_status"}, name
