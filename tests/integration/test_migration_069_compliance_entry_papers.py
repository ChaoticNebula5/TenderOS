"""Migration 069 on a real database at 068 that holds an answer and two of the
company's papers.

- The answer of before gets no row: no paper was read for it.
- The database refuses a second row for a pair, a row in neither set, and one
  that does not say which set it means. An answer's rows go with it, and a
  paper that was read for one cannot be deleted.
- Downgrade is refused while a row names a money paper, for each of their
  kinds, because the code of before would show the answer's sentence to every
  member. Its message has a count and no name.
- With only an ordinary paper it drops the table and keeps every answer, and
  upgrade runs again.

Built like test_migration_068_compliance_lowered_question.py: a scratch
database upgraded with real Alembic, helpers copied (this codebase's
convention for tests). Every value is made up. Slower than a typical test:
each one runs the whole migration history.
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
BEFORE = "068_compliance_lowered_question"
AFTER = "069_compliance_entry_papers"
# Written out, not read from the code: what the downgrade has to stop at.
MONEY_KINDS = (
    "audited_accounts",
    "turnover_certificate",
    "bank_guarantee",
    "tax_paper",
    "company_unsorted",
)
SENTENCE = "TenderOS: turnover averaged Rs 31,47,82,906."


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
    name = f"migration_069_{uuid.uuid4().hex[:8]}"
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
    """An answer on a bid, and two papers in the company's library."""

    entry: uuid.UUID
    accounts: uuid.UUID
    policy: uuid.UUID


@pytest.fixture
def rows(scratch: Scratch) -> Rows:
    """Written at 068, by the SQL of 068."""
    org, tender, rfp, chunk, requirement, entry = (uuid.uuid4() for _ in range(6))
    accounts, policy = uuid.uuid4(), uuid.uuid4()
    scratch.execute(
        "INSERT INTO organizations (id, name) VALUES (:id, 'Migration Org')", {"id": org}
    )
    scratch.execute(
        "INSERT INTO tenders (id, organization_id, name) VALUES (:id, :org, 'Migration Bid')",
        {"id": tender, "org": org},
    )
    for document, on, side, kind in (
        (rfp, "tender_id", "client", "rfp"),
        (accounts, "organization_id", "company", "audited_accounts"),
        (policy, "organization_id", "company", "company_policy"),
    ):
        scratch.execute(
            f"INSERT INTO documents (id, {on}, side, doc_type, filename, storage_key, sha256, "
            "mime_type, file_size_bytes) VALUES (:id, :owner, :side, :kind, 'made-up.txt', :key, "
            ":sha, 'text/plain', 1)",
            {
                "id": document,
                "owner": tender if on == "tender_id" else org,
                "side": side,
                "kind": kind,
                "key": f"test/{document}",
                "sha": uuid.uuid4().hex,
            },
        )
    scratch.execute(
        "INSERT INTO document_chunks (id, document_id, chunk_index, chunk_text, normalized_text, "
        "content_hash) VALUES (:id, :document, 0, 'Clause.', 'clause.', :hash)",
        {"id": chunk, "document": rfp, "hash": uuid.uuid4().hex},
    )
    scratch.execute(
        "INSERT INTO requirements (id, tender_id, display_code, requirement_text, "
        "normalized_text, category, mandatory, source_chunk_id, content_fingerprint) VALUES "
        "(:id, :tender, 'ELG-001', 'Clause.', 'clause.', 'eligibility', true, :chunk, :print)",
        {"id": requirement, "tender": tender, "chunk": chunk, "print": uuid.uuid4().hex},
    )
    scratch.execute(
        "INSERT INTO compliance_entries (id, requirement_id, status, automated_status, "
        "decided_by, reasoning_summary) VALUES (:id, :requirement, 'non_compliant', "
        "'non_compliant', 'analysis', :sentence)",
        {"id": entry, "requirement": requirement, "sentence": SENTENCE},
    )
    return Rows(entry=entry, accounts=accounts, policy=policy)


def _read_for(
    db: Scratch,
    entry: uuid.UUID,
    document: uuid.UUID,
    in_effect: bool | None = True,
    latest: bool | None = True,
) -> None:
    db.execute(
        "INSERT INTO compliance_entry_papers (compliance_entry_id, document_id, in_effect, "
        "read_for_latest) VALUES (:entry, :document, :in_effect, :latest)",
        {"entry": entry, "document": document, "in_effect": in_effect, "latest": latest},
    )


def _papers(db: Scratch) -> set[uuid.UUID]:
    found = db.rows("SELECT document_id FROM compliance_entry_papers")
    return {row["document_id"] for row in found}


def _head(db: Scratch) -> str:
    [row] = db.rows("SELECT version_num FROM alembic_version")
    return row["version_num"]


def test_nothing_is_said_of_the_answers_there_are_and_the_database_keeps_the_rule(
    scratch: Scratch, rows: Rows
):
    command.upgrade(scratch.cfg, AFTER)

    assert _papers(scratch) == set()

    _read_for(scratch, rows.entry, rows.accounts, in_effect=True, latest=False)
    with pytest.raises(IntegrityError, match="uq_compliance_entry_paper"):
        _read_for(scratch, rows.entry, rows.accounts, in_effect=False, latest=True)
    with pytest.raises(IntegrityError, match="ck_compliance_entry_paper_in_a_set"):
        _read_for(scratch, rows.entry, rows.policy, in_effect=False, latest=False)
    for in_effect, latest in ((None, True), (True, None)):
        with pytest.raises(IntegrityError, match="null value"):
            _read_for(scratch, rows.entry, rows.policy, in_effect, latest)
    with pytest.raises(IntegrityError, match="compliance_entry_papers"):
        scratch.execute("DELETE FROM documents WHERE id = :id", {"id": rows.accounts})
    assert _papers(scratch) == {rows.accounts}

    scratch.execute("DELETE FROM compliance_entries WHERE id = :id", {"id": rows.entry})
    assert _papers(scratch) == set()


def test_down_stops_at_a_money_paper_and_drops_the_table_without_one(scratch: Scratch, rows: Rows):
    command.upgrade(scratch.cfg, AFTER)
    _read_for(scratch, rows.entry, rows.accounts, in_effect=False, latest=True)
    _read_for(scratch, rows.entry, rows.policy)

    for kind in MONEY_KINDS:
        scratch.execute(
            "UPDATE documents SET doc_type = :kind WHERE id = :id",
            {"kind": kind, "id": rows.accounts},
        )
        with pytest.raises(RuntimeError, match=r"refusing to downgrade .*: 1 answer") as refused:
            command.downgrade(scratch.cfg, BEFORE)
        said = str(refused.value)
        assert str(rows.entry) not in said and "made-up" not in said, kind
        assert (_head(scratch), len(_papers(scratch))) == (AFTER, 2), kind

    # It was a policy after all, so nothing the older code shows is closed.
    scratch.execute(
        "UPDATE documents SET doc_type = 'company_policy' WHERE id = :id", {"id": rows.accounts}
    )
    command.downgrade(scratch.cfg, BEFORE)

    assert _head(scratch) == BEFORE
    assert scratch.rows("SELECT to_regclass('compliance_entry_papers') AS t") == [{"t": None}]
    kept = scratch.rows("SELECT id, reasoning_summary AS says FROM compliance_entries")
    assert kept == [{"id": rows.entry, "says": SENTENCE}]

    command.upgrade(scratch.cfg, AFTER)

    assert (_head(scratch), _papers(scratch)) == (AFTER, set())
