"""PR 57b: a member of another organization can neither replace nor remove
a bid's document.

Both services take the caller's organization and look the document up by
its id alone, so what keeps organizations apart is the routes' dependency
(require_permission_with_org): it takes no organization from the caller.
It finds the document's own organization from the id in the path, through
the document's bid, and asks for the caller's membership and role there.
Someone who is an admin of their own organization, with no membership in
this one, is refused before either service runs, and nothing is written:
no document row, no outbox event, no history row, the file still stored
and the document still current.

The same refusal for the kind change is
test_document_kind_change.py::test_someone_outside_the_organization_changes_nothing.
Every value is fake.
"""

import io
import uuid

import pytest
from fastapi.testclient import TestClient
from file_world import build_file_world, stored_document
from sqlalchemy import func, select
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.session import get_session
from tenderos_backend.db.storage import storage

pytestmark = pytest.mark.asyncio

PDF = "application/pdf"


def _pdf(tag: str) -> bytes:
    return f"%PDF-1.7\n{tag}\n%%EOF\n".encode()


async def _counts() -> tuple[int, int, int]:
    async with get_session() as session:
        documents = await session.scalar(select(func.count()).select_from(Document))
        events = await session.scalar(select(func.count()).select_from(OutboxEvent))
        rows = await session.scalar(select(func.count()).select_from(AuditEvent))
    return documents, events, rows


async def test_an_admin_of_another_organization_replaces_and_removes_nothing(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    # An admin, the widest role there is, of an organization of their own.
    outsider, _, _ = register_actor(email=f"{uuid.uuid4()}@example.com", org_name="Another Org")
    content = _pdf(uuid.uuid4().hex)
    document_id = await stored_document(world, kind="rfp", content=content)
    before = await _counts()

    replaced = client.post(
        f"/documents/{document_id}/replacement",
        files={"file": ("rfp.pdf", io.BytesIO(_pdf(uuid.uuid4().hex)), PDF)},
        headers=outsider,
    )
    removed = client.delete(f"/documents/{document_id}", headers=outsider)

    for name, response in (("replace", replaced), ("remove", removed)):
        assert response.status_code == 403, (name, response.text)
        assert response.json()["error"]["code"] == "ORG_ACCESS_DENIED", name
    assert await _counts() == before
    async with get_session() as session:
        row = await session.get(Document, uuid.UUID(document_id))
    assert row is not None and row.superseded_at is None
    assert await storage.get(row.storage_key) == content

    # The organization's own member, for contrast: the same removal succeeds.
    own = world.headers["admin"]
    assert client.delete(f"/documents/{document_id}", headers=own).status_code == 204
