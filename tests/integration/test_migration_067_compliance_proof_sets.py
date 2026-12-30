"""Migration 067 on a real database at 066 that holds answers and their proof.

- Every link an answer had is in both sets afterwards: nothing stored says
  which answer cited it, so nothing is guessed. No default is left, so a
  writer has to say which set it means.
- The database refuses a link in neither set.
- Downgrade keeps every row, also one that only TenderOS's latest answer
  cites, and upgrade runs again and puts every row in both sets.

Built like test_migration_066_why_a_check_failed.py: a scratch database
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

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
BEFORE = "066_why_a_check_failed"
AFTER = "067_compliance_proof_sets"
SETS = {"in_effect", "cited_by_latest"}
CHECK = "ck_compliance_evidence_in_a_set"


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
    name = f"migration_067_{uuid.uuid4().hex[:8]}"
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


def _answer(db: Scratch, tender: uuid.UUID, chunk: uuid.UUID, decided_by: str) -> uuid.UUID:
    requirement, entry = uuid.uuid4(), uuid.uuid4()
    db.execute(
        "INSERT INTO requirements (id, tender_id, display_code, requirement_text, "
        "normalized_text, category, mandatory, source_chunk_id, content_fingerprint) VALUES "
        "(:id, :tender, :code, 'Clause.', 'clause.', 'technical', true, :chunk, :print)",
        {
            "id": requirement,
            "tender": tender,
            "code": f"TEC-{requirement.hex[:6]}",
            "chunk": chunk,
            "print": uuid.uuid4().hex,
        },
    )
    db.execute(
        "INSERT INTO compliance_entries (id, requirement_id, status, automated_status, "
        "decided_by) VALUES (:id, :requirement, 'fully_compliant', 'non_compliant', :by)",
        {"id": entry, "requirement": requirement, "by": decided_by},
    )
    return entry


@dataclass(frozen=True)
class Answers:
    """TenderOS's answer with two links, a person's with one of them, and
    one with none."""

    tenderos: uuid.UUID
    person: uuid.UUID
    bare: uuid.UUID
    links: tuple[uuid.UUID, uuid.UUID]


@pytest.fixture
def answers(scratch: Scratch) -> Answers:
    """Written at 066, by the SQL of 066."""
    org, tender, document, chunk = (uuid.uuid4() for _ in range(4))
    scratch.execute(
        "INSERT INTO organizations (id, name) VALUES (:id, 'Migration Org')", {"id": org}
    )
    scratch.execute(
        "INSERT INTO tenders (id, organization_id, name) VALUES (:id, :org, 'Migration Bid')",
        {"id": tender, "org": org},
    )
    scratch.execute(
        "INSERT INTO documents (id, tender_id, side, doc_type, filename, storage_key, sha256, "
        "mime_type, file_size_bytes) VALUES (:id, :tender, 'client', 'rfp', 'rfp.txt', :key, "
        ":sha, 'text/plain', 1)",
        {"id": document, "tender": tender, "key": f"test/{document}", "sha": uuid.uuid4().hex},
    )
    scratch.execute(
        "INSERT INTO document_chunks (id, document_id, chunk_index, chunk_text, normalized_text, "
        "content_hash) VALUES (:id, :document, 0, 'Clause.', 'clause.', :hash)",
        {"id": chunk, "document": document, "hash": uuid.uuid4().hex},
    )
    links = (uuid.uuid4(), uuid.uuid4())
    for link in links:
        scratch.execute(
            "INSERT INTO evidence_links (id, tender_id, source_chunk_id, source_kind, "
            "content_fingerprint) VALUES (:id, :tender, :chunk, 'document_excerpt', :print)",
            {"id": link, "tender": tender, "chunk": chunk, "print": uuid.uuid4().hex},
        )
    made = Answers(
        tenderos=_answer(scratch, tender, chunk, "analysis"),
        person=_answer(scratch, tender, chunk, "reviewer"),
        bare=_answer(scratch, tender, chunk, "analysis"),
        links=links,
    )
    for entry, link in (
        (made.tenderos, links[0]),
        (made.tenderos, links[1]),
        (made.person, links[0]),
    ):
        scratch.execute(
            "INSERT INTO compliance_evidence (compliance_entry_id, evidence_link_id) "
            "VALUES (:entry, :link)",
            {"entry": entry, "link": link},
        )
    return made


def _pairs(db: Scratch) -> set[tuple[uuid.UUID, uuid.UUID]]:
    rows = db.rows(
        "SELECT compliance_entry_id AS e, evidence_link_id AS l FROM compliance_evidence"
    )
    return {(row["e"], row["l"]) for row in rows}


def _sets(db: Scratch) -> dict[tuple[uuid.UUID, uuid.UUID], tuple[bool, bool]]:
    rows = db.rows(
        "SELECT compliance_entry_id AS e, evidence_link_id AS l, in_effect, cited_by_latest "
        "FROM compliance_evidence"
    )
    return {(row["e"], row["l"]): (row["in_effect"], row["cited_by_latest"]) for row in rows}


def _columns(db: Scratch) -> dict[str, tuple[str, str | None]]:
    """The new columns there are: whether each may be null, and its default."""
    rows = db.rows(
        "SELECT column_name, is_nullable, column_default FROM information_schema.columns "
        "WHERE table_name = 'compliance_evidence'"
    )
    return {
        row["column_name"]: (row["is_nullable"], row["column_default"])
        for row in rows
        if row["column_name"] in SETS
    }


def _has_the_check(db: Scratch) -> bool:
    return bool(db.rows("SELECT 1 FROM pg_constraint WHERE conname = :name", {"name": CHECK}))


def _put(db: Scratch, entry: uuid.UUID, link: uuid.UUID, in_effect: bool, latest: bool) -> None:
    db.execute(
        "UPDATE compliance_evidence SET in_effect = :a, cited_by_latest = :b "
        "WHERE compliance_entry_id = :entry AND evidence_link_id = :link",
        {"a": in_effect, "b": latest, "entry": entry, "link": link},
    )


def test_every_link_an_answer_had_is_in_both_sets(scratch: Scratch, answers: Answers):
    before = _pairs(scratch)
    assert len(before) == 3

    command.upgrade(scratch.cfg, AFTER)

    assert _sets(scratch) == {pair: (True, True) for pair in before}
    assert _columns(scratch) == {name: ("NO", None) for name in SETS}
    # So a row that names no set is refused, not put in one by default.
    with pytest.raises(IntegrityError, match="in_effect"):
        scratch.execute(
            "INSERT INTO compliance_evidence (compliance_entry_id, evidence_link_id) "
            "VALUES (:entry, :link)",
            {"entry": answers.bare, "link": answers.links[0]},
        )


def test_a_link_is_in_one_set_or_both_and_never_in_neither(scratch: Scratch, answers: Answers):
    command.upgrade(scratch.cfg, AFTER)
    pair = (answers.person, answers.links[0])

    for in_effect, latest in ((True, False), (False, True), (True, True)):
        _put(scratch, *pair, in_effect, latest)
        assert _sets(scratch)[pair] == (in_effect, latest)
    with pytest.raises(IntegrityError, match=CHECK):
        _put(scratch, *pair, False, False)


def test_down_keeps_every_row_and_up_again_puts_them_in_both(scratch: Scratch, answers: Answers):
    command.upgrade(scratch.cfg, AFTER)
    # As 067's code leaves them: one proof only the person's answer rests on,
    # one only TenderOS's latest cites.
    _put(scratch, answers.tenderos, answers.links[0], True, False)
    _put(scratch, answers.tenderos, answers.links[1], False, True)
    rows = _pairs(scratch)

    command.downgrade(scratch.cfg, BEFORE)

    assert scratch.rows("SELECT version_num AS v FROM alembic_version") == [{"v": BEFORE}]
    assert _columns(scratch) == {}
    assert not _has_the_check(scratch)
    assert _pairs(scratch) == rows
    # 066's code writes again.
    scratch.execute(
        "INSERT INTO compliance_evidence (compliance_entry_id, evidence_link_id) "
        "VALUES (:entry, :link)",
        {"entry": answers.bare, "link": answers.links[0]},
    )

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.rows("SELECT version_num AS v FROM alembic_version") == [{"v": AFTER}]
    assert _has_the_check(scratch)
    assert _sets(scratch) == {
        pair: (True, True) for pair in rows | {(answers.bare, answers.links[0])}
    }
