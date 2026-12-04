"""Migration 056 on a real database at 055 (PR 52, decision 0148): who last
edited a proposal section, and when.

- Upgrade fills each section row from the newest person's
  proposal_section_edit audit row naming it: that row's time, and its
  person while that user exists (else the time alone, as ON DELETE SET NULL
  leaves it afterwards). An agent's row, an older edit and another
  section's edit do not count; a section never edited keeps neither.
- ck_proposal_section_last_edit refuses an editor with no time; a time with
  no editor is allowed. Deleting the editor's user keeps the time.
- uq_audit_task_completed: one task_completed row per task, other actions
  unlimited, and the history's once-per-task check (EXISTS on the action and
  the task) planned on it.
- Downgrade drops all of it, and upgrade runs again.

Built like test_migration_055_run_step_and_task_progress.py: a scratch
database upgraded with real Alembic, helpers copied (this codebase's
convention for tests). Every value is fake. Slower than a typical test: each
one runs the whole migration history.
"""

import re
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from tenderos_backend.core.config import settings

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
BEFORE = "055_run_step_and_task_progress"
AFTER = "056_section_last_edit"
T0 = datetime(2026, 11, 1, 9, 0, tzinfo=UTC)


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
            with engine.connect() as conn:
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
    name = f"migration_056_{uuid.uuid4().hex[:8]}"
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


def _section(db: Scratch, bid: Bid, name: str) -> uuid.UUID:
    section = uuid.uuid4()
    db.execute(
        "INSERT INTO proposal_sections (id, tender_id, section_name) VALUES (:id, :tender, :name)",
        {"id": section, "tender": bid.tender, "name": name},
    )
    return section


def _edit(
    db: Scratch,
    bid: Bid,
    section: uuid.UUID,
    actor: uuid.UUID | str,
    when: timedelta,
    actor_type: str = "user",
) -> None:
    db.execute(
        "INSERT INTO audit_events (id, organization_id, tender_id, actor_type, actor_id, action, "
        "target_type, target_id, created_at) VALUES (:id, :org, :tender, :type, :actor, "
        "'proposal_section_edit', 'proposal_section', :section, :at)",
        {
            "id": uuid.uuid4(),
            "org": bid.org,
            "tender": bid.tender,
            "type": actor_type,
            "actor": str(actor),
            "section": section,
            "at": T0 + when,
        },
    )


def _edited(db: Scratch) -> dict[uuid.UUID, tuple[uuid.UUID | None, datetime | None]]:
    return {
        row["id"]: (row["last_edited_by"], row["last_edited_at"])
        for row in db.rows("SELECT id, last_edited_by, last_edited_at FROM proposal_sections")
    }


def _columns(db: Scratch) -> set[str]:
    return {
        row["column_name"]
        for row in db.rows(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_name = 'proposal_sections'"
        )
    }


def _constraints(db: Scratch) -> set[str]:
    return {row["conname"] for row in db.rows("SELECT conname FROM pg_constraint")}


def _index(db: Scratch, name: str) -> str | None:
    rows = db.rows("SELECT indexdef FROM pg_indexes WHERE indexname = :n", {"n": name})
    return rows[0]["indexdef"] if rows else None


def _audit(db: Scratch, bid: Bid, action: str, target: uuid.UUID) -> None:
    db.execute(
        "INSERT INTO audit_events (id, organization_id, tender_id, actor_type, actor_id, action, "
        "target_type, target_id) VALUES (:id, :org, :tender, 'agent', 'compliance', :action, "
        "'workflow_task', :target)",
        {
            "id": uuid.uuid4(),
            "org": bid.org,
            "tender": bid.tender,
            "action": action,
            "target": target,
        },
    )


# WorkflowRepository._record_task_completed's check, as it reaches Postgres.
_TASK_CHECK = (
    "SELECT EXISTS (SELECT * FROM audit_events WHERE audit_events.action = 'task_completed' "
    "AND audit_events.target_id = '{task}'::uuid)"
)


def test_upgrade_names_each_sections_newest_person_edit(scratch: Scratch):
    bid = _bid(scratch)
    older, newer, gone = _user(scratch), _user(scratch), uuid.uuid4()
    edited = _section(scratch, bid, "Approach")
    by_gone = _section(scratch, bid, "Staffing")
    untouched = _section(scratch, bid, "Pricing notes")
    # Two people edit "Approach"; an agent's row after them does not count.
    _edit(scratch, bid, edited, older, timedelta(minutes=1))
    _edit(scratch, bid, edited, newer, timedelta(minutes=2))
    _edit(scratch, bid, edited, "proposal", timedelta(minutes=3), actor_type="agent")
    # "Staffing": newest by a user since deleted, an older one by a person
    # who exists. The newest edit's time stays, with no editor.
    _edit(scratch, bid, by_gone, older, timedelta(minutes=4))
    _edit(scratch, bid, by_gone, gone, timedelta(minutes=5))

    command.upgrade(scratch.cfg, AFTER)

    assert _edited(scratch) == {
        edited: (newer, T0 + timedelta(minutes=2)),
        by_gone: (None, T0 + timedelta(minutes=5)),
        untouched: (None, None),
    }


def test_an_editor_needs_a_time_and_a_deleted_editor_keeps_it(scratch: Scratch):
    bid = _bid(scratch)
    command.upgrade(scratch.cfg, AFTER)
    section = _section(scratch, bid, "Approach")
    user = _user(scratch)

    with pytest.raises(IntegrityError):
        scratch.execute(
            "UPDATE proposal_sections SET last_edited_by = :user WHERE id = :id",
            {"user": user, "id": section},
        )
    scratch.execute(
        "UPDATE proposal_sections SET last_edited_by = :user, last_edited_at = :at WHERE id = :id",
        {"user": user, "at": T0, "id": section},
    )
    scratch.execute("DELETE FROM users WHERE id = :id", {"id": user})

    assert _edited(scratch)[section] == (None, T0)


def test_downgrade_drops_it_all_and_upgrade_runs_again(scratch: Scratch):
    bid = _bid(scratch)
    section = _section(scratch, bid, "Approach")
    user = _user(scratch)
    _edit(scratch, bid, section, user, timedelta(minutes=1))
    command.upgrade(scratch.cfg, AFTER)
    added = {"ck_proposal_section_last_edit", "fk_proposal_sections_last_edited_by"}
    assert added <= _constraints(scratch)

    assert _index(scratch, "uq_audit_task_completed") is not None

    command.downgrade(scratch.cfg, BEFORE)

    assert not {"last_edited_by", "last_edited_at"} & _columns(scratch)
    assert not added & _constraints(scratch)
    assert _index(scratch, "uq_audit_task_completed") is None

    command.upgrade(scratch.cfg, AFTER)
    assert _edited(scratch)[section] == (user, T0 + timedelta(minutes=1))


def test_one_task_completed_row_per_task_and_the_check_uses_the_index(scratch: Scratch):
    bid = _bid(scratch)
    command.upgrade(scratch.cfg, AFTER)
    definition = _index(scratch, "uq_audit_task_completed")
    assert definition is not None
    assert definition.startswith("CREATE UNIQUE INDEX uq_audit_task_completed")
    assert definition.endswith("(target_id) WHERE (action = 'task_completed'::text)"), definition

    task = uuid.uuid4()
    _audit(scratch, bid, "task_completed", task)
    with pytest.raises(IntegrityError, match="uq_audit_task_completed"):
        _audit(scratch, bid, "task_completed", task)
    # Another task, and another action naming the same task: allowed.
    _audit(scratch, bid, "task_completed", uuid.uuid4())
    _audit(scratch, bid, "workflow_task_note", task)
    _audit(scratch, bid, "workflow_task_note", task)

    engine = create_engine(scratch.dsn)
    try:
        with engine.begin() as conn:
            # Seq scans priced out, as test_migration_041 checks its indexes:
            # on a near-empty table the planner would scan either way. This
            # shows the index can serve the check; the EXPLAIN on development
            # data in the PR shows it does.
            conn.execute(text("SET LOCAL enable_seqscan = off"))
            rows = conn.exec_driver_sql("EXPLAIN " + _TASK_CHECK.format(task=task))
            plan = "\n".join(row[0] for row in rows)
    finally:
        engine.dispose()
    assert "uq_audit_task_completed" in plan, plan
