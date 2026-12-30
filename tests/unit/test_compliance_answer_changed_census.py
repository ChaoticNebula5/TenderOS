"""PR 63: who calls note_compliance_answer_changed, and what grounding reads
of a compliance answer, read from the source.

The regrounding is sound only while two things stay true together
(domain/services/claim_regrounding.py's docstring):

- grounding reads a compliance answer through one function,
  proposal_service._compliance_status_by_requirement, and reads only an
  entry's requirement, its status and whether it is approved (the
  repository's listing leaves out set-aside requirements);
- every write that changes one of those, or a requirement's scope, or which
  requirement an entry and a claim's link name, calls the helper: the eight
  writers below, each in its own function, after its bump of the bid.

If grounding ever reads more of an entry (its evidence list, a source mark,
its reasoning), the attribute check here fails, and the census grows with
it. A ninth writer that calls the helper fails here too until it is
named, and a writer that calls it before its bump fails the order check.

Drafting is the one place that grounds new claims on answers read earlier
(at the start of its run). It is not a writer of answers, so it does not
call the helper; it requests the claim_regrounding check itself when the
answers read again after its bump differ (persist_section_and_claims). The
requesters of the kind are pinned below, and drafting's request, like each
writer's helper call, must follow its bump, and the re-read too.
Migrations and models are not read.
"""

import ast
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
SOURCE_ROOTS = [
    REPO_ROOT / "packages/tenderos_backend/src",
    REPO_ROOT / "apps/api/src",
    REPO_ROOT / "apps/worker/src",
]

COMPLIANCE = "tenderos_backend/domain/services/compliance_service.py"
REQUIREMENTS = "tenderos_backend/domain/services/requirement_service.py"
PROPOSAL = "tenderos_backend/domain/services/proposal_service.py"
HELPER = "note_compliance_answer_changed"

# W1 to W8: (file, the function that calls the helper).
CENSUS = {
    (COMPLIANCE, "persist_compliance_decision"),
    (COMPLIANCE, "approve_compliance_entry_in_uow"),
    (COMPLIANCE, "override_compliance_entry"),
    (COMPLIANCE, "confirm_compliance_entries"),
    (COMPLIANCE, "take_tenderos_answer"),
    (REQUIREMENTS, "patch_requirement"),
    (REQUIREMENTS, "merge_requirements"),
    (REQUIREMENTS, "split_requirement"),
}

# What _compliance_status_by_requirement reads of each entry.
ENTRY_READS = {"requirement_id", "status", "human_approved"}

REGROUNDING = "tenderos_backend/domain/services/claim_regrounding.py"
KIND = "CLAIM_REGROUNDING_KIND"
STATUS_MAP = "_compliance_status_by_requirement"

# Who requests the claim_regrounding check, (file, function).
REQUESTERS = {
    # The eight writers, through the helper.
    (REGROUNDING, "note_compliance_answer_changed"),
    # Check again (the route).
    (REGROUNDING, "request_claim_regrounding"),
    # The follow-up at the cap.
    (REGROUNDING, "run_claim_regrounding"),
    # Drafting, when the answers changed while it drafted.
    (PROPOSAL, "persist_section_and_claims"),
}


def _sources():
    for root in SOURCE_ROOTS:
        for path in root.rglob("*.py"):
            rel = path.relative_to(root).as_posix()
            if "/db/migrations/" in rel or "/db/models/" in rel:
                continue
            yield rel, ast.parse(path.read_text(encoding="utf-8"))


def _called_name(node: ast.AST) -> str | None:
    if not isinstance(node, ast.Call):
        return None
    callee = node.func
    if isinstance(callee, ast.Attribute):
        return callee.attr
    if isinstance(callee, ast.Name):
        return callee.id
    return None


def _functions(tree: ast.AST):
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            yield node


def _calls_in(function: ast.AST, name: str) -> list[ast.Call]:
    return [n for n in ast.walk(function) if _called_name(n) == name]  # type: ignore[misc]


def _visit(node: ast.AST, function: str | None, seen) -> None:
    """Calls `seen(child, function)` for every node, with the name of the
    innermost function it is inside (None at module level), as
    test_source_mark_writers.py does."""
    for child in ast.iter_child_nodes(node):
        inner = (
            child.name if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)) else function
        )
        seen(child, function)
        _visit(child, inner, seen)


def test_the_helper_is_called_by_the_eight_writers_and_nowhere_else():
    callers: set[tuple[str, str | None]] = set()
    for rel, tree in _sources():
        _visit(
            tree,
            None,
            lambda node, function, rel=rel: (
                callers.add((rel, function)) if _called_name(node) == HELPER else None
            ),
        )
    assert callers == CENSUS, (
        "note_compliance_answer_changed has a new caller or lost one: name it in the census "
        "(claim_regrounding's docstring and this test) with the write grounding reads that it makes"
    )


def test_each_writer_calls_the_helper_after_a_bump_of_the_bid():
    """Read by line: in each writer, every helper call comes after a
    bump_state_version call in the same function. The helper also refuses
    at run time (BumpRequiredError); this says which writer broke it."""
    trees = {rel: tree for rel, tree in _sources() if rel in {COMPLIANCE, REQUIREMENTS}}
    for rel, name in sorted(CENSUS):
        [function] = [f for f in _functions(trees[rel]) if f.name == name]
        bumps = [c.lineno for c in _calls_in(function, "bump_state_version")]
        helpers = [c.lineno for c in _calls_in(function, HELPER)]
        assert helpers, (rel, name)
        for line in helpers:
            assert any(b < line for b in bumps), (
                f"{rel}:{line}: {name} calls {HELPER} with no bump_state_version before it"
            )


def _status_map(tree: ast.AST) -> ast.AsyncFunctionDef:
    [function] = [f for f in _functions(tree) if f.name == "_compliance_status_by_requirement"]
    assert isinstance(function, ast.AsyncFunctionDef)
    return function


def test_grounding_reads_only_an_entrys_requirement_status_and_approval():
    tree = ast.parse((SOURCE_ROOTS[0] / PROPOSAL).read_text(encoding="utf-8"))
    function = _status_map(tree)
    entry_reads = {
        node.attr
        for node in ast.walk(function)
        if isinstance(node, ast.Attribute)
        and isinstance(node.value, ast.Name)
        and node.value.id == "entry"
    }
    assert entry_reads == ENTRY_READS, (
        "grounding reads more of a compliance entry than the census covers: add the writers of "
        f"{sorted(entry_reads - ENTRY_READS)} to claim_regrounding's census first"
    )
    # Its one read: the bid's entries, set-aside requirements left out.
    reads = {
        _called_name(node)
        for node in ast.walk(function)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
    }
    assert reads == {"list_compliance_entries_for_tender"}, reads


def test_only_grounding_reads_the_status_map():
    """Its callers are the two grounding paths: drafting's
    (draft_proposal_for_tender reads it once and passes it to each
    section's persist, for the claims it creates; the persist reads it again
    after its bump, to see whether it changed) and a stored claim's
    (_ground_persisted_claim, which reground_claim and a re-draft that finds
    a claim again both use)."""
    callers = {
        (rel, function.name)
        for rel, tree in _sources()
        for function in _functions(tree)
        if _calls_in(function, STATUS_MAP)
    }
    assert {name for _, name in callers} == {
        "draft_proposal_for_tender",
        "persist_section_and_claims",
        "_ground_persisted_claim",
    }, callers
    assert {rel for rel, _ in callers} == {PROPOSAL}


def _names_the_kind(call: ast.Call) -> bool:
    values = [*call.args, *(keyword.value for keyword in call.keywords)]
    return any(
        (isinstance(value, ast.Name) and value.id == KIND)
        or (isinstance(value, ast.Attribute) and value.attr == KIND)
        or (isinstance(value, ast.Constant) and value.value == "claim_regrounding")
        for value in values
    )


def test_the_check_is_requested_by_the_four_requesters_and_nowhere_else():
    requesters: set[tuple[str, str | None]] = set()

    def seen(node: ast.AST, function: str | None, rel: str) -> None:
        if (
            isinstance(node, ast.Call)
            and _called_name(node) in {"request_operation", "request_operation_in"}
            and _names_the_kind(node)
        ):
            requesters.add((rel, function))

    for rel, tree in _sources():
        _visit(tree, None, lambda node, function, rel=rel: seen(node, function, rel))
    assert requesters == REQUESTERS, (
        "the claim_regrounding check has a new requester or lost one: name it here and in "
        "claim_regrounding's docstring, with what makes the claims' grounding unknown"
    )


def test_drafting_requests_the_check_after_its_bump_and_its_second_read():
    """Read by line, as for the writers: in persist_section_and_claims the
    request follows a bump of the bid, and a read of the answers that itself
    follows the bump (the read is what the request compares against, and
    only after the bump has every earlier write committed)."""
    tree = ast.parse((SOURCE_ROOTS[0] / PROPOSAL).read_text(encoding="utf-8"))
    [function] = [f for f in _functions(tree) if f.name == "persist_section_and_claims"]
    bumps = [c.lineno for c in _calls_in(function, "bump_state_version")]
    reads = [c.lineno for c in _calls_in(function, STATUS_MAP)]
    requests = [c.lineno for c in _calls_in(function, "request_operation_in") if _names_the_kind(c)]
    assert requests, "persist_section_and_claims no longer requests the check"
    for line in requests:
        assert any(b < r < line for b in bumps for r in reads), (
            f"{PROPOSAL}:{line}: the check is requested without a bump and then a read of "
            "the answers before it"
        )


def test_the_guard_reads_the_real_names():
    """Not passing on a rename: the helper exists where the writers import
    it, and so do the functions this guard names."""
    helper = ast.parse(
        (SOURCE_ROOTS[0] / "tenderos_backend/domain/services/claim_regrounding.py").read_text(
            encoding="utf-8"
        )
    )
    assert HELPER in {f.name for f in _functions(helper)}
    proposal = ast.parse((SOURCE_ROOTS[0] / PROPOSAL).read_text(encoding="utf-8"))
    assert {STATUS_MAP, "_ground_persisted_claim", "persist_section_and_claims"} <= {
        f.name for f in _functions(proposal)
    }
    assert {name for rel, name in REQUESTERS if rel == REGROUNDING} <= {
        f.name for f in _functions(helper)
    }
