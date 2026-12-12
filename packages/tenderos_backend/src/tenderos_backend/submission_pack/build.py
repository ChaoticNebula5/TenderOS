"""The pack's zip, from the snapshot's inputs and the bid's stored files.

Two steps, so the size check and the generated files run before any stored
file is read:

- `prepare`: the basis, the state, the file plan and the six generated
  files' bytes, from PackInputs alone (no storage, no database).
- `write_zip`: the entries in their fixed order (the about file, the five
  files, then résumés, matched documents and pricing workbooks, each by
  position), every header from ooxml.fixed_entry, into a file the caller
  owns (a TemporaryFile: D5). Each stored object is copied in 64 KiB pieces
  and checked against its row's size and SHA-256 as it goes.

The same inputs and the same stored bytes give the same zip bytes (D16).
"""

import hashlib
import zipfile
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import IO

from botocore.exceptions import ClientError

from tenderos_backend.core.hashing import sha256_hex
from tenderos_backend.db.storage import StoredObject
from tenderos_backend.submission_pack import about, basis, documents, names
from tenderos_backend.submission_pack.basis import PackState
from tenderos_backend.submission_pack.inputs import FileRef, PackInputs
from tenderos_backend.submission_pack.names import FilePlan
from tenderos_backend.submission_pack.ooxml import fixed_entry
from tenderos_backend.submission_pack.text import Cleaner

OpenObject = Callable[[str], Awaitable[StoredObject]]

# What S3 answers for a key that is not there (document_file_service's own
# list); any other storage error is not "missing" and goes up as it is.
MISSING_OBJECT_CODES = frozenset({"404", "NoSuchKey"})


class PackFileMissingError(Exception):
    """A file the pack needs is not in storage, or its bytes are not the
    ones its row records (PACK_FILE_MISSING): a pack never silently lacks a
    file, nor holds one other than the one the manifest names."""


@dataclass(frozen=True)
class Prepared:
    basis: dict
    state: PackState
    plan: FilePlan
    # The six generated files, about file first, in the zip's order.
    generated: tuple[tuple[str, bytes], ...]
    # Every entry as (name, bytes, sha256), in the zip's order.
    manifest: tuple[tuple[str, int, str], ...]

    def copy_bytes(self) -> int:
        return sum(file.file_size_bytes for _, file in self.plan.copies)


def prepare(inputs: PackInputs) -> Prepared:
    computed = basis.compute(inputs)
    state = basis.state_of(computed, inputs)
    plan = names.plan_files(inputs)
    cleaner = Cleaner()
    five = (
        (names.PROPOSAL, documents.proposal(inputs, cleaner)),
        (names.COMPLIANCE, documents.compliance_statement(inputs, cleaner)),
        (names.TEAM, documents.team(inputs, plan, cleaner)),
        (names.EVIDENCE, documents.evidence_index(inputs, cleaner)),
        (names.SUBMISSION_DOCUMENTS, documents.submission_documents(inputs, plan, cleaner)),
    )
    others = [(name, len(data), sha256_hex(data)) for name, data in five] + [
        (name, file.file_size_bytes, file.sha256) for name, file in plan.copies
    ]
    about_bytes = about.about_file(inputs, state, others, cleaner.stripped)
    generated = ((names.ABOUT, about_bytes), *five)
    manifest = ((names.ABOUT, len(about_bytes), sha256_hex(about_bytes)), *others)
    return Prepared(computed, state, plan, generated, manifest)


async def _copy(
    archive: zipfile.ZipFile, name: str, file: FileRef, open_object: OpenObject
) -> None:
    try:
        stored = await open_object(file.storage_key)
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") in MISSING_OBJECT_CODES:
            raise PackFileMissingError(name) from exc
        raise
    digest = hashlib.sha256()
    size = 0
    try:
        info = fixed_entry(name)
        info.file_size = file.file_size_bytes
        with archive.open(info, "w") as entry:
            while piece := await stored.read_piece():
                digest.update(piece)
                size += len(piece)
                entry.write(piece)
    finally:
        await stored.close()
    if size != file.file_size_bytes or digest.hexdigest() != file.sha256:
        raise PackFileMissingError(name)


async def write_zip(out: IO[bytes], prepared: Prepared, open_object: OpenObject) -> None:
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as archive:
        for name, data in prepared.generated:
            archive.writestr(fixed_entry(name), data)
        for name, file in prepared.plan.copies:
            await _copy(archive, name, file, open_object)
