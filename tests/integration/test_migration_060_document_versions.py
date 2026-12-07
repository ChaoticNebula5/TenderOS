"""Migration 060 on a real database at 059 (PR 57b).

- documents: superseded_at, only on a bid document; a bid document has a
  version above 1 exactly when it has a predecessor (the library's resume
  chain is not held to that); one successor per bid document; the
  content-hash rule covers current documents only.
- document_chunks: retired_at, only on a parsed chunk, which then has no
  vector; readiness's index of unread chunks leaves retired ones out; no
  check stops the reconcile parking a chunk at a negative index.
- requirements: the source mark's three reasons. document_ingestion_runs:
  BEING_READ.
- Three foreign keys refuse a delete of what they point at, and a delete of
  a whole bid or organisation still succeeds (NO ACTION is checked at the
  end of the statement, after its cascades). Their two lookups exist.
- Downgrade refuses, with counts, while the schema before 060 could not
  hold what is stored; otherwise it restores 059 and upgrade runs again.

Built like test_migration_059_document_kinds.py: a scratch database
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
BEFORE = "059_document_kinds"
AFTER = "060_document_versions"

# A pgvector literal of the model's width.
VECTOR = "[" + ",".join(["0.5"] * 384) + "]"

# (constraint, table, ON DELETE at 059) as pg_constraint.confdeltype spells it:
# c cascade, n set null, a no action, r restrict.
REFUSING_KEYS = {
    "requirement_citations_chunk_id_fkey": "c",
    "evidence_links_source_chunk_id_fkey": "n",
    "pricing_findings_pricing_document_id_fkey": "n",
}
ADDED_CONSTRAINTS = {
    "ck_document_superseded_on_bid",
    "ck_document_version_chain",
    "ck_document_chunk_retired_parsed",
    "ck_document_chunk_retired_no_vector",
}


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
    name = f"migration_060_{uuid.uuid4().hex[:8]}"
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


def _document(
    db: Scratch,
    bid: Bid,
    kind: str = "rfp",
    *,
    library: bool = False,
    version: int = 1,
    supersedes: uuid.UUID | None = None,
    sha: str | None = None,
) -> uuid.UUID:
    document = uuid.uuid4()
    db.execute(
        "INSERT INTO documents (id, tender_id, organization_id, side, doc_type, filename, "
        "storage_key, sha256, version, supersedes_document_id) VALUES (:id, :tender, :org, "
        ":side, :kind, 'file.bin', :key, :sha, :version, :supersedes)",
        {
            "id": document,
            "tender": None if library else bid.tender,
            "org": bid.org if library else None,
            "side": "company" if library else "client",
            "kind": kind,
            "key": f"test/{document.hex}",
            "sha": sha or document.hex,
            "version": version,
            "supersedes": supersedes,
        },
    )
    return document


def _chunk(
    db: Scratch, document: uuid.UUID, *, index: int = 0, origin: str = "parsed"
) -> uuid.UUID:
    chunk = uuid.uuid4()
    db.execute(
        "INSERT INTO document_chunks (id, document_id, chunk_index, origin, chunk_text, "
        "normalized_text, content_hash, embedding) VALUES (:id, :doc, :index, :origin, "
        "'Text.', 'Text.', :h, CAST(:vector AS vector))",
        {
            "id": chunk,
            "doc": document,
            "index": index,
            "origin": origin,
            "h": chunk.hex,
            "vector": VECTOR,
        },
    )
    return chunk


def _requirement(db: Scratch, bid: Bid, chunk: uuid.UUID) -> uuid.UUID:
    requirement = uuid.uuid4()
    db.execute(
        "INSERT INTO requirements (id, tender_id, display_code, requirement_text, "
        "normalized_text, category, mandatory, source_chunk_id, content_fingerprint) "
        "VALUES (:id, :tender, :code, 'Text.', 'Text.', 'other', true, :chunk, :fp)",
        {
            "id": requirement,
            "tender": bid.tender,
            "code": f"REQ-{requirement.hex[:6]}",
            "chunk": chunk,
            "fp": requirement.hex,
        },
    )
    return requirement


def _citation(db: Scratch, requirement: uuid.UUID, chunk: uuid.UUID) -> None:
    db.execute(
        "INSERT INTO requirement_citations (requirement_id, chunk_id) VALUES (:r, :c)",
        {"r": requirement, "c": chunk},
    )


def _evidence_link(db: Scratch, bid: Bid, chunk: uuid.UUID) -> uuid.UUID:
    """A pricing finding's note: a document excerpt with no knowledge item."""
    link = uuid.uuid4()
    db.execute(
        "INSERT INTO evidence_links (id, tender_id, source_chunk_id, source_kind, excerpt, "
        "verified, validity_status, content_fingerprint) VALUES (:id, :tender, :chunk, "
        "'document_excerpt', 'Note.', true, 'valid', :fp)",
        {"id": link, "tender": bid.tender, "chunk": chunk, "fp": link.hex},
    )
    return link


def _sheet(db: Scratch, bid: Bid, document: uuid.UUID) -> uuid.UUID:
    sheet = uuid.uuid4()
    db.execute(
        "INSERT INTO pricing_documents (id, tender_id, document_id, sheet_name) "
        "VALUES (:id, :tender, :doc, 'Prices')",
        {"id": sheet, "tender": bid.tender, "doc": document},
    )
    return sheet


def _finding(db: Scratch, bid: Bid, sheet: uuid.UUID | None) -> uuid.UUID:
    finding = uuid.uuid4()
    db.execute(
        "INSERT INTO pricing_findings (id, tender_id, finding_type, pricing_document_id, note, "
        "content_fingerprint) VALUES (:id, :tender, 'wrong_total', :sheet, 'Note.', :fp)",
        {"id": finding, "tender": bid.tender, "sheet": sheet, "fp": finding.hex},
    )
    return finding


def _run(db: Scratch, document: uuid.UUID, status: str, code: str | None) -> None:
    db.execute(
        "INSERT INTO document_ingestion_runs (id, document_id, status, parser_version, "
        "error_code) VALUES (:id, :doc, :status, :parser, :code)",
        {
            "id": uuid.uuid4(),
            "doc": document,
            "status": status,
            "parser": uuid.uuid4().hex,
            "code": code,
        },
    )


def _set(db: Scratch, table: str, row: uuid.UUID, assignments: str, **params: object) -> None:
    db.execute(f"UPDATE {table} SET {assignments} WHERE id = :id", {"id": row, **params})


def _columns(db: Scratch, table: str) -> set[str]:
    return {
        row["column_name"]
        for row in db.rows(
            "SELECT column_name FROM information_schema.columns WHERE table_name = :t", {"t": table}
        )
    }


def _constraints(db: Scratch) -> set[str]:
    return {row["conname"] for row in db.rows("SELECT conname FROM pg_constraint")}


def _on_delete(db: Scratch) -> dict[str, str]:
    return {
        row["conname"]: row["confdeltype"]
        for row in db.rows(
            "SELECT conname, confdeltype::text AS confdeltype FROM pg_constraint "
            "WHERE conname = ANY(:names)",
            {"names": list(REFUSING_KEYS)},
        )
    }


def _index(db: Scratch, name: str) -> str | None:
    rows = db.rows("SELECT indexdef FROM pg_indexes WHERE indexname = :n", {"n": name})
    return rows[0]["indexdef"] if rows else None


def _version(db: Scratch) -> str:
    return db.rows("SELECT version_num FROM alembic_version")[0]["version_num"]


def _count(db: Scratch, sql: str, params: dict | None = None) -> int:
    return db.rows(sql, params)[0]["n"]


@dataclass(frozen=True)
class World:
    bid: Bid
    rfp: uuid.UUID
    workbook: uuid.UUID
    rfp_chunk: uuid.UUID
    note_chunk: uuid.UUID
    marked: uuid.UUID
    library_resume: uuid.UUID


def _world(db: Scratch) -> World:
    """Every kind of row 060 touches, made at 059."""
    bid = _bid(db)
    rfp = _document(db, bid, "rfp")
    workbook = _document(db, bid, "pricing_workbook")
    rfp_chunk = _chunk(db, rfp)
    _chunk(db, rfp, index=1)
    workbook_chunk = _chunk(db, workbook)
    note_chunk = _chunk(db, workbook, origin="synthetic")
    requirement = _requirement(db, bid, rfp_chunk)
    _citation(db, requirement, rfp_chunk)
    marked = _requirement(db, bid, workbook_chunk)
    _set(
        db, "requirements", marked, "source_marked_at = now(), source_mark_reason = 'not_a_source'"
    )
    _evidence_link(db, bid, note_chunk)
    sheet = _sheet(db, bid, workbook)
    _finding(db, bid, sheet)
    _finding(db, bid, None)
    # The library's resume replacement writes version 2 with no predecessor
    # when an employee had no resume before.
    library_resume = _document(db, bid, "resume", library=True, version=2)
    return World(bid, rfp, workbook, rfp_chunk, note_chunk, marked, library_resume)


def test_the_upgrade_adds_nothing_set_and_keeps_every_row_as_it_was(scratch: Scratch):
    world = _world(scratch)
    before = {
        table: scratch.rows(f"SELECT * FROM {table} ORDER BY id")
        for table in ("requirements", "evidence_links", "pricing_findings")
    }

    command.upgrade(scratch.cfg, AFTER)

    assert _version(scratch) == AFTER
    assert "superseded_at" in _columns(scratch, "documents")
    assert "retired_at" in _columns(scratch, "document_chunks")
    assert ADDED_CONSTRAINTS <= _constraints(scratch)
    assert (
        _count(scratch, "SELECT count(*) AS n FROM documents WHERE superseded_at IS NOT NULL") == 0
    )
    assert (
        _count(scratch, "SELECT count(*) AS n FROM document_chunks WHERE retired_at IS NOT NULL")
        == 0
    )
    # The 059 mark, every pointer and the library resume are as they were.
    for table, rows in before.items():
        assert scratch.rows(f"SELECT * FROM {table} ORDER BY id") == rows, table
    assert scratch.rows(
        "SELECT source_mark_reason FROM requirements WHERE id = :id", {"id": world.marked}
    ) == [{"source_mark_reason": "not_a_source"}]
    assert scratch.rows(
        "SELECT version, supersedes_document_id FROM documents WHERE id = :id",
        {"id": world.library_resume},
    ) == [{"version": 2, "supersedes_document_id": None}]


def test_a_bid_documents_versions_are_a_line_and_only_bid_documents_are_superseded(
    scratch: Scratch,
):
    world = _world(scratch)
    command.upgrade(scratch.cfg, AFTER)
    bid = world.bid

    with pytest.raises(IntegrityError, match="ck_document_superseded_on_bid"):
        _set(scratch, "documents", world.library_resume, "superseded_at = now()")
    with pytest.raises(IntegrityError, match="ck_document_version_chain"):
        _document(scratch, bid, version=2)
    with pytest.raises(IntegrityError, match="ck_document_version_chain"):
        _document(scratch, bid, version=1, supersedes=world.rfp)

    # A replacement: the new version names the old one, the old one is
    # superseded, and its bytes can come back as a newer version (D9).
    rfp_sha = scratch.rows("SELECT sha256 FROM documents WHERE id = :id", {"id": world.rfp})[0][
        "sha256"
    ]
    _set(scratch, "documents", world.rfp, "superseded_at = now()")
    second = _document(scratch, bid, version=2, supersedes=world.rfp)
    with pytest.raises(IntegrityError, match="uq_document_successor"):
        _document(scratch, bid, version=2, supersedes=world.rfp)
    _set(scratch, "documents", second, "superseded_at = now()")
    _document(scratch, bid, version=3, supersedes=second, sha=rfp_sha)
    # Two current documents with one hash are still refused.
    with pytest.raises(IntegrityError, match="uq_tender_document_hash"):
        _document(scratch, bid, sha=rfp_sha)
    # The library's own chain is not held to the bid's rules.
    _document(scratch, bid, "resume", library=True, version=3, supersedes=world.library_resume)
    _document(scratch, bid, "resume", library=True, version=3, supersedes=world.library_resume)


def test_only_a_parsed_chunk_is_retired_and_it_has_no_vector(scratch: Scratch):
    world = _world(scratch)
    command.upgrade(scratch.cfg, AFTER)

    with pytest.raises(IntegrityError, match="ck_document_chunk_retired_parsed"):
        _set(scratch, "document_chunks", world.note_chunk, "retired_at = now(), embedding = NULL")
    with pytest.raises(IntegrityError, match="ck_document_chunk_retired_no_vector"):
        _set(scratch, "document_chunks", world.rfp_chunk, "retired_at = now()")
    _set(scratch, "document_chunks", world.rfp_chunk, "retired_at = now(), embedding = NULL")
    # Brought back by a later parse: the same row, its vector written again.
    _set(
        scratch,
        "document_chunks",
        world.rfp_chunk,
        "retired_at = NULL, embedding = CAST(:v AS vector)",
        v=VECTOR,
    )

    # The reconcile parks every parsed row at -(index + 1) in one statement;
    # nothing holds an index at 0 or above.
    scratch.execute(
        "UPDATE document_chunks SET chunk_index = -(chunk_index + 1) "
        "WHERE document_id = :doc AND origin = 'parsed'",
        {"doc": world.rfp},
    )
    assert sorted(
        row["chunk_index"]
        for row in scratch.rows(
            "SELECT chunk_index FROM document_chunks WHERE document_id = :doc", {"doc": world.rfp}
        )
    ) == [-2, -1]


def test_the_three_reasons_and_the_being_read_code_are_allowed(scratch: Scratch):
    world = _world(scratch)
    command.upgrade(scratch.cfg, AFTER)

    for reason in ("replaced", "text_gone", "not_a_source"):
        _set(scratch, "requirements", world.marked, "source_mark_reason = :r", r=reason)
    for reason in ("kind_changed", "Replaced", ""):
        with pytest.raises(IntegrityError, match="ck_requirement_source_mark_reason"):
            _set(scratch, "requirements", world.marked, "source_mark_reason = :r", r=reason)

    # A run failed with BEING_READ sits beside a document that stays
    # "parsed": the job writes only the run (its test is
    # test_open_run_document_rules.py), and nothing in the schema ties a
    # run's failure to the document's status, so readiness and the
    # documents read do not show the file as failed.
    _set(scratch, "documents", world.rfp, "parse_status = 'parsed'")
    _run(scratch, world.rfp, "failed", "BEING_READ")
    assert scratch.rows("SELECT parse_status FROM documents WHERE id = :id", {"id": world.rfp}) == [
        {"parse_status": "parsed"}
    ]
    with pytest.raises(IntegrityError, match="ck_document_ingestion_run_error_code"):
        _run(scratch, world.rfp, "failed", "being_read")


def test_a_chunk_or_sheet_that_is_pointed_at_cannot_be_deleted_alone(scratch: Scratch):
    bid = _bid(scratch)
    cited_document = _document(scratch, bid)
    cited = _chunk(scratch, cited_document, index=0)
    primary = _chunk(scratch, cited_document, index=1)
    _citation(scratch, _requirement(scratch, bid, primary), cited)
    noted = _chunk(scratch, _document(scratch, bid, "pricing_workbook"), origin="synthetic")
    _evidence_link(scratch, bid, noted)
    sheet = _sheet(scratch, bid, _document(scratch, bid, "pricing_workbook"))
    _finding(scratch, bid, sheet)
    loose = _chunk(scratch, _document(scratch, bid))
    assert _on_delete(scratch) == REFUSING_KEYS

    command.upgrade(scratch.cfg, AFTER)

    assert _on_delete(scratch) == dict.fromkeys(REFUSING_KEYS, "a")
    with pytest.raises(IntegrityError, match="requirement_citations_chunk_id_fkey"):
        scratch.execute("DELETE FROM document_chunks WHERE id = :id", {"id": cited})
    with pytest.raises(IntegrityError, match="evidence_links_source_chunk_id_fkey"):
        scratch.execute("DELETE FROM document_chunks WHERE id = :id", {"id": noted})
    with pytest.raises(IntegrityError, match="pricing_findings_pricing_document_id_fkey"):
        scratch.execute("DELETE FROM pricing_documents WHERE id = :id", {"id": sheet})
    # Nothing points at this one.
    scratch.execute("DELETE FROM document_chunks WHERE id = :id", {"id": loose})


def test_a_whole_bid_and_a_whole_organisation_can_still_be_deleted(scratch: Scratch):
    """NO ACTION is checked at the end of the statement, after the cascades
    it started, so the pointers go with what they point at, in whatever
    order the cascades run. RESTRICT is checked at once: it would pass or
    fail by that order (here it happens to pass, the pointing rows going
    first), which is why the keys' ON DELETE is read from the catalog in
    the tests around this one and not inferred from this delete."""
    first, second = _world(scratch), _world(scratch)
    command.upgrade(scratch.cfg, AFTER)

    scratch.execute("DELETE FROM tenders WHERE id = :id", {"id": first.bid.tender})
    scratch.execute("DELETE FROM organizations WHERE id = :id", {"id": second.bid.org})

    for table in (
        "document_chunks",
        "requirements",
        "requirement_citations",
        "evidence_links",
        "pricing_documents",
        "pricing_findings",
    ):
        assert _count(scratch, f"SELECT count(*) AS n FROM {table}") == 0, table
    # The first bid's organisation and its library resume are untouched.
    assert scratch.rows("SELECT id FROM documents") == [{"id": first.library_resume}]
    assert scratch.rows("SELECT id FROM organizations") == [{"id": first.bid.org}]


def test_the_indexes_have_their_definitions(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)

    # (unique, table, columns, condition), as pg_indexes prints each.
    indexes = {
        "idx_document_chunks_unextracted": (
            False,
            "document_chunks",
            "document_id",
            "(extracted_by_task_id IS NULL) AND (origin = 'parsed'::text) AND (retired_at IS NULL)",
        ),
        "idx_evidence_links_source_chunk": (
            False,
            "evidence_links",
            "source_chunk_id",
            "source_chunk_id IS NOT NULL",
        ),
        "idx_pricing_findings_pricing_document": (
            False,
            "pricing_findings",
            "pricing_document_id",
            "pricing_document_id IS NOT NULL",
        ),
        "uq_document_successor": (
            True,
            "documents",
            "supersedes_document_id",
            "(supersedes_document_id IS NOT NULL) AND (tender_id IS NOT NULL)",
        ),
        "uq_tender_document_hash": (
            True,
            "documents",
            "tender_id, sha256",
            "(tender_id IS NOT NULL) AND (superseded_at IS NULL)",
        ),
    }
    expected = {
        name: (
            f"CREATE {'UNIQUE ' if unique else ''}INDEX {name} ON public.{table} "
            f"USING btree ({columns}) WHERE ({condition})"
        )
        for name, (unique, table, columns, condition) in indexes.items()
    }
    assert {name: _index(scratch, name) for name in expected} == expected


@pytest.mark.parametrize(
    ("held", "message"),
    [
        ("superseded", "1 superseded document"),
        ("retired", "1 retired chunk"),
        ("text_gone", "1 requirement(s) marked replaced or text_gone"),
        ("being_read", "1 ingestion run(s) failed with BEING_READ"),
    ],
)
def test_the_downgrade_refuses_while_the_old_schema_could_not_hold_a_row(
    scratch: Scratch, held: str, message: str
):
    world = _world(scratch)
    command.upgrade(scratch.cfg, AFTER)
    if held == "superseded":
        _set(scratch, "documents", world.rfp, "superseded_at = now()")
    elif held == "retired":
        _set(scratch, "document_chunks", world.rfp_chunk, "retired_at = now(), embedding = NULL")
    elif held == "text_gone":
        _set(scratch, "requirements", world.marked, "source_mark_reason = 'text_gone'")
    else:
        _run(scratch, world.rfp, "failed", "BEING_READ")

    with pytest.raises(RuntimeError, match="refusing to downgrade 060_document_versions") as info:
        command.downgrade(scratch.cfg, BEFORE)

    assert message in str(info.value)
    # Counts only: no id of any row.
    assert world.rfp.hex not in str(info.value) and str(world.rfp) not in str(info.value)
    assert _version(scratch) == AFTER


def test_the_downgrade_restores_059_and_the_upgrade_runs_again(scratch: Scratch):
    world = _world(scratch)
    command.upgrade(scratch.cfg, AFTER)

    command.downgrade(scratch.cfg, BEFORE)

    assert _version(scratch) == BEFORE
    assert "superseded_at" not in _columns(scratch, "documents")
    assert "retired_at" not in _columns(scratch, "document_chunks")
    assert not (ADDED_CONSTRAINTS & _constraints(scratch))
    assert _on_delete(scratch) == REFUSING_KEYS
    assert _index(scratch, "uq_document_successor") is None
    assert _index(scratch, "idx_evidence_links_source_chunk") is None
    assert _index(scratch, "idx_pricing_findings_pricing_document") is None
    assert _index(scratch, "uq_tender_document_hash").endswith("WHERE (tender_id IS NOT NULL)")
    assert _index(scratch, "idx_document_chunks_unextracted").endswith(
        "WHERE ((extracted_by_task_id IS NULL) AND (origin = 'parsed'::text))"
    )
    with pytest.raises(IntegrityError, match="ck_requirement_source_mark_reason"):
        _set(scratch, "requirements", world.marked, "source_mark_reason = 'text_gone'")
    with pytest.raises(IntegrityError, match="ck_document_ingestion_run_error_code"):
        _run(scratch, world.rfp, "failed", "BEING_READ")

    command.upgrade(scratch.cfg, AFTER)
    assert _version(scratch) == AFTER
    assert _on_delete(scratch) == dict.fromkeys(REFUSING_KEYS, "a")
