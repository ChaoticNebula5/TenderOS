"""PR 52 (decision 0148): a history page costs the same number of SQL
statements for 3 entries as for 30, and reads names in one.

Each entry is a different person's (so each needs a name) and names targets
of several kinds (so each label branch has rows to read). Counted on the
app's engine with before_cursor_execute, as test_bid_list_query_count.py
counts. A query per entry, per target or per person would grow with the
page; the read is two statements (the grouped rows, the labels) and the
names one.
"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from tenderos_backend.db import session as db_session
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.unit_of_work import UnitOfWork

# The one statement UserRepository.display_names sends.
_NAMES_STATEMENT = "SELECT users.id, users.display_name"
T0 = datetime(2026, 1, 10, 9, 0, tzinfo=UTC)


async def _history_of(org_id: str, entries: int) -> uuid.UUID:
    """A bid with `entries` entries, each a different person's, each naming
    a submission item and one since removed."""
    async with UnitOfWork() as uow:
        org = uuid.UUID(org_id)
        tender = Tender(organization_id=org, name="Counted bid")
        uow.session.add(tender)
        await uow.session.flush()
        for i in range(entries):
            person = await uow.users.create(
                email=f"{uuid.uuid4().hex}@example.test",
                password_hash="x",
                display_name=f"Person {i:02d}",
            )
            item = await uow.requirements.create_submission_item(
                tender_id=tender.id,
                name=f"Item {i}",
                mandatory=True,
                content_fingerprint=uuid.uuid4().hex,
            )
            for minute, (action, target) in enumerate(
                (
                    ("submission_item_status_change", ("submission_item", item.id)),
                    # An item since removed: the label read finds nothing.
                    ("submission_item_status_change", ("submission_item", uuid.uuid4())),
                )
            ):
                uow.session.add(
                    AuditEvent(
                        organization_id=org,
                        tender_id=tender.id,
                        actor_type="user",
                        actor_id=str(person.id),
                        action=action,
                        target_type=target[0],
                        target_id=target[1],
                        created_at=T0 + timedelta(minutes=30 * i + minute),
                    )
                )
        await uow.commit()
        return tender.id


def _counted_get(client: TestClient, path: str, headers: dict) -> tuple[dict, int, int]:
    """(the page, statements sent, names statements sent) for one GET."""
    statements: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    # The route tests' conftest swaps the app's engine for a NullPool one at
    # run time, so it is read here, not imported.
    app_engine = db_session.engine.sync_engine
    event.listen(app_engine, "before_cursor_execute", _record)
    try:
        response = client.get(path, headers=headers)
    finally:
        event.remove(app_engine, "before_cursor_execute", _record)
    assert response.status_code == 200, response.text
    names = sum(1 for s in statements if s.lstrip().startswith(_NAMES_STATEMENT))
    return response.json(), len(statements), names


@pytest.mark.asyncio
async def test_a_history_page_costs_the_same_for_3_entries_as_for_30(
    client: TestClient, register_actor
):
    counts = {}
    for entries in (3, 30):
        headers, _, org_id = register_actor()
        tender_id = await _history_of(org_id, entries)
        page, statements, names = _counted_get(
            client, f"/tenders/{tender_id}/history?limit=50", headers
        )
        assert len(page["entries"]) == entries
        # Every entry has its person's name and a label read from its table.
        assert all(e["actor"]["display_name"] for e in page["entries"])
        assert all(
            any(label["name"] for label in e["labels"]["submission_item_changed"])
            for e in page["entries"]
        )
        counts[entries] = (statements, names)

    assert counts[3][1] == counts[30][1] == 1, counts
    assert counts[30][0] == counts[3][0], counts
