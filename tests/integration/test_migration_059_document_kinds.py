"""Migration 059 on a real database at 058 (PR 57).

- requirements: a requirement that is not set aside, whose primary source
  is on a document of a kind requirement extraction does not read, is marked
  not_a_source, all with one time. One on a kind extraction reads
  (`unclassified` included) is not, and neither is a set-aside one. Nothing
  else about a requirement moves. Afterwards a mark is a time and a reason,
  the reason is not_a_source only, and a set-aside requirement has none.
- documents: every existing row starts with nobody having set its kind and
  no unit. A setter needs a time. A unit is one of three, only on a pricing
  workbook, and has its time. Deleting a user leaves what they set.
- Downgrade refuses while a bid's document holds a kind other than the six
  a file name can give, and otherwise drops all of it; upgrade runs again
  and marks the same requirements.

Built like test_migration_058_manual_analysis.py: a scratch database
upgraded with real Alembic, helpers copied (this codebase's convention for
tests). Every value is fake. Slower than a typical test: each one runs the
whole migration history.
"""

import re
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from tenderos_backend.core.config import settings
from tenderos_backend.db.models.document import AMOUNT_UNITS

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
BEFORE = "058_manual_analysis"
AFTER = "059_document_kinds"

ADDED_DOCUMENT_COLUMNS = {
    "kind_set_by",
    "kind_set_at",
    "amount_unit",
    "amount_unit_set_by",
    "amount_unit_set_at",
}
ADDED_REQUIREMENT_COLUMNS = {"source_marked_at", "source_mark_reason"}
ADDED_CONSTRAINTS = {
    "ck_document_amount_unit",
    "ck_document_amount_unit_kind",
    "ck_document_amount_unit_set",
    "ck_document_kind_set",
    "ck_requirement_source_mark",
    "ck_requirement_source_mark_live",
    "ck_requirement_source_mark_reason",
    "fk_documents_amount_unit_set_by",
    "fk_documents_kind_set_by",
}
ADDED_INDEX = "idx_requirements_source_chunk"


def _sync_dsn(async_dsn: str, database: str | None = None) -> str:
    dsn = async_dsn.replace("postgresql+asyncpg://", "postgresql+psycopg://", 1)
    if database is not None:
        dsn = re.sub(r"/[^/?]+(\?.*)?$", f"/{database}", dsn)
    return dsn


def _execute_as_admin(admin_dsn: str, statement: str) -> None:
    engine = create_engine(admin_dsn, isolation_level="AUTOCOMMIT")
    try:
        with engine.connect() as conn:
            conn.execute(text(statement))
    finally:
        engine.dispose()


@dataclass
class Scratch:
    dsn: str
    cfg: Config

    def rows(self, sql: str, params: dict | None = None) -> list[dict]:
        engine = create_engine(self.dsn)
        try:
            with engine.begin() as conn:
                return [dict(r) for r in conn.execute(text(sql), params or {}).mappings()]
        finally:
            engine.dispose()

    def execute(self, sql: str, params: dict | None = None) -> None:
        engine = create_engine(self.dsn)
        try:
            with engine.begin() as conn:
                conn.execute(text(sql), params or {})
        finally:
            engine.dispose()


@pytest.fixture
def scratch(monkeypatch) -> Iterator[Scratch]:
    name = f"migration_059_{uuid.uuid4().hex[:8]}"
    admin_dsn = _sync_dsn(settings.postgres_dsn)
    _execute_as_admin(admin_dsn, f'CREATE DATABASE "{name}"')
    try:
        monkeypatch.setattr(
            settings, "postgres_dsn", re.sub(r"/[^/?]+(\?.*)?$", f"/{name}", settings.postgres_dsn)
        )
        cfg = Config(str(REPO_ROOT / "alembic.ini"))
        command.upgrade(cfg, BEFORE)
        yield Scratch(dsn=_sync_dsn(admin_dsn, name), cfg=cfg)
    finally:
        _execute_as_admin(admin_dsn, f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


@dataclass(frozen=True)
class Bid:
    org: uuid.UUID
    tender: uuid.UUID


def _bid(db: Scratch) -> Bid:
    org, tender = uuid.uuid4(), uuid.uuid4()
    db.execute("INSERT INTO organizations (id, name) VALUES (:id, 'Migration Org')", {"id": org})
    db.execute(
        "INSERT INTO tenders (id, organization_id, name) VALUES (:id, :org, 'Migration Bid')",
        {"id": tender, "org": org},
    )
    return Bid(org, tender)


def _user(db: Scratch) -> uuid.UUID:
    user = uuid.uuid4()
    db.execute(
        "INSERT INTO users (id, email, password_hash, display_name) "
        "VALUES (:id, :email, 'x', 'Migration User')",
        {"id": user, "email": f"{user.hex}@example.test"},
    )
    return user


def _document(db: Scratch, bid: Bid, kind: str, *, library: bool = False) -> uuid.UUID:
    document = uuid.uuid4()
    db.execute(
        "INSERT INTO documents (id, tender_id, organization_id, side, doc_type, filename, "
        "storage_key, sha256) VALUES (:id, :tender, :org, :side, :kind, 'file.bin', :key, :sha)",
        {
            "id": document,
            "tender": None if library else bid.tender,
            "org": bid.org if library else None,
            "side": "company" if library else "client",
            "kind": kind,
            "key": f"test/{document.hex}",
            "sha": document.hex,
        },
    )
    return document


def _chunk(db: Scratch, document: uuid.UUID) -> uuid.UUID:
    chunk = uuid.uuid4()
    db.execute(
        "INSERT INTO document_chunks (id, document_id, chunk_index, chunk_text, normalized_text, "
        "content_hash) VALUES (:id, :doc, 0, 'Text.', 'Text.', :h)",
        {"id": chunk, "doc": document, "h": chunk.hex},
    )
    return chunk


def _requirement(
    db: Scratch, bid: Bid, chunk: uuid.UUID, *, set_aside: bool = False, reviewed: bool = False
) -> uuid.UUID:
    requirement = uuid.uuid4()
    db.execute(
        "INSERT INTO requirements (id, tender_id, display_code, requirement_text, "
        "normalized_text, category, mandatory, source_chunk_id, content_fingerprint, "
        "human_reviewed, rejected_at) VALUES (:id, :tender, :code, 'Text.', 'Text.', 'other', "
        "true, :chunk, :fp, :reviewed, CASE WHEN :set_aside THEN now() END)",
        {
            "id": requirement,
            "tender": bid.tender,
            "code": f"REQ-{requirement.hex[:6]}",
            "chunk": chunk,
            "fp": requirement.hex,
            "reviewed": reviewed,
            "set_aside": set_aside,
        },
    )
    return requirement


def _requirement_on(db: Scratch, bid: Bid, kind: str, **flags: bool) -> uuid.UUID:
    """A requirement whose primary source is on a new document of `kind`."""
    return _requirement(db, bid, _chunk(db, _document(db, bid, kind)), **flags)


def _columns(db: Scratch, table: str) -> set[str]:
    return {
        row["column_name"]
        for row in db.rows(
            "SELECT column_name FROM information_schema.columns WHERE table_name = :t", {"t": table}
        )
    }


def _constraints(db: Scratch) -> set[str]:
    return {row["conname"] for row in db.rows("SELECT conname FROM pg_constraint")}


def _index(db: Scratch, name: str) -> str | None:
    rows = db.rows("SELECT indexdef FROM pg_indexes WHERE indexname = :n", {"n": name})
    return rows[0]["indexdef"] if rows else None


def _version(db: Scratch) -> str:
    return db.rows("SELECT version_num FROM alembic_version")[0]["version_num"]


def _marks(db: Scratch) -> dict[uuid.UUID, str | None]:
    return {
        row["id"]: row["source_mark_reason"]
        for row in db.rows("SELECT id, source_mark_reason FROM requirements")
    }


def _set(db: Scratch, table: str, row: uuid.UUID, assignments: str, **params: object) -> None:
    db.execute(f"UPDATE {table} SET {assignments} WHERE id = :id", {"id": row, **params})


def test_a_requirement_on_a_document_extraction_does_not_read_is_marked(scratch: Scratch):
    bid, other_bid = _bid(scratch), _bid(scratch)
    workbook = _chunk(scratch, _document(scratch, bid, "pricing_workbook"))
    read = {
        kind: _requirement_on(scratch, bid, kind)
        for kind in ("rfp", "amendment", "clarification", "annexure", "unclassified")
    }
    not_read = {
        "workbook": _requirement(scratch, bid, workbook),
        "workbook, reviewed": _requirement(scratch, bid, workbook, reviewed=True),
        "another bid's workbook": _requirement_on(scratch, other_bid, "pricing_workbook"),
        # A kind the code does not know is not read either.
        "unknown kind": _requirement_on(scratch, bid, "mystery"),
        "resume on a bid": _requirement_on(scratch, bid, "resume"),
    }
    set_aside = _requirement(scratch, bid, workbook, set_aside=True, reviewed=True)
    before = scratch.rows(
        "SELECT id, updated_at, human_reviewed, rejected_at, requirement_text FROM requirements "
        "ORDER BY id"
    )

    command.upgrade(scratch.cfg, AFTER)

    marks = _marks(scratch)
    assert {name: marks[r] for name, r in read.items()} == dict.fromkeys(read)
    assert {name: marks[r] for name, r in not_read.items()} == dict.fromkeys(
        not_read, "not_a_source"
    )
    assert marks[set_aside] is None
    # One time for all of them, and a time exactly where there is a reason.
    assert scratch.rows(
        "SELECT count(*) AS marked, count(source_marked_at) AS timed, "
        "count(DISTINCT source_marked_at) AS times FROM requirements "
        "WHERE source_mark_reason IS NOT NULL"
    ) == [{"marked": len(not_read), "timed": len(not_read), "times": 1}]
    assert scratch.rows(
        "SELECT count(*) AS n FROM requirements "
        "WHERE source_mark_reason IS NULL AND source_marked_at IS NOT NULL"
    ) == [{"n": 0}]
    # Nobody edited these requirements: nothing else about them moved.
    assert (
        scratch.rows(
            "SELECT id, updated_at, human_reviewed, rejected_at, requirement_text "
            "FROM requirements ORDER BY id"
        )
        == before
    )


def test_a_mark_is_a_time_and_the_one_reason_and_never_on_a_set_aside_requirement(
    scratch: Scratch,
):
    bid = _bid(scratch)
    requirement = _requirement_on(scratch, bid, "rfp")
    marked = _requirement_on(scratch, bid, "pricing_workbook")
    set_aside = _requirement_on(scratch, bid, "rfp", set_aside=True)

    command.upgrade(scratch.cfg, AFTER)
    assert ADDED_REQUIREMENT_COLUMNS <= _columns(scratch, "requirements")

    def mark(row: uuid.UUID, reason: str | None, *, timed: bool) -> None:
        _set(
            scratch,
            "requirements",
            row,
            "source_mark_reason = :reason, source_marked_at = CASE WHEN :timed THEN now() END",
            reason=reason,
            timed=timed,
        )

    mark(requirement, "not_a_source", timed=True)
    mark(requirement, None, timed=False)
    with pytest.raises(IntegrityError, match="ck_requirement_source_mark\\b"):
        mark(requirement, "not_a_source", timed=False)
    with pytest.raises(IntegrityError, match="ck_requirement_source_mark\\b"):
        mark(requirement, None, timed=True)
    # The reasons the next migration brings, an event's name, and noise.
    for reason in ("replaced", "text_gone", "kind_changed", "Not_A_Source", ""):
        with pytest.raises(IntegrityError, match="ck_requirement_source_mark_reason"):
            mark(requirement, reason, timed=True)

    with pytest.raises(IntegrityError, match="ck_requirement_source_mark_live"):
        mark(set_aside, "not_a_source", timed=True)
    # Setting a marked requirement aside has to clear its mark with it.
    with pytest.raises(IntegrityError, match="ck_requirement_source_mark_live"):
        _set(scratch, "requirements", marked, "rejected_at = now()")
    _set(
        scratch,
        "requirements",
        marked,
        "rejected_at = now(), source_mark_reason = NULL, source_marked_at = NULL",
    )

    index = _index(scratch, ADDED_INDEX)
    assert index is not None and index.startswith("CREATE INDEX"), index
    assert index.endswith("(source_chunk_id)"), index


def test_who_set_a_kind_needs_a_time_and_outlives_the_person(scratch: Scratch):
    bid = _bid(scratch)
    document = _document(scratch, bid, "rfp")
    library = _document(scratch, bid, "resume", library=True)

    command.upgrade(scratch.cfg, AFTER)

    assert ADDED_DOCUMENT_COLUMNS <= _columns(scratch, "documents")
    # Every existing kind is the guess from the file name: nobody set it.
    assert scratch.rows(
        "SELECT count(*) AS documents, count(kind_set_by) AS setters, count(kind_set_at) AS "
        "times, count(amount_unit) AS units, count(amount_unit_set_by) AS unit_setters, "
        "count(amount_unit_set_at) AS unit_times FROM documents WHERE id IN (:a, :b)",
        {"a": document, "b": library},
    ) == [
        {"documents": 2, "setters": 0, "times": 0, "units": 0, "unit_setters": 0, "unit_times": 0}
    ]

    person = _user(scratch)
    with pytest.raises(IntegrityError, match="ck_document_kind_set"):
        _set(scratch, "documents", document, "kind_set_by = :who", who=person)
    with pytest.raises(IntegrityError, match="fk_documents_kind_set_by"):
        _set(
            scratch,
            "documents",
            document,
            "kind_set_by = :who, kind_set_at = now()",
            who=uuid.uuid4(),
        )
    _set(
        scratch,
        "documents",
        document,
        "doc_type = 'annexure', kind_set_by = :who, kind_set_at = now()",
        who=person,
    )

    # The person's row goes; the kind they set and when stay.
    scratch.execute("DELETE FROM users WHERE id = :id", {"id": person})
    assert scratch.rows(
        "SELECT doc_type, kind_set_by, kind_set_at IS NOT NULL AS timed FROM documents "
        "WHERE id = :id",
        {"id": document},
    ) == [{"doc_type": "annexure", "kind_set_by": None, "timed": True}]


def test_a_unit_is_one_of_three_only_on_a_workbook_and_has_its_time(scratch: Scratch):
    bid = _bid(scratch)
    workbook = _document(scratch, bid, "pricing_workbook")
    rfp = _document(scratch, bid, "rfp")

    command.upgrade(scratch.cfg, AFTER)
    person = _user(scratch)

    def unit(row: uuid.UUID, value: str | None, *, timed: bool, who: uuid.UUID | None) -> None:
        _set(
            scratch,
            "documents",
            row,
            "amount_unit = :unit, amount_unit_set_by = :who, "
            "amount_unit_set_at = CASE WHEN :timed THEN now() END",
            unit=value,
            timed=timed,
            who=who,
        )

    for value in AMOUNT_UNITS:
        unit(workbook, value, timed=True, who=person)
    unit(workbook, None, timed=False, who=None)
    for value in ("thousands", "Lakhs", "crore", ""):
        with pytest.raises(IntegrityError, match="ck_document_amount_unit\\b"):
            unit(workbook, value, timed=True, who=person)
    with pytest.raises(IntegrityError, match="ck_document_amount_unit_kind"):
        unit(rfp, "lakhs", timed=True, who=person)
    # A unit has a time, a time has a unit, and a setter has a time.
    with pytest.raises(IntegrityError, match="ck_document_amount_unit_set"):
        unit(workbook, "lakhs", timed=False, who=None)
    with pytest.raises(IntegrityError, match="ck_document_amount_unit_set"):
        unit(workbook, None, timed=True, who=None)
    with pytest.raises(IntegrityError, match="ck_document_amount_unit_set"):
        unit(workbook, None, timed=False, who=person)
    with pytest.raises(IntegrityError, match="fk_documents_amount_unit_set_by"):
        unit(workbook, "lakhs", timed=True, who=uuid.uuid4())

    # A change of kind away from a workbook has to clear the unit with it.
    unit(workbook, "crores", timed=True, who=person)
    with pytest.raises(IntegrityError, match="ck_document_amount_unit_kind"):
        _set(scratch, "documents", workbook, "doc_type = 'annexure'")
    scratch.execute("DELETE FROM users WHERE id = :id", {"id": person})
    assert scratch.rows(
        "SELECT amount_unit, amount_unit_set_by, amount_unit_set_at IS NOT NULL AS timed "
        "FROM documents WHERE id = :id",
        {"id": workbook},
    ) == [{"amount_unit": "crores", "amount_unit_set_by": None, "timed": True}]
    _set(
        scratch,
        "documents",
        workbook,
        "doc_type = 'annexure', amount_unit = NULL, amount_unit_set_at = NULL",
    )


def test_downgrade_refuses_a_bid_document_of_another_kind_and_otherwise_goes_down_and_up(
    scratch: Scratch,
):
    bid = _bid(scratch)
    on_workbook = _requirement_on(scratch, bid, "pricing_workbook")
    on_rfp = _requirement_on(scratch, bid, "rfp")
    # A library resume is not a bid's document: it never stops a downgrade.
    _document(scratch, bid, "resume", library=True)

    command.upgrade(scratch.cfg, AFTER)
    assert ADDED_CONSTRAINTS <= _constraints(scratch)
    assert _marks(scratch) == {on_workbook: "not_a_source", on_rfp: None}

    # The code before 059 would read a bid's resume as tender text: refused,
    # and nothing moved.
    resume = _document(scratch, bid, "resume")
    with pytest.raises(RuntimeError, match="refusing to downgrade 059_document_kinds: 1 bid "):
        command.downgrade(scratch.cfg, BEFORE)
    assert _version(scratch) == AFTER
    assert ADDED_REQUIREMENT_COLUMNS <= _columns(scratch, "requirements")
    bidder = _document(scratch, bid, "bidder_document")
    with pytest.raises(RuntimeError, match="refusing to downgrade 059_document_kinds: 2 bid "):
        command.downgrade(scratch.cfg, BEFORE)
    assert _version(scratch) == AFTER

    # A person corrects both kinds; one of the six is no reason to refuse.
    person = _user(scratch)
    for document in (resume, bidder):
        _set(
            scratch,
            "documents",
            document,
            "doc_type = 'annexure', kind_set_by = :who, kind_set_at = now()",
            who=person,
        )

    command.downgrade(scratch.cfg, BEFORE)

    assert _version(scratch) == BEFORE
    assert not ADDED_DOCUMENT_COLUMNS & _columns(scratch, "documents")
    assert not ADDED_REQUIREMENT_COLUMNS & _columns(scratch, "requirements")
    assert not ADDED_CONSTRAINTS & _constraints(scratch)
    assert _index(scratch, ADDED_INDEX) is None
    # The kind a person set stays; who set it is gone with the column.
    assert scratch.rows("SELECT doc_type FROM documents WHERE id = :id", {"id": resume}) == [
        {"doc_type": "annexure"}
    ]

    command.upgrade(scratch.cfg, AFTER)

    assert _version(scratch) == AFTER
    assert _marks(scratch) == {on_workbook: "not_a_source", on_rfp: None}
    assert scratch.rows("SELECT count(kind_set_by) AS setters FROM documents") == [{"setters": 0}]
