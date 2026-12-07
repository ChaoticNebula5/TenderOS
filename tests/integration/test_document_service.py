"""document_service.create_document - the concurrent-upload race B16's own
load test found live (not by inspection): two genuinely concurrent uploads
of byte-identical content both pass the get_by_tender_and_hash dedup check
before either commits, both attempt the insert, and the loser used to
propagate an unhandled IntegrityError as a 500 instead of reading back the
winner's row. Same select-then-insert shape, same fix pattern, as
readiness_service.py's own evaluate_readiness race.
"""

import asyncio
import uuid

import pytest
import review_world
from tenderos_backend.core.hashing import sha256_hex
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import document_service

pytestmark = pytest.mark.asyncio


async def _make_tender() -> tuple[uuid.UUID, uuid.UUID]:
    async with get_session() as session:
        org = Organization(name="Document Service Concurrency Test Org")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="Document Service Concurrency Test Tender")
        session.add(tender)
        await session.flush()
        await session.commit()
        return org.id, tender.id


async def test_concurrent_identical_uploads_converge_to_one_document_not_a_500():
    org_id, tender_id = await _make_tender()
    content = b"identical content, uploaded twice at the same instant"
    actor_id = uuid.uuid4()

    # asyncio.gather, not two sequential awaits - the whole point is that
    # both calls' own get_by_tender_and_hash check must run before either
    # has committed its own insert, the exact window the fix is for.
    results = await asyncio.gather(
        document_service.create_document(
            organization_id=org_id,
            actor_user_id=actor_id,
            filename="a.pdf",
            content=content,
            mime_type="application/pdf",
            tender_id=tender_id,
        ),
        document_service.create_document(
            organization_id=org_id,
            actor_user_id=actor_id,
            filename="b.pdf",
            content=content,
            mime_type="application/pdf",
            tender_id=tender_id,
        ),
        return_exceptions=True,
    )

    exceptions = [r for r in results if isinstance(r, BaseException)]
    assert exceptions == [], f"neither call should raise - got {exceptions}"

    documents = [doc for doc, _is_new in results]
    is_new_flags = [is_new for _doc, is_new in results]
    assert documents[0].id == documents[1].id, "both calls must resolve to the same document row"
    assert sorted(is_new_flags) == [False, True], (
        "exactly one call created the row (is_new=True); the other read it back (is_new=False)"
    )


async def test_the_hash_lookup_finds_current_documents_only():
    """PR 57b: an upload is the bid's own document again only while that
    document is current. A replaced version's bytes uploaded again are a new
    document (uq_tender_document_hash holds for current rows only, D9);
    the replacement's bytes are still the replacement."""
    world = await review_world.bid()
    first = b"%PDF-1.7\nfirst version\n%%EOF\n"
    second = b"%PDF-1.7\nsecond version\n%%EOF\n"

    async def upload(content: bytes):
        return await document_service.create_document(
            organization_id=world["org"],
            actor_user_id=world["actor"],
            filename="rfp.pdf",
            content=content,
            mime_type="application/pdf",
            tender_id=world["tender"],
        )

    async def by_hash(content: bytes):
        async with UnitOfWork() as uow:
            return await uow.documents.get_by_tender_and_hash(world["tender"], sha256_hex(content))

    v1, _ = await upload(first)
    assert (await by_hash(first)).id == v1.id
    v2, _ = await document_service.replace_document(
        v1.id,
        world["org"],
        world["actor"],
        filename="rfp.pdf",
        content=second,
        mime_type="application/pdf",
        kind=None,
        may_leave=lambda _kind: True,
    )

    assert await by_hash(first) is None, "a superseded version is not the bid's document"
    assert (await by_hash(second)).id == v2.id
    again, is_new = await upload(second)
    assert (again.id, is_new) == (v2.id, False)
    back, is_new = await upload(first)
    assert is_new and back.id not in {v1.id, v2.id}
    assert (await by_hash(first)).id == back.id
