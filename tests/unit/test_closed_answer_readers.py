"""Who may take an answer's words off its row, and who may touch the list of
papers it was written after reading (domain/services/closed_answers.py).

An answer written after reading a money paper is closed to the roles that may
not open the paper. One function decides it, as_read, for the reads, and one,
closing_papers, for the acts. That holds only while nothing else serves the
words. This reads the source of packages/, apps/ and scripts/ and names, by
file and function, everything that reads the two sentences, the question, or
the table of papers. A new one fails here until somebody says why it may.

What is not closed, on purpose: the submission pack prints the sentence. Only
the bid manager and the admin build or open it, and both open money papers
(tests/unit/test_operation_kind_tables.py holds that).
"""

import ast
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
BACKEND = "packages/tenderos_backend/src/tenderos_backend"
API = "apps/api/src/tenderos_api"
SERVICE = f"{BACKEND}/domain/services/compliance_service.py"
CLOSED = f"{BACKEND}/domain/services/closed_answers.py"
PAPERS = f"{BACKEND}/db/repositories/compliance_papers.py"
INJECTION_SCRIPT = "scripts/verify_prompt_injection_resistance.py"
SOURCES = {
    path.relative_to(ROOT).as_posix(): ast.parse(path.read_text(encoding="utf-8"))
    for folder in ("packages", "apps", "scripts")
    for path in sorted((ROOT / folder).rglob("*.py"))
    if not {"migrations", "node_modules", ".venv"} & set(path.parts)
}


def _uses(wanted: str) -> set[str]:
    """path::function for every place that reads `.wanted` or calls
    `wanted`. A field's own declaration and an argument's name are neither."""
    found: set[str] = set()

    def walk(node: ast.AST, path: str, function: str) -> None:
        for child in ast.iter_child_nodes(node):
            inside = (
                child.name
                if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef)
                else function
            )
            if (isinstance(child, ast.Attribute) and child.attr == wanted) or (
                isinstance(child, ast.Name)
                and child.id == wanted
                and isinstance(child.ctx, ast.Load)
            ):
                found.add(f"{path}::{function}")
            walk(child, path, inside)

    for path, tree in SOURCES.items():
        walk(tree, path, "")
    return found


def test_who_reads_the_sentence_of_the_answer_in_effect():
    assert _uses("reasoning_summary") == {
        # The model's own output, before it is stored.
        f"{SERVICE}::persist_compliance_decision",
        f"{SERVICE}::_question_asked",
        f"{INJECTION_SCRIPT}::_measure_compliance_manipulation",
        # Another model's sentence: the check of a requirement's own words.
        f"{BACKEND}/agents/requirements/verify.py::verify_and_persist",
        # A person's own, on its way in.
        f"{API}/routes/compliance.py::patch_compliance",
        f"{SERVICE}::override_compliance_entry",
        # The repository writes a new row.
        f"{BACKEND}/db/repositories/compliance.py::create_compliance_entry",
        # The one place it is taken off the row to be served, and the two
        # that serve what that gave them.
        f"{CLOSED}::as_read",
        f"{API}/schemas/compliance.py::from_answer",
        f"{SERVICE}::get_compliance_trace",
        # The act's own record. History never selects it.
        f"{SERVICE}::_decision_snapshot",
        # The pack: see above.
        f"{BACKEND}/submission_pack/reader.py::read_inputs",
        f"{BACKEND}/submission_pack/documents.py::_compliance_row",
        f"{BACKEND}/submission_pack/basis.py::_requirement",
    }


def test_who_reads_the_sentence_of_tenderos_latest_answer():
    assert _uses("automated_reasoning_summary") == {
        f"{CLOSED}::as_read",
        f"{API}/schemas/compliance.py::from_answer",
        f"{SERVICE}::get_compliance_trace",
        # Puts it in effect, for a person who may read it (_shown_answer).
        f"{SERVICE}::take_tenderos_answer",
    }


def test_the_words_of_a_question_are_read_in_one_place():
    assert _uses("questions_by_id") == {
        f"{BACKEND}/domain/services/compliance_answers.py::facts_for",
    }


def test_a_questions_whole_row_is_read_only_to_be_counted():
    """The question is on it, past the one place above. A page of the
    questions for the client would read these rows: it has to ask
    closed_answers first."""
    assert _uses("list_clarification_items_for_tender") == {
        f"{BACKEND}/domain/services/gate_summary_service.py::requirement_review_summary",
        f"{BACKEND}/domain/services/readiness_service.py::_evaluate_readiness_once",
    }


SERVING = {
    f"{API}/schemas/compliance.py::from_answer",
    f"{SERVICE}::get_compliance_trace",
}


def test_what_serves_an_answers_texts_goes_through_the_one_function():
    assert _uses("as_read") == SERVING


@pytest.mark.parametrize("serving", sorted(SERVING), ids=lambda place: place.rpartition("::")[2])
def test_they_take_the_texts_off_what_that_function_gave_them(serving: str):
    """The lists above name a function and not the row it reads from. So in
    these two, each of the texts is read off what as_read returned, and never
    off the answer itself. What is handed to as_read is its own business."""
    path, _, name = serving.partition("::")
    [function] = [
        node
        for node in ast.walk(SOURCES[path])
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef) and node.name == name
    ]
    [judged] = [
        node
        for node in ast.walk(function)
        if isinstance(node, ast.Assign)
        and isinstance(node.value, ast.Call)
        and getattr(node.value.func, "id", None) == "as_read"
    ]
    given = set(map(id, ast.walk(judged.value)))
    texts = {"reasoning_summary", "automated_reasoning_summary", "question"}
    read_off = {
        ast.unparse(node.value)
        for node in ast.walk(function)
        if isinstance(node, ast.Attribute) and node.attr in texts and id(node) not in given
    }
    assert read_off == {ast.unparse(judged.targets[0])}


def test_the_acts_and_the_reads_ask_the_one_rule():
    assert _uses("closing_papers") == {
        f"{CLOSED}::closed_to",
        f"{SERVICE}::_shown_answer",
        f"{SERVICE}::confirm_compliance_entries",
    }
    # Every act on one answer goes through the function that asks.
    assert _uses("_shown_answer") == {
        f"{SERVICE}::approve_compliance_entry_in_uow",
        f"{SERVICE}::take_tenderos_answer",
        f"{SERVICE}::override_compliance_entry",
    }


def test_the_table_of_papers_is_named_by_its_repository_only():
    naming = {use.partition("::")[0] for use in _uses("ComplianceEntryPaper")}
    assert naming == {
        PAPERS,
        # Counts what still names a document before one is removed.
        f"{BACKEND}/db/repositories/document_usage.py",
    }


def test_each_write_of_the_answer_moves_its_papers():
    """Beside each write of the proof, in the same function, so in the same
    transaction. tests/integration/test_closed_answers.py shows that by
    breaking one between the two."""
    moves = {
        "set_latest_papers": {f"{SERVICE}::persist_compliance_decision"},
        "rest_on_latest_papers": {f"{SERVICE}::take_tenderos_answer"},
        "rest_on_every_paper": {
            f"{SERVICE}::override_compliance_entry",
            f"{PAPERS}::rest_on_latest_papers",
        },
        "copy_papers": {f"{BACKEND}/domain/services/requirement_service.py::merge_requirements"},
        "papers_of": {f"{CLOSED}::papers_read"},
    }
    assert {name: _uses(name) for name in moves} == moves
