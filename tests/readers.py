"""What a role may open and read today, for the tests of that rule.

The application asks tenderos_api.redaction.reader_for, which is given the
organization, because a company is to choose some of it for itself one day. A
test of the table is about the role alone, so it builds the same Reader from
the role's own actions here. That reader_for gives this for every role is
held in tests/unit/test_document_kinds.py.
"""

from tenderos_api.redaction import Reader, reader_with
from tenderos_backend.core.document_kinds import TextAccess
from tenderos_backend.core.enums import Role
from tenderos_backend.domain.policies.rbac import actions_for


def reader_of(role: Role) -> Reader:
    return reader_with(frozenset(actions_for(role)))


def text_access(role: Role) -> TextAccess:
    return reader_of(role).text


def may_read_document(kind: str, role: Role) -> bool:
    return reader_of(role).may_open(kind)
