"""Opening a document's file, and the record of who opened a need-to-know
one (PR 54, decision 0150).

Called only by routes/document_files.py, after it has checked the caller is
a member of the document's organization and applied the rule for the
document's kind (tenderos_api.redaction). This module does not decide who
may open a file; it opens it, and writes the organization's record.

The record: one audit_events row per opening, and one per refusal, of a
need-to-know file (a pricing workbook, a resume, the employee master, or a
kind no rule names). `restricted_to` is that file's word ("pricing",
"personal_details", "nobody"); None means every member opens the file and
nothing is recorded. The rows name the person, the document and the kind,
never the file's name or content, and are on history.NOT_SHOWN: a bid's
history never shows them.

An opening is recorded after the file was found in storage and before any
byte is sent, in its own committed transaction: a file that is not there
records nothing, and a record that cannot be written sends nothing. The row
therefore means "the server began sending the file", not that it arrived.
"""

import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass

from botocore.exceptions import ClientError

from tenderos_backend.db.models.document import Document
from tenderos_backend.db.storage import StoredObject, storage
from tenderos_backend.db.unit_of_work import UnitOfWork

_MISSING_OBJECT_CODES = frozenset({"404", "NoSuchKey"})


class DocumentFileMissingError(Exception):
    """The document's row exists and its object is not in storage."""


@dataclass
class OpenedFile:
    """A file ready to send: its length, its first piece (already read, so
    the route can look at the file's signature), and the rest."""

    length: int
    first_piece: bytes
    _stored: StoredObject

    async def pieces(self) -> AsyncIterator[bytes]:
        """The file a piece at a time. The object is closed when the last
        piece is sent and when the client goes away before it."""
        try:
            piece = self.first_piece
            while piece:
                yield piece
                piece = await self._stored.read_piece()
        finally:
            await self._stored.close()

    async def close(self) -> None:
        await self._stored.close()


async def _record(
    action_is_open: bool,
    document: Document,
    organization_id: uuid.UUID,
    user_id: uuid.UUID,
    restricted_to: str,
) -> None:
    async with UnitOfWork() as uow:
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(user_id),
            action="document_file_open" if action_is_open else "document_file_refuse",
            tender_id=document.tender_id,
            target_type="document",
            target_id=document.id,
            metadata={"kind": document.doc_type, "restricted_to": restricted_to},
        )
        await uow.commit()


async def record_refusal(
    document: Document, organization_id: uuid.UUID, user_id: uuid.UUID, restricted_to: str
) -> None:
    """A member asked for a need-to-know file their role may not open.
    Committed here, in its own transaction, before the route raises its
    403, so the error cannot roll the record back."""
    await _record(False, document, organization_id, user_id, restricted_to)


async def open_document_file(
    document: Document,
    organization_id: uuid.UUID,
    user_id: uuid.UUID,
    *,
    restricted_to: str | None,
) -> OpenedFile:
    """Opens the file for a caller already allowed to read it. For a
    need-to-know file (`restricted_to` set) the opening is recorded first;
    if that fails, the object is closed and the error goes up, so nothing
    is sent without its record."""
    try:
        stored = await storage.open(document.storage_key)
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") in _MISSING_OBJECT_CODES:
            raise DocumentFileMissingError(str(document.id)) from exc
        raise
    try:
        first_piece = await stored.read_piece()
        if restricted_to is not None:
            await _record(True, document, organization_id, user_id, restricted_to)
    except BaseException:
        await stored.close()
        raise
    return OpenedFile(length=stored.length, first_piece=first_piece, _stored=stored)
