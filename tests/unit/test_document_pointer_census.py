"""PR 57b: every column that can point at a bid's document, one of its
chunks or one of its pricing sheets is placed on purpose.

A document is removed only while nothing rests on it
(document_service.remove_document asks db/repositories/document_usage.py).
This walks the models' foreign keys to documents, document_chunks and
pricing_documents, and fails on one that is in none of document_usage's
three lists: counted (POINTERS), removed with the document by cascade
(DELETED_WITH_DOCUMENT), or refused before anything is counted
(REFUSED_BEFORE_COUNT). A pointer added later cannot be forgotten: it fails
here until someone decides which it is.

It also holds the other direction: every entry in the three lists is a
real foreign key, so a renamed column cannot leave a stale entry that
counts nothing, and each pointer's target is the table its key names.
"""

from tenderos_backend.db.models import Base
from tenderos_backend.db.repositories.document_usage import (
    DELETED_WITH_DOCUMENT,
    POINTERS,
    REFUSED_BEFORE_COUNT,
)

TARGETS = {"documents": "document", "document_chunks": "chunk", "pricing_documents": "sheet"}


def _foreign_keys() -> dict[tuple[str, str], str]:
    """(table, column) -> the table it points at, for every key to the
    three tables."""
    found: dict[tuple[str, str], str] = {}
    for table in Base.metadata.sorted_tables:
        for key in table.foreign_keys:
            if key.column.table.name in TARGETS:
                found[(table.name, key.parent.name)] = key.column.table.name
    return found


def _pointer_columns() -> dict[tuple[str, str], str]:
    return {
        (pointer.column.class_.__tablename__, pointer.column.key): pointer.target
        for pointer in POINTERS
    }


def test_every_foreign_key_to_a_document_a_chunk_or_a_sheet_is_placed():
    placed = set(_pointer_columns()) | DELETED_WITH_DOCUMENT | REFUSED_BEFORE_COUNT
    missing = set(_foreign_keys()) - placed
    assert not missing, (
        f"not counted, not deleted with the document, not refused first: {sorted(missing)}. "
        "Place each in db/repositories/document_usage.py."
    )


def test_every_placed_column_is_a_foreign_key_and_in_one_list_only():
    keys = _foreign_keys()
    pointers = _pointer_columns()
    lists = [set(pointers), set(DELETED_WITH_DOCUMENT), set(REFUSED_BEFORE_COUNT)]
    for one in lists:
        assert one <= set(keys), one - set(keys)
    assert sum(len(one) for one in lists) == len(set().union(*lists)), "a column in two lists"
    # Each pointer counts the target its foreign key names.
    for column, target in pointers.items():
        assert TARGETS[keys[column]] == target, column


def test_the_census_as_it_stands():
    """Written out, so a new key is seen in review: 10 to documents, 9 to
    chunks, 2 to sheets."""
    by_target: dict[str, int] = {}
    for target in _foreign_keys().values():
        by_target[target] = by_target.get(target, 0) + 1
    assert by_target == {"documents": 10, "document_chunks": 9, "pricing_documents": 2}
    assert len(POINTERS) == 15
    assert len({pointer.name for pointer in POINTERS}) == 15
