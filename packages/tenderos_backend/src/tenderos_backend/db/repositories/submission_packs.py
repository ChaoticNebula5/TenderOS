import uuid
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.db.models.submission_pack import SubmissionPack


class SubmissionPackRepository:
    """The bid's one submission_packs row (migration 063)."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get(self, tender_id: uuid.UUID) -> SubmissionPack | None:
        return await self._session.scalar(
            select(SubmissionPack).where(SubmissionPack.tender_id == tender_id)
        )

    async def get_for_update(self, tender_id: uuid.UUID) -> SubmissionPack | None:
        """The row under its row lock, for publishing: the caller replaces it
        in the same transaction and deletes the old object after commit."""
        return await self._session.scalar(
            select(SubmissionPack).where(SubmissionPack.tender_id == tender_id).with_for_update()
        )

    async def replace(
        self,
        tender_id: uuid.UUID,
        *,
        operation_id: uuid.UUID,
        built_by: uuid.UUID | None,
        storage_key: str,
        file_size_bytes: int,
        sha256: str,
        state: str,
        sign_off_gate_id: uuid.UUID | None,
        basis: dict[str, Any],
        basis_hash: str,
        changed_files: list[str],
        manifest: list[dict[str, Any]],
    ) -> str | None:
        """Make this the bid's pack, and return the storage key it replaced
        (None for a bid's first pack), for the caller to delete after commit.

        Read under the row lock, then updated in place or inserted. Two
        publishes of one bid cannot race here: each runs in the transaction
        that finishes its operation under its claim token, and a bid has at
        most one active build (uq_async_operation_active). If one ever did,
        uq_submission_pack_tender refuses the second insert, so the caller's
        transaction fails whole rather than leaving two rows.

        built_at is the database's now() on both paths: the time of the
        publishing transaction, which is when the pack became the bid's."""
        values: dict[str, Any] = {
            "operation_id": operation_id,
            "built_by": built_by,
            "storage_key": storage_key,
            "file_size_bytes": file_size_bytes,
            "sha256": sha256,
            "state": state,
            "sign_off_gate_id": sign_off_gate_id,
            "basis": basis,
            "basis_hash": basis_hash,
            "changed_files": changed_files,
            "manifest": manifest,
        }
        current = await self.get_for_update(tender_id)
        if current is None:
            self._session.add(SubmissionPack(tender_id=tender_id, **values))
            await self._session.flush()
            return None
        replaced_key = current.storage_key
        await self._session.execute(
            update(SubmissionPack)
            .where(SubmissionPack.id == current.id)
            .values(**values, built_at=func.now())
            .execution_options(synchronize_session=False)
        )
        # The loaded row is stale now; a later get in this session reads the
        # new values instead of the identity map's.
        self._session.expire(current)
        return replaced_key
