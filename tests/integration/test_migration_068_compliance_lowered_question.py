"""Migration 068 on a real database at 067 that holds answers and questions.

- Each question says who raised it: a compliance answer when it names a
  requirement and its reason opens the way that writer opens every reason,
  else the extraction. No default is left, so a writer has to say.
- An answer of before says neither why it was lowered nor what it asks:
  neither was stored, so nothing is guessed.
- The database refuses a code it does not know, and deleting a question
  leaves its answer.
- Downgrade keeps every row, and upgrade runs again with the same result.

Built like test_migration_067_compliance_proof_sets.py: a scratch database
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
BEFORE = "067_compliance_proof_sets"
AFTER = "068_compliance_lowered_question"
RAISED = "Raised by compliance analysis: "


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
    name = f"migration_068_{uuid.uuid4().hex[:8]}"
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
class Rows:
    """One requirement with TenderOS's answer, and the bid's questions by
    who raised each."""

    tender: uuid.UUID
    requirement: uuid.UUID
    entry: uuid.UUID
    by_compliance: uuid.UUID
    by_extraction: set[uuid.UUID]


def _ask(
    db: Scratch,
    tender: uuid.UUID,
    requirement: uuid.UUID | None,
    reason: str | None,
    status: str = "open",
) -> uuid.UUID:
    """A question, by the SQL of 067."""
    question = uuid.uuid4()
    db.execute(
        "INSERT INTO clarification_items (id, tender_id, requirement_id, question, reason, "
        "status, content_fingerprint) VALUES "
        "(:id, :tender, :requirement, 'Which one?', :reason, :status, :print)",
        {
            "id": question,
            "tender": tender,
            "requirement": requirement,
            "reason": reason,
            "status": status,
            "print": uuid.uuid4().hex,
        },
    )
    return question


@pytest.fixture
def rows(scratch: Scratch) -> Rows:
    """Written at 067, by the SQL of 067."""
    org, tender, document, chunk, requirement, entry = (uuid.uuid4() for _ in range(6))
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
    scratch.execute(
        "INSERT INTO requirements (id, tender_id, display_code, requirement_text, "
        "normalized_text, category, mandatory, source_chunk_id, content_fingerprint) VALUES "
        "(:id, :tender, 'TEC-001', 'Clause.', 'clause.', 'technical', true, :chunk, :print)",
        {"id": requirement, "tender": tender, "chunk": chunk, "print": uuid.uuid4().hex},
    )
    scratch.execute(
        "INSERT INTO compliance_entries (id, requirement_id, status, automated_status, "
        "decided_by) VALUES (:id, :requirement, 'evidence_unavailable', 'evidence_unavailable', "
        "'analysis')",
        {"id": entry, "requirement": requirement},
    )
    return Rows(
        tender=tender,
        requirement=requirement,
        entry=entry,
        by_compliance=_ask(scratch, tender, requirement, RAISED + "no proof."),
        by_extraction={
            _ask(scratch, tender, None, "The document gives two years."),
            _ask(scratch, tender, None, None),
            # Its reason happens to open the same way: it names no
            # requirement, and the compliance writer always does.
            _ask(scratch, tender, None, RAISED + "in the document itself."),
            _ask(scratch, tender, requirement, "Written by hand."),
        },
    )


def _raised_by(db: Scratch) -> dict[uuid.UUID, str]:
    found = db.rows("SELECT id, raised_by FROM clarification_items")
    return {r["id"]: r["raised_by"] for r in found}


def _columns(db: Scratch) -> dict[str, tuple[str, str | None]]:
    """The new columns there are: whether each may be null, and its default."""
    found = db.rows(
        "SELECT column_name, is_nullable, column_default FROM information_schema.columns "
        "WHERE (table_name, column_name) IN (('compliance_entries', 'automated_lowered_because'), "
        "('compliance_entries', 'asked_clarification_id'), ('clarification_items', 'raised_by'))"
    )
    return {r["column_name"]: (r["is_nullable"], r["column_default"]) for r in found}


def _answer(db: Scratch, rows: Rows) -> dict:
    (answer,) = db.rows(
        "SELECT automated_lowered_because AS code, asked_clarification_id AS asks "
        "FROM compliance_entries WHERE id = :id",
        {"id": rows.entry},
    )
    return answer


def test_what_the_rows_of_before_get(scratch: Scratch, rows: Rows):
    command.upgrade(scratch.cfg, AFTER)

    assert _raised_by(scratch) == {
        rows.by_compliance: "compliance",
        **dict.fromkeys(rows.by_extraction, "extraction"),
    }
    assert _answer(scratch, rows) == {"code": None, "asks": None}
    assert _columns(scratch) == {
        "automated_lowered_because": ("YES", None),
        "asked_clarification_id": ("YES", None),
        "raised_by": ("NO", None),
    }
    # So a question that names no writer is refused, not given to one.
    with pytest.raises(IntegrityError, match="raised_by"):
        _ask(scratch, rows.tender, None, None)


def test_what_the_database_refuses_and_what_a_deleted_question_leaves(scratch: Scratch, rows: Rows):
    command.upgrade(scratch.cfg, AFTER)

    for code in ("none_cited", "expired", "unverified", "withdrawn", "none_valid", None):
        scratch.execute("UPDATE compliance_entries SET automated_lowered_because = :c", {"c": code})
    with pytest.raises(IntegrityError, match="ck_compliance_entry_automated_lowered_because"):
        scratch.execute("UPDATE compliance_entries SET automated_lowered_because = 'too_old'")
    with pytest.raises(IntegrityError, match="ck_clarification_item_raised_by"):
        scratch.execute("UPDATE clarification_items SET raised_by = 'a person'")

    scratch.execute(
        "UPDATE compliance_entries SET automated_lowered_because = 'only_part_valid', "
        "asked_clarification_id = :question",
        {"question": rows.by_compliance},
    )
    scratch.execute(
        "DELETE FROM clarification_items WHERE id = :question", {"question": rows.by_compliance}
    )
    assert _answer(scratch, rows) == {"code": "only_part_valid", "asks": None}


def test_down_keeps_every_row_and_up_again_says_the_same(scratch: Scratch, rows: Rows):
    command.upgrade(scratch.cfg, AFTER)
    raised_by = _raised_by(scratch)
    scratch.execute(
        "UPDATE compliance_entries SET automated_lowered_because = 'expired', "
        "asked_clarification_id = :question",
        {"question": rows.by_compliance},
    )
    # As 068's code leaves a question that is no longer asked.
    scratch.execute(
        "UPDATE clarification_items SET status = 'closed' WHERE id = :question",
        {"question": rows.by_compliance},
    )

    command.downgrade(scratch.cfg, BEFORE)

    assert scratch.rows("SELECT version_num AS v FROM alembic_version") == [{"v": BEFORE}]
    assert _columns(scratch) == {}
    statuses = scratch.rows("SELECT id, status FROM clarification_items")
    assert {r["id"]: r["status"] for r in statuses} == {
        rows.by_compliance: "closed",
        **dict.fromkeys(rows.by_extraction, "open"),
    }
    # 067's code writes again.
    later = _ask(scratch, rows.tender, rows.requirement, RAISED + "no proof.")

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.rows("SELECT version_num AS v FROM alembic_version") == [{"v": AFTER}]
    assert _raised_by(scratch) == {**raised_by, later: "compliance"}
    assert _answer(scratch, rows) == {"code": None, "asks": None}
