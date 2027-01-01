"""A person's acts on a compliance answer, done as a page does them.

Every act names the answer the person saw by its updated_at. approve(),
change() and take() read the entry as a page would and then act at once, for
the tests that are about something else. A test about an old page keeps the
time itself: shown_at(). For the routes, seen() is what a request body needs:
the text the api served, never one made here from a date.

`access` is what the person may read. A test that does not say is not about
that, and its person reads everything.

Not a test module. Every value is fake.
"""

import uuid
from datetime import datetime

from all_text import ALL_TEXT
from fastapi.testclient import TestClient
from tenderos_backend.core.document_kinds import TextAccess
from tenderos_backend.db.models.compliance import ComplianceEntry
from tenderos_backend.domain.services import compliance_service

REASON = "A person's made up reason."


async def shown_at(entry_id: uuid.UUID) -> datetime:
    """The time that names the answer as it is now."""
    entry = await compliance_service.get_compliance_entry(entry_id)
    assert entry is not None
    return entry.updated_at


async def approve(
    entry_id: uuid.UUID,
    actor: uuid.UUID | None = None,
    *,
    shows: str,
    access: TextAccess = ALL_TEXT,
) -> ComplianceEntry:
    """A person approves the answer their page shows, whose status is
    `shows`."""
    entry = await compliance_service.get_compliance_entry(entry_id)
    assert entry is not None
    assert entry.status == shows
    return await compliance_service.approve_compliance_entry(
        entry_id, actor or uuid.uuid4(), shown_updated_at=entry.updated_at, access=access
    )


async def change(
    entry_id: uuid.UUID,
    actor: uuid.UUID | None = None,
    *,
    status: str | None = None,
    reason: str = REASON,
    access: TextAccess = ALL_TEXT,
) -> ComplianceEntry:
    """A person changes the answer their page shows."""
    return await compliance_service.override_compliance_entry(
        entry_id,
        actor or uuid.uuid4(),
        shown_updated_at=await shown_at(entry_id),
        access=access,
        status=status,
        reasoning_summary=reason,
    )


async def take(
    entry_id: uuid.UUID, actor: uuid.UUID | None = None, *, access: TextAccess = ALL_TEXT
) -> ComplianceEntry:
    """A person takes TenderOS's answer in place of the one shown."""
    return await compliance_service.take_tenderos_answer(
        entry_id,
        actor or uuid.uuid4(),
        shown_updated_at=await shown_at(entry_id),
        access=access,
    )


def seen(client: TestClient, headers: dict[str, str], entry_id: object) -> dict[str, str]:
    """What a request about this answer names it with, as the api serves it."""
    response = client.get(f"/compliance/{entry_id}", headers=headers)
    assert response.status_code == 200, response.text
    return {"updated_at": response.json()["updated_at"]}
