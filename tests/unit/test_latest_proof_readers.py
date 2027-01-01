"""Who may read what TenderOS's latest answer cites (migration 067).

An entry has two sets of proof, and only one of them counts: what the answer
in effect rests on. The repository's reads return that one, so a reader that
does not know about the two is right. This reads the source of packages/,
apps/ and scripts/ and holds it:

- the one read of the other set is called by the trace, which shows it beside
  the answer, and by a person's change, which decides whether to rest on it;
- the junction is named in the repository only, and each function there that
  reads or writes it is known, so a new one is a moment to say which set;
- one read gives both sets, and says which is which on each row: whether an
  answer cites a company paper it was written after reading. It judges no
  proof, and only closed_answers.py asks it.
"""

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REPOSITORY = "packages/tenderos_backend/src/tenderos_backend/db/repositories/compliance.py"
SERVICE = "packages/tenderos_backend/src/tenderos_backend/domain/services/compliance_service.py"
SOURCES = {
    path.relative_to(ROOT).as_posix(): path.read_text(encoding="utf-8")
    for folder in ("packages", "apps", "scripts")
    for path in sorted((ROOT / folder).rglob("*.py"))
    if not {"migrations", "node_modules", ".venv"} & set(path.parts)
}


def _functions(source: str) -> list[ast.FunctionDef | ast.AsyncFunctionDef]:
    return [
        node
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
    ]


def _names(function: ast.AST, wanted: str) -> bool:
    return any(
        (isinstance(node, ast.Attribute) and node.attr == wanted)
        or (isinstance(node, ast.Name) and node.id == wanted)
        for node in ast.walk(function)
    )


def test_the_latest_set_is_read_by_the_trace_and_by_a_persons_change():
    readers = {
        f"{path}::{function.name}"
        for path, source in SOURCES.items()
        for function in _functions(source)
        if _names(function, "list_latest_evidence_link_ids")
    }
    assert readers == {
        f"{SERVICE}::get_compliance_trace",
        f"{SERVICE}::override_compliance_entry",
    }


def test_the_read_of_both_sets_is_asked_by_the_closed_answers_only():
    readers = {
        f"{path}::{function.name}"
        for path, source in SOURCES.items()
        for function in _functions(source)
        if _names(function, "list_cited_documents")
    }
    assert readers == {
        "packages/tenderos_backend/src/tenderos_backend/domain/services/"
        "closed_answers.py::papers_read"
    }


def test_the_junction_is_named_in_the_repository_only():
    using = {
        path for path, source in SOURCES.items() if _names(ast.parse(source), "ComplianceEvidence")
    }
    assert using == {REPOSITORY}
    in_sql = {
        path
        for path, source in SOURCES.items()
        if any(
            isinstance(node, ast.Constant)
            and isinstance(node.value, str)
            and "join compliance_evidence" in node.value.lower()
            for node in ast.walk(ast.parse(source))
        )
    }
    assert in_sql == {"scripts/check_fake_run_invariants.py"}
    assert "cev.in_effect" in SOURCES["scripts/check_fake_run_invariants.py"]


def test_each_function_that_uses_the_junction_names_a_set():
    using = {
        function.name: function
        for function in _functions(SOURCES[REPOSITORY])
        if _names(function, "ComplianceEvidence")
    }
    # _evidence_link_ids is given its set by the two reads that call it.
    helper = using.pop("_evidence_link_ids")
    assert "in_set" in [argument.arg for argument in helper.args.args]
    assert set(using) == {
        "copy_evidence",
        "link_evidence",
        "set_latest_evidence",
        "rest_on_latest_evidence",
        "list_evidence_for_compliance_entry",
        "list_evidence_link_ids_for_compliance_entry",
        "list_evidence_for_compliance_entries",
        "list_proof_in_effect",
        "list_latest_evidence_link_ids",
        "list_cited_documents",
    }
    reads = {name: function for name, function in using.items() if name.startswith("list_")}
    # The two sets are two fields of each of its rows.
    both = reads.pop("list_cited_documents")
    assert _names(both, "in_effect") and _names(both, "cited_by_latest")
    assert {name for name, function in reads.items() if _names(function, "cited_by_latest")} == {
        "list_latest_evidence_link_ids"
    }
    assert {name for name, function in reads.items() if _names(function, "in_effect")} == set(
        reads
    ) - {"list_latest_evidence_link_ids"}
