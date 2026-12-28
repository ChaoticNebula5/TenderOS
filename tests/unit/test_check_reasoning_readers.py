"""Who may write and who may read why a requirement's check failed, read from
the source (migration 066).

The model's sentence (requirements.verification_reasoning) may quote the page
it judged, so it is safe only while it leaves by one door: the requirement
routes, by the page's own rule for the caller's role. This holds that:

- the three columns are written by the check's one write, by the source's
  move and by the one reset an edit, a merge and a split share, and nowhere
  else;
- the sentence's column is read in one place, the route's own function, so
  no audit row, log line, graph projection or submission pack can carry it;
- the model's answer, which holds the same sentence before it is stored, is
  read for it in one place, the one write's caller;
- the route's function goes by the page that was judged, wherever that page
  stands among the citations.

A reader added later fails here until it is looked at and listed. What the
routes then serve, and that the audit rows and logs do not hold it, are
tested by looking for the text itself (tests/route/
test_check_reasoning_roles.py, tests/integration/
test_requirement_check_operation.py).
"""

import ast
import uuid
from pathlib import Path

from tenderos_api.routes.requirements import _check_reasoning
from tenderos_api.schemas.requirements import RequirementDetailResponse, RequirementResponse
from tenderos_backend.core.document_kinds import TextRule
from tenderos_backend.db.models.requirement import Requirement
from tenderos_backend.domain.services.cited_sources import CitedSource

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
SOURCE_ROOTS = [
    REPO_ROOT / "packages/tenderos_backend/src",
    REPO_ROOT / "apps/api/src",
    REPO_ROOT / "apps/worker/src",
]
SENTENCE = "verification_reasoning"
COLUMNS = frozenset({SENTENCE, "supported_by_source", "mandatory_language_supported"})

MODEL = "tenderos_backend/db/models/requirement.py"
REPOSITORY = "tenderos_backend/db/repositories/requirements.py"
SERVICE = "tenderos_backend/domain/services/requirement_service.py"
VERIFY = "tenderos_backend/agents/requirements/verify.py"
ROUTES = "tenderos_api/routes/requirements.py"

Place = tuple[str, str | None]


def _walk(node: ast.AST, function: str | None):
    """Every node below `node`, with the innermost function it is inside."""
    for child in ast.iter_child_nodes(node):
        yield child, function
        inner = (
            child.name if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)) else function
        )
        yield from _walk(child, inner)


def _nodes():
    for root in SOURCE_ROOTS:
        for path in root.rglob("*.py"):
            rel = path.relative_to(root).as_posix()
            if "/db/migrations/" in rel or rel == MODEL:
                continue
            for node, function in _walk(ast.parse(path.read_text(encoding="utf-8")), None):
                yield rel, function, node


def _is_name_of_a_column(node: ast.AST | None, names: frozenset[str]) -> bool:
    return isinstance(node, ast.Constant) and node.value in names


def _names_it(node: ast.AST, names: frozenset[str]) -> bool:
    """Any way a column is named in code: x.name, name=..., a string that is
    exactly the name (a dict's key, getattr's or setattr's, a field list)."""
    return (
        (isinstance(node, ast.Attribute) and node.attr in names)
        or (isinstance(node, ast.keyword) and node.arg in names)
        or _is_name_of_a_column(node, names)
    )


def test_the_sentence_is_named_in_four_places_and_read_in_one():
    named: set[Place] = set()
    read: set[Place] = set()
    for rel, function, node in _nodes():
        if _names_it(node, frozenset({SENTENCE})):
            named.add((rel, function))
        if (
            isinstance(node, ast.Attribute)
            and node.attr == SENTENCE
            and isinstance(node.ctx, ast.Load)
        ):
            read.add((rel, function))
    assert named == {
        # The check's one write, and the clear when the source moves.
        (REPOSITORY, "set_verdict_for_text"),
        (REPOSITORY, "move_source_chunk"),
        # _VERDICT_RESET, the nulls an edit, a merge and a split write.
        (SERVICE, None),
        # Served by the page's rule for the caller's role.
        (ROUTES, "_check_reasoning"),
    }, f"{SENTENCE} may quote a page: who reads it goes by that page's rule"
    assert read == {(ROUTES, "_check_reasoning")}


def test_the_three_columns_are_written_together_everywhere():
    """Each writer names all three, so none can leave a sentence, or an
    answer, of a check that was undone."""
    written: dict[Place, set[str]] = {}
    for rel, function, node in _nodes():
        if rel not in (REPOSITORY, SERVICE):
            continue
        if isinstance(node, ast.Call) and getattr(node.func, "attr", None) == "values":
            names = {k.arg for k in node.keywords if k.arg in COLUMNS}
        elif isinstance(node, ast.Dict):
            names = {k.value for k in node.keys if _is_name_of_a_column(k, COLUMNS)}
        else:
            continue
        if names:
            written.setdefault((rel, function), set()).update(names)
    assert written == {
        (REPOSITORY, "set_verdict_for_text"): set(COLUMNS),
        (REPOSITORY, "move_source_chunk"): set(COLUMNS),
        (SERVICE, None): set(COLUMNS),
    }


def test_the_reset_is_used_by_the_edit_the_merge_and_the_split():
    users = {
        (rel, function)
        for rel, function, node in _nodes()
        if isinstance(node, ast.Name)
        and node.id == "_VERDICT_RESET"
        and isinstance(node.ctx, ast.Load)
    }
    assert users == {
        (SERVICE, "patch_requirement"),
        (SERVICE, "merge_requirements"),
        (SERVICE, "split_requirement"),
    }


def test_the_models_answer_is_read_for_its_sentence_once():
    """verify.py holds the answer before it is stored: one read, the
    argument of the one write, so no log line there takes it."""
    reads = [
        function
        for rel, function, node in _nodes()
        if rel == VERIFY and isinstance(node, ast.Attribute) and node.attr == "reasoning_summary"
    ]
    assert reads == ["verify_and_persist"]


def test_the_list_has_no_field_for_the_sentence_and_the_single_reads_is_null_unless_filled():
    """The response's field is not named as the column, so a response built
    from a row, with no role in hand, has null."""
    assert "check_reasoning" not in RequirementResponse.model_fields
    assert RequirementDetailResponse.model_fields["check_reasoning"].default is None
    for schema in (RequirementResponse, RequirementDetailResponse):
        assert SENTENCE not in schema.model_fields


def _cited(chunk_id: uuid.UUID, rule: TextRule) -> CitedSource:
    return CitedSource(
        chunk_id=chunk_id,
        document_id=uuid.uuid4(),
        document_filename="page.pdf",
        document_kind="rfp",
        page_num=1,
        page_count=1,
        sheet_name=None,
        heading_path=[],
        text_rule=rule,
        text_withheld=rule == "withheld",
        text_restricted_to=None,
        contact_details_masked=False,
        text=None,
    )


def test_the_judged_page_decides_wherever_it_stands_among_the_citations():
    """The service puts the judged page first, so no route test can tell
    going by the first citation from going by the judged one. This can."""
    judged, other = uuid.uuid4(), uuid.uuid4()
    requirement = Requirement(source_chunk_id=judged, verification_reasoning="Said of the page.")

    def served(*cited: CitedSource) -> str | None:
        return _check_reasoning(requirement, cited)

    assert served(_cited(other, "withheld"), _cited(judged, "full")) == "Said of the page."
    assert served(_cited(other, "full"), _cited(judged, "withheld")) is None
    assert served(_cited(other, "full"), _cited(judged, "masked")) is None
    # A judged page that is not among them is one nobody asked the rule of.
    assert served(_cited(other, "full")) is None
    assert served() is None
