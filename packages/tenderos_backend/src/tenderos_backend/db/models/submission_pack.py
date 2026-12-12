import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    TIMESTAMP,
    BigInteger,
    CheckConstraint,
    ForeignKey,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from tenderos_backend.db.models.base import Base, UUIDPrimaryKeyMixin

# PR 61 (migration 063, D6). What a pack says about the sign-off it reflects:
# - signed_off: the latest run's approved sign-off recorded a basis of this
#   format, and the pack's basis equals it;
# - changed_since_sign_off: the bases differ (changed_files names the files);
# - sign_off_unrecorded: the sign-off recorded no basis (approved before PR
#   61), or one of another format, which is never compared;
# - not_signed_off: the latest run has no approved sign-off.
PACK_SIGNED_OFF = "signed_off"
PACK_CHANGED_SINCE_SIGN_OFF = "changed_since_sign_off"
PACK_SIGN_OFF_UNRECORDED = "sign_off_unrecorded"
PACK_NOT_SIGNED_OFF = "not_signed_off"
PACK_STATES = (
    PACK_SIGNED_OFF,
    PACK_CHANGED_SINCE_SIGN_OFF,
    PACK_SIGN_OFF_UNRECORDED,
    PACK_NOT_SIGNED_OFF,
)


def _sql_list(values: tuple[str, ...]) -> str:
    return ",".join(f"'{value}'" for value in values)


class SubmissionPack(UUIDPrimaryKeyMixin, Base):
    """The bid's newest submission pack: one row per bid.

    A build stores its zip under its own key, then replaces this row in the
    transaction that finishes its operation, and deletes the old object
    after that commits ("Decisions after CC's review", item 2: only the
    newest pack is kept). The zip itself is in object storage; this row says
    where, what is in it (manifest) and what it reflects (state, basis).
    """

    __tablename__ = "submission_packs"
    __table_args__ = (
        UniqueConstraint("tender_id", name="uq_submission_pack_tender"),
        UniqueConstraint("storage_key", name="uq_submission_pack_storage_key"),
        CheckConstraint("file_size_bytes > 0", name="ck_submission_pack_size"),
        CheckConstraint("sha256 ~ '^[0-9a-f]{64}$'", name="ck_submission_pack_sha256"),
        CheckConstraint("basis_hash ~ '^[0-9a-f]{64}$'", name="ck_submission_pack_basis_hash"),
        CheckConstraint(f"state IN ({_sql_list(PACK_STATES)})", name="ck_submission_pack_state"),
        # A pack names the sign-off it reflects exactly when there is one.
        CheckConstraint(
            "(state = 'not_signed_off') = (sign_off_gate_id IS NULL)",
            name="ck_submission_pack_sign_off",
        ),
    )

    tender_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenders.id", ondelete="CASCADE"), nullable=False
    )
    # The build that made it. NO ACTION: operations are never deleted on
    # their own; both rows go with the tender's cascade.
    operation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("async_operations.id"), nullable=False
    )
    built_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    built_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, server_default=func.now()
    )
    storage_key: Mapped[str] = mapped_column(nullable=False)
    file_size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    sha256: Mapped[str] = mapped_column(nullable=False)
    state: Mapped[str] = mapped_column(nullable=False)
    # NO ACTION: a gate row goes only with its run, which goes only with the
    # tender, and the tender's cascade takes this row first or with it.
    sign_off_gate_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("approval_gates.id"), nullable=True
    )
    # D6: {"format": n, "files": {name: sha256}}, over the snapshot's stored
    # values; basis_hash is the hash of the whole.
    basis: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    basis_hash: Mapped[str] = mapped_column(nullable=False)
    changed_files: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, server_default=text("'[]'::jsonb")
    )
    # Each entry of the zip: {"path", "bytes", "sha256"}, in zip order.
    manifest: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, nullable=False)
