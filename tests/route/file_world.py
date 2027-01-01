"""PR 54 (decision 0150): one organization with a member of every role and
one bid, and a helper that stores a real file behind a document row of any
kind, for the file route's tests.

A document's bytes are put in object storage (the test stack's own S3
server) and its row is written through the repository, so a test chooses
the kind, the stored type and the name exactly; the upload route would
choose them itself. Every value is fake.
"""

import uuid
from dataclasses import dataclass

from fastapi.testclient import TestClient
from sqlalchemy import select, update
from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.membership import OrganizationMembership
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork

ROLES: tuple[str, ...] = tuple(role.value for role in Role)

PDF = "application/pdf"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
OCTET_STREAM = "application/octet-stream"

# The kinds a bid holds.
BID_KINDS = frozenset(
    {
        "amendment",
        "annexure",
        # PR 57: the bidder's own file on a bid; only a person sets it.
        "bidder_document",
        "clarification",
        "pricing_workbook",
        "rfp",
        "unclassified",
    }
)

# The kinds the library holds. A kind in neither set is one nothing names,
# and is put on the bid.
LIBRARY_KINDS = frozenset(
    {
        "audited_accounts",
        "bank_guarantee",
        "capability_statement",
        "certification_documents",
        "company_certificate",
        "company_policy",
        "company_registration",
        "company_unsorted",
        "completion_certificate",
        "employee_master",
        "resume",
        "tax_paper",
        "turnover_certificate",
    }
)

FILE_ACTIONS = ("document_file_open", "document_file_refuse")


@dataclass(frozen=True)
class FileWorld:
    org_id: str
    tender_id: str
    # role -> that member's Authorization headers, and their user id
    headers: dict[str, dict[str, str]]
    user_ids: dict[str, str]


def build_file_world(client: TestClient, register_actor, add_member_with_role) -> FileWorld:
    admin_headers, admin_user_id, org_id = register_actor()
    headers = {"admin": admin_headers}
    user_ids = {"admin": admin_user_id}
    for role in ROLES:
        if role == "admin":
            continue
        email = f"{uuid.uuid4()}@example.com"
        member_headers, member_user_id, _ = register_actor(email=email)
        add_member_with_role(admin_headers, org_id, email, role)
        headers[role] = member_headers
        user_ids[role] = member_user_id
    tender = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "File Bid"}, headers=admin_headers
    )
    assert tender.status_code == 201, tender.text
    return FileWorld(org_id, tender.json()["id"], headers, user_ids)


async def stored_document(
    world: FileWorld,
    *,
    kind: str,
    content: bytes,
    filename: str = "file.pdf",
    mime_type: str | None = PDF,
    in_storage: bool = True,
) -> str:
    """A document of `kind` with `content` behind it: on the bid for a bid's
    kind (and for a kind nothing names), in the library otherwise.
    `in_storage=False` writes the row and no object."""
    on_bid = kind in BID_KINDS or kind not in LIBRARY_KINDS
    key = f"test/{uuid.uuid4().hex}/file"
    if in_storage:
        await storage.put(key, content)
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            tender_id=uuid.UUID(world.tender_id) if on_bid else None,
            organization_id=None if on_bid else uuid.UUID(world.org_id),
            side="client" if on_bid else "company",
            doc_type=kind,
            filename=filename,
            mime_type=mime_type,
            file_size_bytes=len(content),
            storage_key=key,
            sha256=uuid.uuid4().hex,
        )
        await uow.commit()
        return str(document.id)


async def file_audit_rows(document_id: str | None = None) -> list[AuditEvent]:
    """The opening and refusal rows, oldest first; one document's if given."""
    async with UnitOfWork() as uow:
        query = select(AuditEvent).where(AuditEvent.action.in_(FILE_ACTIONS))
        if document_id is not None:
            query = query.where(AuditEvent.target_id == uuid.UUID(document_id))
        result = await uow.session.execute(query.order_by(AuditEvent.created_at, AuditEvent.id))
        return list(result.scalars().all())


async def set_role(world: FileWorld, role_now: str, role_next: str) -> None:
    """Changes the role of the member registered as `role_now`: the row an
    admin's change leaves. Their token is unchanged."""
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(OrganizationMembership)
            .where(
                OrganizationMembership.organization_id == uuid.UUID(world.org_id),
                OrganizationMembership.user_id == uuid.UUID(world.user_ids[role_now]),
            )
            .values(role=Role(role_next))
        )
        await uow.commit()
