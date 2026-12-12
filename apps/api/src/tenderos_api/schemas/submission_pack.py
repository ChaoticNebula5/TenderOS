"""PR 61: the bid's submission pack, as GET /tenders/{id}/submission-pack
serves it (plan section 8). What the pack is and says, never what it holds:
the entries are names, sizes and hashes, and the file itself is the
download's."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel
from tenderos_backend.domain.services.submission_pack_service import PackView

PackState = Literal[
    "signed_off",
    "changed_since_sign_off",
    "sign_off_unrecorded",
    "not_signed_off",
]


class SubmissionPackSignOff(BaseModel):
    gate_id: UUID
    decided_by_name: str | None
    decided_at: datetime | None
    waived: bool


class SubmissionPackEntry(BaseModel):
    path: str
    bytes: int
    sha256: str


class SubmissionPackResponse(BaseModel):
    built_at: datetime
    built_by_name: str | None
    file_size_bytes: int
    sha256: str
    state: PackState
    # The generated files (and pricing/) that differ from what was signed
    # off; empty unless state is changed_since_sign_off.
    changed_files: list[str]
    sign_off: SubmissionPackSignOff | None
    entries: list[SubmissionPackEntry]
    # False when a pack built now would differ: the bid changed, or the
    # sign-off that counts did, after this one was built.
    up_to_date: bool

    @classmethod
    def from_view(cls, view: PackView) -> "SubmissionPackResponse":
        pack = view.pack
        sign_off = None
        if pack.sign_off_gate_id is not None:
            sign_off = SubmissionPackSignOff(
                gate_id=pack.sign_off_gate_id,
                decided_by_name=view.sign_off_decided_by_name,
                decided_at=view.sign_off_decided_at,
                waived=view.sign_off_waived,
            )
        return cls(
            built_at=pack.built_at,
            built_by_name=view.built_by_name,
            file_size_bytes=pack.file_size_bytes,
            sha256=pack.sha256,
            state=pack.state,  # type: ignore[arg-type]
            changed_files=list(pack.changed_files),
            sign_off=sign_off,
            entries=[SubmissionPackEntry(**entry) for entry in pack.manifest],
            up_to_date=view.up_to_date,
        )
