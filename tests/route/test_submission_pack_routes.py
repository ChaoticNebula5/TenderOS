"""PR 61 (B11), build step 3: the pack's two reads, its download, what the
sign-off route records for it, and the match rule a pack relies on.

- GET /tenders/{id}/submission-pack and GET .../file are the bid manager's
  and the admin's only, written out here by hand: 403 ROLE_NOT_PERMITTED for
  every other role, before and after a build. Before the first build, GET
  answers null and the file 404 SUBMISSION_PACK_NOT_FOUND.
- The download says only what is safe, as PR 54's file route does: its own
  file name, attachment, no caching, no ranges, both policies.
- No byte without its download row: when the row cannot be written, the
  caller gets an error and none of the zip, and the object is closed.
- The bid's history shows the build, never a download.
- A sign-off approved through the gate route records the pack's basis, and
  the next pack says signed off; with a waiver, the about file gives the
  count and never the reason. A sign-off whose basis has another format
  number makes GET say unrecorded.
- A submission item can be matched only to a current document of its own
  bid (D17): another bid's, another organization's, an older version and a
  library file are each refused 422 and write nothing.

POST's roles and its history row are test_submission_pack_request.py's.
Every value is fake.
"""

import hashlib
import io
import uuid
import zipfile

import pack_world
import pytest
import pytest_asyncio
from fastapi.testclient import TestClient
from file_world import ROLES, FileWorld, build_file_world, stored_document
from readiness_facts import add_parsed_document, project_and_review
from sqlalchemy import func, select
from tenderos_api.main import app
from tenderos_backend.core.ist import ist_date
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.submission_pack import SubmissionPack
from tenderos_backend.db.repositories.audit import AuditRepository
from tenderos_backend.db.session import get_session
from tenderos_backend.db.storage import StoredObject, storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import history
from tenderos_backend.domain.services import submission_pack_service
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session
from tenderos_backend.orchestration.gates import build_gate_payload
from tenderos_backend.submission_pack import basis, names
from tenderos_worker.jobs.operations import run_operation

pytestmark = pytest.mark.asyncio

# Written by hand: the roles that read the pack (pricing and personal
# details both).
READERS = frozenset({"bid_manager", "admin"})
DEFAULT_POLICY = "default-src 'none'"
FILE_POLICY = "sandbox; default-src 'none'; frame-ancestors 'none'"
DOWNLOAD = submission_pack_service.ACTION_SUBMISSION_PACK_DOWNLOAD
NOT_FOUND = {
    "code": "SUBMISSION_PACK_NOT_FOUND",
    "message": "This bid has no submission pack yet. Build one first.",
}
NOT_ON_BID = {
    "code": "SUBMISSION_ITEM_DOCUMENT_NOT_ON_BID",
    "message": "Match this item to one of this bid's current documents.",
}
WAIVER_REASON = "Fake reason: the client accepted the open item in writing."


@pytest_asyncio.fixture(autouse=True)
async def _clean_neo4j():
    yield
    async with get_neo4j_session() as session:
        await session.run("MATCH (n) DETACH DELETE n")


@pytest.fixture
def world(client: TestClient, register_actor, add_member_with_role) -> FileWorld:
    return build_file_world(client, register_actor, add_member_with_role)


async def _build(client: TestClient, tender_id: str, headers: dict) -> str:
    """Ask for the pack and run the build as the worker does."""
    response = client.post(f"/tenders/{tender_id}/submission-pack", headers=headers)
    assert response.status_code == 202, response.text
    operation_id = response.json()["operation_id"]
    await run_operation(operation_id)
    followed = client.get(f"/operations/{operation_id}", headers=headers)
    assert followed.json()["status"] == "succeeded", followed.text
    return operation_id


async def _pack(tender_id: str) -> SubmissionPack:
    async with UnitOfWork() as uow:
        row = await uow.submission_packs.get(uuid.UUID(tender_id))
    assert row is not None
    return row


async def _download_rows(tender_id: str) -> list[AuditEvent]:
    async with get_session() as session:
        result = await session.execute(
            select(AuditEvent)
            .where(AuditEvent.tender_id == uuid.UUID(tender_id), AuditEvent.action == DOWNLOAD)
            .order_by(AuditEvent.created_at)
        )
        return list(result.scalars().all())


def _about(body: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(body)) as pack:
        return pack.read(names.ABOUT).decode("utf-8")


# ----------------------------------------------------------------------
# Who reads it, and what the download says
# ----------------------------------------------------------------------


async def test_only_the_bid_manager_and_the_admin_read_the_pack_and_its_file(
    client: TestClient, world: FileWorld
):
    pack_path = f"/tenders/{world.tender_id}/submission-pack"

    def answers() -> dict[str, tuple[int, int]]:
        return {
            role: (
                client.get(pack_path, headers=world.headers[role]).status_code,
                client.get(f"{pack_path}/file", headers=world.headers[role]).status_code,
            )
            for role in ROLES
        }

    # Before the first build: null and 404 for the two, 403 for the rest.
    for role in ROLES:
        read = client.get(pack_path, headers=world.headers[role])
        file = client.get(f"{pack_path}/file", headers=world.headers[role])
        if role in READERS:
            assert (read.status_code, read.json()) == (200, None), role
            assert (file.status_code, file.json()["error"]) == (404, NOT_FOUND), role
        else:
            for response in (read, file):
                assert response.status_code == 403, (role, response.text)
                assert response.json()["error"]["code"] == "ROLE_NOT_PERMITTED", role

    await _build(client, world.tender_id, world.headers["bid_manager"])

    assert answers() == {role: ((200, 200) if role in READERS else (403, 403)) for role in ROLES}
    # One download row per download, and none for a refusal.
    rows = await _download_rows(world.tender_id)
    assert sorted(row.actor_id for row in rows) == sorted(world.user_ids[role] for role in READERS)

    body = client.get(pack_path, headers=world.headers["admin"]).json()
    row = await _pack(world.tender_id)
    assert body["state"] == "not_signed_off"
    assert (body["sign_off"], body["changed_files"], body["up_to_date"]) == (None, [], True)
    assert body["built_by_name"] is not None
    assert (body["sha256"], body["file_size_bytes"]) == (row.sha256, row.file_size_bytes)
    assert [entry["path"] for entry in body["entries"]] == list(names.GENERATED)


async def test_the_download_says_only_what_is_safe(client: TestClient, world: FileWorld):
    await _build(client, world.tender_id, world.headers["admin"])
    row = await _pack(world.tender_id)

    response = client.get(
        f"/tenders/{world.tender_id}/submission-pack/file",
        headers={**world.headers["bid_manager"], "Range": "bytes=0-3"},
    )

    assert response.status_code == 200
    assert hashlib.sha256(response.content).hexdigest() == row.sha256, "the whole pack, any Range"
    name = f"file-bid-submission-pack-not-signed-off-{ist_date(row.built_at).isoformat()}.zip"
    headers = response.headers
    assert headers["content-length"] == str(row.file_size_bytes)
    assert headers["content-type"] == "application/zip"
    assert headers["content-disposition"] == (
        f"attachment; filename=\"{name}\"; filename*=UTF-8''{name}"
    )
    assert headers["cache-control"] == "private, no-store"
    assert headers["accept-ranges"] == "none"
    assert headers["x-content-type-options"] == "nosniff"
    assert headers["x-frame-options"] == "DENY"
    assert sorted(headers.get_list("content-security-policy")) == sorted(
        [DEFAULT_POLICY, FILE_POLICY]
    )


async def test_no_byte_without_the_download_row(world: FileWorld, client: TestClient, monkeypatch):
    await _build(client, world.tender_id, world.headers["admin"])
    real_create = AuditRepository.create
    closed: list[int] = []
    real_close = StoredObject.close

    async def create_fails_for_a_download(self, *args, **kwargs):
        if kwargs.get("action") == DOWNLOAD:
            raise RuntimeError("the download row could not be written")
        return await real_create(self, *args, **kwargs)

    async def close(self):
        closed.append(1)
        await real_close(self)

    monkeypatch.setattr(AuditRepository, "create", create_fails_for_a_download)
    monkeypatch.setattr(StoredObject, "close", close)

    quiet = TestClient(app, headers={"X-TenderOS-Client": "web"}, raise_server_exceptions=False)
    response = quiet.get(
        f"/tenders/{world.tender_id}/submission-pack/file", headers=world.headers["admin"]
    )

    assert response.status_code == 500
    assert not response.content.startswith(b"PK"), "no byte of the zip"
    assert "content-disposition" not in response.headers
    assert closed == [1], "the stored object is closed when nothing is sent"
    assert await _download_rows(world.tender_id) == []


async def test_the_download_row_and_the_bids_history(client: TestClient, world: FileWorld):
    operation_id = await _build(client, world.tender_id, world.headers["admin"])
    row = await _pack(world.tender_id)
    assert client.get(
        f"/tenders/{world.tender_id}/submission-pack/file", headers=world.headers["admin"]
    ).content.startswith(b"PK")

    (download,) = await _download_rows(world.tender_id)
    assert (download.actor_type, download.actor_id) == ("user", world.user_ids["admin"])
    assert (download.target_type, download.target_id) == ("tender", uuid.UUID(world.tender_id))
    assert download.event_metadata == {"operation_id": operation_id, "sha256": row.sha256}

    # The history shows the request and the build, never the download.
    assert DOWNLOAD in history.NOT_SHOWN
    response = client.get(
        f"/tenders/{world.tender_id}/history", headers=world.headers["proposal_writer"]
    )
    assert response.status_code == 200, response.text
    counts = [entry["counts"] for entry in response.json()["entries"]]
    assert sum(c.get("submission_pack_requested", 0) for c in counts) == 1
    assert sum(c.get("submission_pack_built", 0) for c in counts) == 1
    assert "submission_pack_download" not in response.text


async def test_no_such_bid_and_a_gone_object_are_404(client: TestClient, world: FileWorld):
    admin = world.headers["admin"]
    nowhere = uuid.uuid4()
    for path in (f"/tenders/{nowhere}/submission-pack", f"/tenders/{nowhere}/submission-pack/file"):
        assert client.get(path, headers=admin).status_code == 404, path

    await _build(client, world.tender_id, admin)
    await storage.delete((await _pack(world.tender_id)).storage_key)

    response = client.get(f"/tenders/{world.tender_id}/submission-pack/file", headers=admin)
    assert (response.status_code, response.json()["error"]) == (404, NOT_FOUND)
    assert await _download_rows(world.tender_id) == []


# ----------------------------------------------------------------------
# The sign-off's basis, through the gate route
# ----------------------------------------------------------------------


def _tender(client: TestClient, headers: dict, org_id: str) -> uuid.UUID:
    response = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Pack sign-off bid"}, headers=headers
    )
    assert response.status_code == 201, response.text
    return uuid.UUID(response.json()["id"])


async def _final_gate(tender_id: uuid.UUID) -> uuid.UUID:
    """A run and a pending final readiness gate (test_final_gate_readiness's
    helper)."""
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=tender_id, prompt_bundle_version="test", model_config={}
        )
        gate_id = uuid.uuid4()
        payload = build_gate_payload(
            gate_id,
            "final_readiness",
            run.id,
            targets=[],
            summary={"ready": True, "blockers": [], "counts": None, "degraded_stages": []},
        )
        await uow.gates.create(
            gate_id=gate_id,
            tender_id=tender_id,
            workflow_run_id=run.id,
            gate_key="final_readiness:plan-0",
            gate_type="final_readiness",
            request_payload=payload,
        )
        await uow.commit()
    return gate_id


async def _critical_finding(tender_id: uuid.UUID) -> None:
    async with UnitOfWork() as uow:
        await uow.redteam.create_finding(
            tender_id=tender_id,
            target_type="requirement",
            target_id=None,
            finding_category="missed_mandatory_requirement",
            severity="critical",
            finding_text="Test finding.",
            violated_condition="test",
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()


@pytest.mark.parametrize("waive", [False, True], ids=["ready", "waived"])
async def test_sign_off_records_the_pack_basis(client: TestClient, register_actor, waive):
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    if waive:
        await _critical_finding(tender_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    generated = client.post(f"/tenders/{tender_id}/readiness/generate", headers=headers)
    assert generated.status_code == 200 and generated.json()["ready"] is (not waive)
    expected = await submission_pack_service.pack_basis_now(tender_id)

    decision = {"decision": "approve"} | ({"waive": True, "notes": WAIVER_REASON} if waive else {})
    response = client.post(
        f"/gates/{gate_id}/decision",
        json=decision,
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )

    assert response.status_code == 200, response.text
    async with UnitOfWork() as uow:
        gate = await uow.gates.get(gate_id)
    assert gate is not None
    recorded = gate.decision_payload["pack_basis"]
    assert recorded == expected
    assert recorded["format"] == basis.PACK_BASIS_FORMAT
    assert set(recorded["files"]) == set(basis.PARTS)
    async with get_session() as session:
        audit_after = await session.scalar(
            select(AuditEvent.after).where(
                AuditEvent.action == "record_gate_decision", AuditEvent.target_id == gate_id
            )
        )
    assert audit_after["pack_basis"] == recorded

    await _build(client, str(tender_id), headers)
    pack = client.get(f"/tenders/{tender_id}/submission-pack", headers=headers).json()
    assert (pack["state"], pack["changed_files"], pack["up_to_date"]) == ("signed_off", [], True)
    assert (pack["sign_off"]["gate_id"], pack["sign_off"]["waived"]) == (str(gate_id), waive)
    zipped = client.get(f"/tenders/{tender_id}/submission-pack/file", headers=headers)
    about_text = _about(zipped.content)
    expected_line = (
        "Readiness at sign-off: 1 blocker waived at sign-off."
        if waive
        else "Readiness at sign-off: Ready."
    )
    assert expected_line in about_text.split("\n")
    assert WAIVER_REASON not in about_text and "Fake reason" not in about_text
    # The download's name has no state when the pack is signed off.
    built_on = ist_date((await _pack(str(tender_id))).built_at).isoformat()
    name = f"pack-sign-off-bid-submission-pack-{built_on}.zip"
    assert zipped.headers["content-disposition"].startswith(f'attachment; filename="{name}"')


async def test_a_sign_off_basis_of_another_format_reads_unrecorded(
    client: TestClient, register_actor
):
    """A sign-off whose recorded basis carries another format number (one
    another version of TenderOS wrote) is not compared, even when its files
    agree with the bid's now: GET says unrecorded, never signed off or
    changed."""
    headers, user_id, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    now = await submission_pack_service.pack_basis_now(tender_id)
    other_format = {**now, "format": basis.PACK_BASIS_FORMAT + 1}
    gate_id = await pack_world.sign_off(
        {"tender": tender_id, "actor": uuid.UUID(user_id)}, basis=other_format
    )

    await _build(client, str(tender_id), headers)

    pack = client.get(f"/tenders/{tender_id}/submission-pack", headers=headers).json()
    assert (pack["state"], pack["changed_files"], pack["sign_off"]["gate_id"]) == (
        "sign_off_unrecorded",
        [],
        str(gate_id),
    )
    assert pack["up_to_date"] is True
    about_text = _about(
        client.get(f"/tenders/{tender_id}/submission-pack/file", headers=headers).content
    )
    assert "in a form this version cannot compare" in about_text


# ----------------------------------------------------------------------
# A submission item's match (D17)
# ----------------------------------------------------------------------


async def _item(tender_id: str) -> uuid.UUID:
    async with UnitOfWork() as uow:
        item = await uow.requirements.create_submission_item(
            uuid.UUID(tender_id), "Signed cover letter", True, uuid.uuid4().hex
        )
        await uow.commit()
    return item.id


async def _item_state(item_id: uuid.UUID) -> tuple[str, uuid.UUID | None, int]:
    async with UnitOfWork() as uow:
        item = await uow.requirements.get_submission_item(item_id)
        assert item is not None
        changes = await uow.session.scalar(
            select(func.count()).select_from(AuditEvent).where(AuditEvent.target_id == item_id)
        )
    return item.status, item.matched_document_id, int(changes or 0)


async def test_submission_item_match_must_be_this_bids_current_document(
    client: TestClient, world: FileWorld, register_actor
):
    admin = world.headers["admin"]
    item_id = await _item(world.tender_id)

    def pdf(tag: str) -> bytes:
        return f"%PDF-1.7\n{tag}\n%%EOF\n".encode()

    # Another bid of the same organization.
    other_bid = client.post(
        f"/organizations/{world.org_id}/tenders", json={"name": "Other Bid"}, headers=admin
    ).json()["id"]
    same_org = FileWorld(world.org_id, other_bid, world.headers, world.user_ids)
    on_other_bid = await stored_document(same_org, kind="bidder_document", content=pdf("a"))
    # Another organization's bid.
    their_headers, their_user, their_org = register_actor()
    their_bid = client.post(
        f"/organizations/{their_org}/tenders", json={"name": "Their Bid"}, headers=their_headers
    ).json()["id"]
    theirs = FileWorld(their_org, their_bid, {"admin": their_headers}, {"admin": their_user})
    in_other_org = await stored_document(theirs, kind="bidder_document", content=pdf("b"))
    # An older version of this bid's document.
    older = await stored_document(world, kind="bidder_document", content=pdf("c"))
    replaced = client.post(
        f"/documents/{older}/replacement",
        files={"file": ("cover-v2.pdf", io.BytesIO(pdf(uuid.uuid4().hex)), "application/pdf")},
        headers=admin,
    )
    assert replaced.status_code == 202, replaced.text
    # A library file of this organization.
    library = await stored_document(world, kind="resume", content=pdf("d"))

    before = await _item_state(item_id)
    for name, document_id in (
        ("another bid", on_other_bid),
        ("another organization", in_other_org),
        ("an older version", older),
        ("the library", library),
        ("no such document", str(uuid.uuid4())),
    ):
        response = client.patch(
            f"/submission-items/{item_id}",
            json={"status": "present", "matched_document_id": document_id},
            headers=admin,
        )
        assert response.status_code == 422, (name, response.text)
        assert response.json()["error"] == NOT_ON_BID, name
        assert await _item_state(item_id) == before, f"{name}: nothing written"

    # This bid's current document: matched.
    current = await stored_document(world, kind="bidder_document", content=pdf("e"))
    response = client.patch(
        f"/submission-items/{item_id}",
        json={"status": "present", "matched_document_id": current},
        headers=admin,
    )
    assert response.status_code == 200, response.text
    status, matched, _changes = await _item_state(item_id)
    assert (status, str(matched)) == ("present", current)
