"""The bid's submission pack (PR 61, item 66's B11).

A bid manager asks for the pack (request_submission_pack); the worker builds
it as an async operation of kind submission_pack: it reads the bid in one
snapshot, copies the bid's files out of storage into one zip, and publishes
the zip as the bid's one submission_packs row.

What keeps the bid's files still while a build lists and copies them (D3):
- The request takes the bid's requirement-set lock in the transaction that
  creates the operation, the same lock a document's kind change, replace and
  remove take before they check anything.
- Those three refuse while a submission_pack operation is queued or running
  (document_service._refuse_while_in_use, 409 SUBMISSION_PACK_BUILDING).
- So a write either committed before the request got the lock (and the
  snapshot, taken later, sees it), or gets the lock after the request
  committed and is refused. The operation stays active until the build
  ends: its lease outlives RQ's kill of the job.

The build (build_submission_pack, the worker's handler):
1. One snapshot read into a PackInputs tree (submission_pack/reader.py).
2. The basis, the state, the file plan and the six generated files, from
   that tree alone; the size cap checked from the rows' sizes (D5) before
   any stored file is read.
3. The zip written into a temporary file, each stored file copied in 64 KiB
   pieces and checked against its row, then uploaded under a key of its
   own operation's id.
4. Published in one transaction (D4): the operation finished as succeeded
   under its claim token, the bid's row replaced, the build's audit row.
   Then the replaced object is deleted. A build whose claim was lost (the
   reaper failed it) writes nothing and deletes its own object; so does any
   failure after the upload began.
"""

import hashlib
import logging
import tempfile
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import IO

from botocore.exceptions import ClientError

from tenderos_backend.core.config import settings
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.models.submission_pack import SubmissionPack
from tenderos_backend.db.storage import STREAM_PIECE_BYTES, storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import operation_service
from tenderos_backend.domain.services.document_file_service import OpenedFile
from tenderos_backend.domain.services.operation_service import OperationRequest
from tenderos_backend.submission_pack import basis, build
from tenderos_backend.submission_pack.inputs import PackInputs
from tenderos_backend.submission_pack.reader import read_inputs

logger = logging.getLogger(__name__)

SUBMISSION_PACK = "submission_pack"
# The audit action of a person's request (domain/history.py shows it).
ACTION_SUBMISSION_PACK_REQUEST = "submission_pack_request"
# The build's own row, written as it publishes (shown as TenderOS's work).
ACTION_SUBMISSION_PACK_BUILT = "submission_pack_built"
# A download: an access record, not the bid's history (history.NOT_SHOWN).
ACTION_SUBMISSION_PACK_DOWNLOAD = "submission_pack_download"
ZIP_CONTENT_TYPE = "application/zip"


class PackTooLargeError(Exception):
    """The files the pack would copy are over submission_pack_max_mb."""


def pack_storage_key(tender_id: uuid.UUID, operation_id: uuid.UUID) -> str:
    """Each build's own key, so a new pack never overwrites the object a
    download may be reading; the replaced one is deleted after commit."""
    return f"tenders/{tender_id}/submission-packs/{operation_id}.zip"


async def request_submission_pack(
    tender_id: uuid.UUID, organization_id: uuid.UUID, requested_by: uuid.UUID
) -> OperationRequest:
    """Ask for the bid's submission pack to be built. Returns the operation
    to follow: a new one, or the bid's active build (a second click while
    one is queued or running gets the same id and writes nothing).

    The caller has checked that the bid exists and that the person may
    build its pack."""

    async def _lock_and_record(uow: UnitOfWork, operation: AsyncOperation) -> None:
        # D3: the set lock, held until this transaction commits. A document
        # write holding it now has already passed its check and commits
        # first; one that asks for it after this commit sees the operation.
        await uow.requirements.lock_tender_requirements(tender_id)
        # The person's request, written with the operation, so a request
        # answered with the active build writes none.
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(requested_by),
            action=ACTION_SUBMISSION_PACK_REQUEST,
            tender_id=tender_id,
            target_type="tender",
            target_id=tender_id,
            metadata={"operation_id": str(operation.id)},
        )

    return await operation_service.request_operation(
        organization_id,
        tender_id,
        SUBMISSION_PACK,
        requested_by,
        on_created=_lock_and_record,
    )


@dataclass(frozen=True)
class PackDocument:
    """One current document of the bid as the snapshot read it: what the
    build needs to copy its object and name its entry."""

    id: uuid.UUID
    doc_type: str
    version: int
    storage_key: str
    sha256: str
    file_size_bytes: int | None


async def read_pack_documents(tender_id: uuid.UUID) -> list[PackDocument]:
    """The bid's current documents, read in one REPEATABLE READ READ ONLY
    snapshot (UnitOfWork(snapshot=True)), oldest first. Build step 2 reads
    everything else the pack needs in the same snapshot; step 1 has the
    document list only, which is what D3's race tests compare against.

    Plain values, not rows: the session closes at the end of this function,
    and the build then reads the objects outside any transaction."""
    async with UnitOfWork(snapshot=True) as uow:
        documents = await uow.documents.list_for_tender(tender_id)
        return [
            PackDocument(
                id=document.id,
                doc_type=document.doc_type,
                version=document.version,
                storage_key=document.storage_key,
                sha256=document.sha256,
                file_size_bytes=document.file_size_bytes,
            )
            for document in documents
        ]


async def read_snapshot(tender_id: uuid.UUID) -> PackInputs:
    """Everything a pack holds, read in one REPEATABLE READ READ ONLY
    transaction (D3)."""
    async with UnitOfWork(snapshot=True) as uow:
        return await read_inputs(uow, tender_id)


async def pack_basis_now(tender_id: uuid.UUID) -> dict:
    """The basis of the pack the bid would give now (D6). The sign-off's
    approval stores it in its decision_payload; GET /submission-pack
    compares it with the stored pack's."""
    return basis.compute(await read_snapshot(tender_id))


async def _delete_quietly(key: str, why: str) -> None:
    try:
        await storage.delete(key)
    except Exception:
        # Not retried (KNOWN_LIMITATIONS): an object no row names, logged.
        logger.exception("submission pack: could not delete %s (%s)", key, why)


async def build_submission_pack(operation: AsyncOperation) -> bool:
    """Build, upload and publish the bid's pack for this claimed operation.
    Returns True when it published (and finished the operation as
    succeeded); False when the claim was lost first, in which case nothing
    is written and its object is gone. Raises PackTooLargeError or
    build.PackFileMissingError for the two failures the worker names; any
    other error is unexpected."""
    assert operation.claim_token is not None
    inputs = await read_snapshot(operation.tender_id)
    prepared = build.prepare(inputs)
    if prepared.copy_bytes() > settings.submission_pack_max_mb * 1024 * 1024:
        raise PackTooLargeError(f"{prepared.copy_bytes()} bytes to copy")

    key = pack_storage_key(operation.tender_id, operation.id)
    published = False
    replaced: str | None = None
    size = 0
    try:
        with tempfile.TemporaryFile() as out:
            await build.write_zip(out, prepared, storage.open)
            size = out.tell()
            out.seek(0)
            digest = _sha256_of(out)
            out.seek(0)
            await storage.put_file(key, out, ZIP_CONTENT_TYPE)

        async with UnitOfWork() as uow:
            if not await operation_service.finish_operation_in(
                uow, operation.id, operation.claim_token, "succeeded"
            ):
                logger.warning(
                    "operation %s: claim lost before the submission pack was published; "
                    "its object is deleted and nothing is written",
                    operation.id,
                )
                return False
            replaced = await uow.submission_packs.replace(
                operation.tender_id,
                operation_id=operation.id,
                built_by=operation.requested_by,
                storage_key=key,
                file_size_bytes=size,
                sha256=digest,
                state=prepared.state.state,
                sign_off_gate_id=inputs.sign_off.gate_id if inputs.sign_off else None,
                basis=prepared.basis,
                basis_hash=prepared.basis["hash"],
                changed_files=list(prepared.state.changed_files),
                manifest=[
                    {"path": name, "bytes": size_of, "sha256": sha}
                    for name, size_of, sha in prepared.manifest
                ],
            )
            await uow.audit.create(
                organization_id=operation.organization_id,
                actor_type="system",
                actor_id=SUBMISSION_PACK,
                action=ACTION_SUBMISSION_PACK_BUILT,
                tender_id=operation.tender_id,
                target_type="tender",
                target_id=operation.tender_id,
                after={
                    "operation_id": str(operation.id),
                    "state": prepared.state.state,
                    "changed_files": list(prepared.state.changed_files),
                    "file_size_bytes": size,
                    "sha256": digest,
                },
            )
            await uow.commit()
            published = True
    finally:
        if not published:
            await _delete_quietly(key, "not published")

    logger.info(
        "operation %s: submission pack published (%s, %d bytes, %d entries)",
        operation.id,
        prepared.state.state,
        size,
        len(prepared.manifest),
    )
    if replaced is not None and replaced != key:
        await _delete_quietly(replaced, "replaced by a newer pack")
    return True


def _sha256_of(fileobj: IO[bytes]) -> str:
    digest = hashlib.sha256()
    while piece := fileobj.read(STREAM_PIECE_BYTES):
        digest.update(piece)
    return digest.hexdigest()


@dataclass(frozen=True)
class PackView:
    """The bid's pack, for GET /tenders/{id}/submission-pack."""

    pack: SubmissionPack
    built_by_name: str | None
    sign_off_decided_by_name: str | None
    sign_off_decided_at: datetime | None
    sign_off_waived: bool
    # Whether a pack built now would be the same: the same basis against the
    # same sign-off. Read now, so a change after the build shows before
    # anyone downloads.
    up_to_date: bool


async def get_pack_view(tender_id: uuid.UUID) -> PackView | None:
    """The pack row, its sign-off gate, the names and the bid as it is now,
    all read in one REPEATABLE READ READ ONLY snapshot (D3's): a build
    publishing between two reads could otherwise show its own fresh pack
    as out of date until the next load."""
    async with UnitOfWork(snapshot=True) as uow:
        pack = await uow.submission_packs.get(tender_id)
        if pack is None:
            return None
        gate = await uow.gates.get(pack.sign_off_gate_id) if pack.sign_off_gate_id else None
        people = {user_id for user_id in (pack.built_by, gate.decided_by if gate else None)}
        names = await uow.users.display_names([u for u in people if u is not None])
        inputs = await read_inputs(uow, tender_id)
    now = basis.compute(inputs)
    now_gate = inputs.sign_off.gate_id if inputs.sign_off else None
    return PackView(
        pack=pack,
        built_by_name=names.get(pack.built_by) if pack.built_by else None,
        sign_off_decided_by_name=names.get(gate.decided_by) if gate and gate.decided_by else None,
        sign_off_decided_at=gate.decided_at if gate else None,
        sign_off_waived=bool((gate.decision_payload or {}).get("waived")) if gate else False,
        up_to_date=now["hash"] == pack.basis_hash and now_gate == pack.sign_off_gate_id,
    )


class SubmissionPackNotFoundError(Exception):
    """The bid has no pack, or its object is not in storage."""


@dataclass(frozen=True)
class OpenedPack:
    pack: SubmissionPack
    file: OpenedFile


async def open_pack_file(
    tender_id: uuid.UUID, organization_id: uuid.UUID, user_id: uuid.UUID
) -> OpenedPack:
    """The bid's pack, opened to stream, its download recorded first. The
    first piece is read before the record, and the record committed before
    any byte is sent: a pack that is not there records nothing, and a record
    that cannot be written sends nothing (the file route's rule, PR 54)."""
    async with UnitOfWork() as uow:
        pack = await uow.submission_packs.get(tender_id)
    if pack is None:
        raise SubmissionPackNotFoundError(str(tender_id))
    try:
        stored = await storage.open(pack.storage_key)
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") in build.MISSING_OBJECT_CODES:
            raise SubmissionPackNotFoundError(str(tender_id)) from exc
        raise
    try:
        first_piece = await stored.read_piece()
        async with UnitOfWork() as uow:
            await uow.audit.create(
                organization_id=organization_id,
                actor_type="user",
                actor_id=str(user_id),
                action=ACTION_SUBMISSION_PACK_DOWNLOAD,
                tender_id=tender_id,
                target_type="tender",
                target_id=tender_id,
                metadata={"operation_id": str(pack.operation_id), "sha256": pack.sha256},
            )
            await uow.commit()
    except BaseException:
        await stored.close()
        raise
    return OpenedPack(
        pack=pack, file=OpenedFile(length=stored.length, first_piece=first_piece, _stored=stored)
    )


async def delete_unpublished_object(operation: AsyncOperation) -> None:
    """The worker's timeout recovery: RQ's kill can land after the upload
    and before the publish committed. The operation's own object is deleted
    unless the bid's row names it (the kill landed after the commit)."""
    key = pack_storage_key(operation.tender_id, operation.id)
    async with UnitOfWork() as uow:
        row = await uow.submission_packs.get(operation.tender_id)
    if row is None or row.storage_key != key:
        await _delete_quietly(key, "build stopped before it was published")
