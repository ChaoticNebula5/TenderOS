"""PR 53 (decision 0149): the one rule for who reads a document's text and
file (tenderos_api.redaction.DOCUMENT_RULES) names every kind of document
the code writes, and says what the plan says for each.

- The table is total. The kinds the code writes are read from the source:
  the classifier's values (a bid's documents), every `doc_type="..."`
  literal passed anywhere in the API, the worker and the backend (the
  library's uploads), and, since PR 57, the kinds a person may give a bid's
  document (BID_SETTABLE_KINDS: a person's choice is written as it is, and
  bidder_document is written no other way). A kind written anywhere that
  the table lacks fails here, so a new kind gets a rule before it ships.
- The need-to-know sets are written out by hand below, role by role, the way
  the read matrix writes its own, so a change to the table or to a
  permission's roles has to be made twice to pass.
- A kind the table does not name is readable by no role.
- A synthetic chunk on a bid's document is a pricing note, whatever kind the
  document has; on a library document it follows the document's kind.
"""

import ast
from pathlib import Path

import pytest
from tenderos_api.redaction import (
    DOCUMENT_RULES,
    document_read_action,
    document_restricted_to,
    may_read_document,
    text_access,
)
from tenderos_backend.core.document_kinds import (
    BID_SETTABLE_KINDS,
    CLOSED_KINDS,
    DOCUMENT_KINDS,
    opens_to_every_member,
)
from tenderos_backend.core.enums import Role
from tenderos_backend.ingestion import classify

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
SOURCE_ROOTS = [
    REPO_ROOT / "packages/tenderos_backend/src",
    REPO_ROOT / "apps/api/src",
    REPO_ROOT / "apps/worker/src",
]

# Written by hand, not read from rbac.ACTION_ROLES.
PRICING_ROLES = {Role.BID_MANAGER, Role.COMMERCIAL_REVIEWER, Role.APPROVER, Role.ADMIN}
PERSONAL_ROLES = {Role.BID_MANAGER, Role.SOLUTION_ARCHITECT, Role.TALENT_REVIEWER, Role.ADMIN}
EVERY_MEMBERS = {
    "rfp",
    "amendment",
    "clarification",
    "annexure",
    "unclassified",
    "certification_documents",
    "capability_statement",
    # PR 57: the bidder's own file on a bid, set only by a person.
    "bidder_document",
}


def _kinds_the_code_writes() -> set[str]:
    kinds = {kind for _pattern, kind in classify._KEYWORD_TYPES}
    kinds |= set(classify._EXTENSION_DEFAULTS.values())
    kinds.add(classify.classify_document("no-extension", None))
    # PR 57: PATCH /documents/{id} and the upload's `kind` field store the
    # kind a person chose, from this list, as it is.
    kinds |= set(BID_SETTABLE_KINDS)
    for root in SOURCE_ROOTS:
        for path in root.rglob("*.py"):
            if "migrations" in path.parts:
                continue
            for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
                if not isinstance(node, ast.Call):
                    continue
                for keyword in node.keywords:
                    if (
                        keyword.arg == "doc_type"
                        and isinstance(keyword.value, ast.Constant)
                        and isinstance(keyword.value.value, str)
                    ):
                        kinds.add(keyword.value.value)
    return kinds


def test_the_table_names_every_kind_the_code_writes():
    written = _kinds_the_code_writes()
    assert written == set(DOCUMENT_KINDS), (
        "a kind is written that core/document_kinds.DOCUMENT_KINDS lacks, or the reverse"
    )
    assert set(DOCUMENT_RULES) == set(DOCUMENT_KINDS), (
        "every kind needs a rule in tenderos_api.redaction.DOCUMENT_RULES"
    )


def test_the_guard_finds_the_library_literals():
    """The scan is not passing on an empty read: it finds the four kinds the
    knowledge routes and the resume import pass as literals."""
    written = _kinds_the_code_writes()
    assert {"employee_master", "certification_documents", "resume", "capability_statement"} <= (
        written
    )


@pytest.mark.parametrize("role", list(Role))
def test_the_pricing_workbook_is_read_only_by_pricing_roles(role):
    access = text_access(role)
    expected = ("full", None) if role in PRICING_ROLES else ("withheld", "pricing")
    assert access.rule_for("pricing_workbook", synthetic=False, on_bid=True) == expected
    assert may_read_document("pricing_workbook", role) is (role in PRICING_ROLES)


@pytest.mark.parametrize("role", list(Role))
def test_a_resume_is_masked_for_roles_without_personal_details(role):
    access = text_access(role)
    expected = ("full", None) if role in PERSONAL_ROLES else ("masked", None)
    assert access.rule_for("resume", synthetic=False, on_bid=False) == expected
    # The file itself is not masked: only the personal-details roles open it.
    assert may_read_document("resume", role) is (role in PERSONAL_ROLES)


@pytest.mark.parametrize("role", list(Role))
def test_the_employee_master_is_withheld_from_roles_without_personal_details(role):
    access = text_access(role)
    expected = ("full", None) if role in PERSONAL_ROLES else ("withheld", "personal_details")
    assert access.rule_for("employee_master", synthetic=False, on_bid=False) == expected
    assert may_read_document("employee_master", role) is (role in PERSONAL_ROLES)


@pytest.mark.parametrize("role", list(Role))
@pytest.mark.parametrize("kind", sorted(EVERY_MEMBERS))
def test_tender_and_library_reference_kinds_are_every_members(role, kind):
    assert text_access(role).rule_for(kind, synthetic=False, on_bid=True) == ("full", None)
    assert may_read_document(kind, role) is True


def test_the_three_groups_cover_every_kind():
    assert EVERY_MEMBERS | {"pricing_workbook", "resume", "employee_master"} == set(DOCUMENT_KINDS)


def test_the_closed_kinds_are_the_table_s_own():
    """The backend closes a file's older versions by its own list, because it
    cannot import the API's table. The two say the same of every kind, and of
    one that neither names."""
    assert {
        kind for kind in DOCUMENT_KINDS if document_restricted_to(kind) is not None
    } == CLOSED_KINDS
    for kind in (*DOCUMENT_KINDS, "a_kind_added_later"):
        every_role = all(may_read_document(kind, role) for role in Role)
        assert opens_to_every_member(kind) is every_role, kind


@pytest.mark.parametrize("role", list(Role))
def test_a_kind_the_table_does_not_name_is_readable_by_no_role(role):
    assert document_read_action("a_kind_added_later") is None
    assert may_read_document("a_kind_added_later", role) is False
    access = text_access(role)
    assert access.rule_for("a_kind_added_later", synthetic=False, on_bid=True) == (
        "withheld",
        "nobody",
    )
    assert "a_kind_added_later" not in access.loadable


@pytest.mark.parametrize("role", list(Role))
@pytest.mark.parametrize("kind", ["pricing_workbook", "amendment", "a_kind_added_later"])
def test_a_synthetic_chunk_on_a_bid_document_is_a_pricing_note(role, kind):
    """A finding's note stays on its document when a person gives a pricing
    workbook another kind (PR 57; before it, every .xlsx was priced whatever
    its kind), so a note can sit on a document that is an amendment now.
    Judged by kind it would be every member's."""
    expected = ("full", None) if role in PRICING_ROLES else ("withheld", "pricing")
    assert text_access(role).rule_for(kind, synthetic=True, on_bid=True) == expected
    assert text_access(role).pricing_notes is (role in PRICING_ROLES)


@pytest.mark.parametrize("role", list(Role))
def test_a_synthetic_chunk_on_a_library_document_follows_its_kind(role):
    """An imported certificate row's sentence sits on the certificates
    sheet: every member's."""
    access = text_access(role)
    assert access.rule_for("certification_documents", synthetic=True, on_bid=False) == (
        "full",
        None,
    )
    personal = ("full", None) if role in PERSONAL_ROLES else ("withheld", "personal_details")
    assert access.rule_for("employee_master", synthetic=True, on_bid=False) == personal
