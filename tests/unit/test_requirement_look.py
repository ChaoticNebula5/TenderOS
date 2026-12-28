"""The one rule for whether a requirement needs a person's look
(domain/requirement_look.py): each reason, the order they are asked in, and
that nothing else decides it.

Pure: a Requirement is built in memory and never stored. That the responses
and the review's count go by this rule is tests/route/
test_requirement_look_routes.py.
"""

import ast
import itertools
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, get_args

import pytest
from tenderos_backend.db.models.requirement import (
    SOURCE_MARK_REASONS,
    SOURCE_MARK_REPLACED,
    Requirement,
)
from tenderos_backend.domain.requirement_look import NeedsLook, needs_look

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
SOURCE_ROOTS = [
    REPO_ROOT / "packages/tenderos_backend/src",
    REPO_ROOT / "apps/api/src",
    REPO_ROOT / "apps/worker/src",
]
NOW = datetime(2026, 12, 28, 9, 0, tzinfo=UTC)

# A mandatory requirement nobody has checked or looked at.
_UNTOUCHED: dict[str, Any] = {
    "mandatory": True,
    "verified": False,
    "human_reviewed": False,
    "rejected_at": None,
    "source_mark_reason": None,
    "verification_checked_at": None,
    "supported_by_source": None,
    "mandatory_language_supported": None,
}


def _requirement(**fields: Any) -> Requirement:
    return Requirement(**{**_UNTOUCHED, **fields})


def _checked(on_page: bool | None, a_must: bool | None) -> dict[str, Any]:
    """A check that ran, and its two answers (None: from before they were
    kept)."""
    return {
        "verification_checked_at": NOW,
        "supported_by_source": on_page,
        "mandatory_language_supported": a_must,
        "verified": bool(on_page and a_must),
    }


@pytest.mark.parametrize(
    ("fields", "expected"),
    [
        ({}, "not_checked"),
        (_checked(None, None), "did_not_match"),
        (_checked(False, True), "not_on_page"),
        # Neither: that the page does not say it at all is the one to name.
        (_checked(False, False), "not_on_page"),
        (_checked(True, False), "not_mandatory_on_page"),
        (_checked(True, True), None),
        ({"source_mark_reason": SOURCE_MARK_REPLACED}, "source_changed"),
    ],
    ids=[
        "never-checked",
        "failed-and-no-answers-kept",
        "not-on-the-page",
        "neither",
        "on-the-page-and-not-a-must",
        "matched",
        "source-mark",
    ],
)
def test_each_reason(fields: dict[str, Any], expected: str | None):
    assert needs_look(_requirement(**fields)) == expected


def test_every_reason_has_a_case_above():
    assert sorted(get_args(NeedsLook)) == [
        "did_not_match",
        "not_checked",
        "not_mandatory_on_page",
        "not_on_page",
        "source_changed",
    ]


@pytest.mark.parametrize("fields", [{}, _checked(None, None), _checked(False, True)])
def test_a_look_or_not_being_mandatory_answers_a_check_that_did_not_succeed(
    fields: dict[str, Any],
):
    assert needs_look(_requirement(**fields)) is not None, "the premise"
    assert needs_look(_requirement(**fields, human_reviewed=True)) is None
    assert needs_look(_requirement(**fields, mandatory=False)) is None


def test_a_source_mark_comes_first_and_asks_whatever_else_is_true():
    """A person's look, an optional requirement and a matched check do not
    answer it: each was about the older source."""
    for reason, answers, mandatory, looked in itertools.product(
        SOURCE_MARK_REASONS,
        ({}, _checked(None, None), _checked(False, False), _checked(True, True)),
        (True, False),
        (True, False),
    ):
        marked = _requirement(
            **{
                **answers,
                "source_mark_reason": reason,
                "mandatory": mandatory,
                "human_reviewed": looked,
            }
        )
        assert needs_look(marked) == "source_changed"


def test_one_that_is_set_aside_asks_for_nothing():
    for fields in ({}, _checked(False, True), {"source_mark_reason": SOURCE_MARK_REPLACED}):
        assert needs_look(_requirement(**fields)) is not None, "the premise"
        assert needs_look(_requirement(**fields, rejected_at=NOW)) is None


def test_nothing_else_names_a_reason():
    """A second place that works a reason out would name it. The reasons are
    written in the rule's own file and nowhere else in the backend."""
    reasons = set(get_args(NeedsLook)) - {
        # Also a reason readiness gives for a requirement with no compliance
        # answer (domain/readiness_blockers.py): another question.
        "not_checked",
    }
    named: dict[str, set[str]] = {}
    for root in SOURCE_ROOTS:
        for path in root.rglob("*.py"):
            for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
                if isinstance(node, ast.Constant) and node.value in reasons:
                    named.setdefault(path.relative_to(root).as_posix(), set()).add(node.value)
    assert named == {"tenderos_backend/domain/requirement_look.py": reasons}
