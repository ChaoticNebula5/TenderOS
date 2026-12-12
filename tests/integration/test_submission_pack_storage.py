"""PR 61 (B11), build step 1: two facts about the test stack's object
storage (VersityGW) that the pack relies on, run rather than read.

- test_put_file_multipart (D5): ObjectStorage.put_file sends a 20 MiB file
  as a multipart upload in 8 MiB parts (three parts, counted at the S3
  client), and the object read back is the file, byte for byte.
- test_a_download_in_flight_when_its_object_is_deleted (D4): a stream
  opened and part read, then the object deleted, then read to its end.
  Whether the server keeps serving a deleted object is not known by
  reading; the test records which happened (printed, read with -rP) and
  holds only what must hold either way: never a wrong file. Either the
  bytes are the whole object, or the stream ends short or fails, which the
  download route's Content-Length turns into a length error at the client.

Every value is fake; each object is deleted at the end.
"""

import asyncio
import hashlib
import os
import tempfile
import uuid

import pytest
from botocore.exceptions import BotoCoreError, ClientError
from tenderos_backend.db.storage import PUT_FILE_PART_BYTES, storage

pytestmark = pytest.mark.asyncio

MIB = 1024 * 1024
SIZE = 20 * MIB
# The S3 calls an upload can make, counted at the client.
UPLOAD_CALLS = ("PutObject", "CreateMultipartUpload", "UploadPart", "CompleteMultipartUpload")


def _content(size: int) -> bytes:
    return os.urandom(size)


async def _read_all(key: str) -> bytes:
    stream = await storage.open(key)
    pieces: list[bytes] = []
    try:
        while piece := await stream.read_piece():
            pieces.append(piece)
    finally:
        await stream.close()
    return b"".join(pieces)


async def test_put_file_multipart():
    content = _content(SIZE)
    key = f"test/{uuid.uuid4().hex}/pack.zip"
    calls: list[str] = []

    def count(event_name: str, **_kwargs) -> None:
        calls.append(event_name.rsplit(".", 1)[-1])

    client = storage._client
    for operation in UPLOAD_CALLS:
        client.meta.events.register(f"before-call.s3.{operation}", count)
    try:
        with tempfile.TemporaryFile() as file:
            file.write(content)
            file.seek(0)
            await storage.put_file(key, file, "application/zip")
        stored = await _read_all(key)
        head = await asyncio.to_thread(client.head_object, Bucket=storage._bucket, Key=key)
    finally:
        for operation in UPLOAD_CALLS:
            client.meta.events.unregister(f"before-call.s3.{operation}", count)
        await storage.delete(key)

    parts = -(-SIZE // PUT_FILE_PART_BYTES)
    assert parts == 3
    assert calls == ["CreateMultipartUpload", *["UploadPart"] * parts, "CompleteMultipartUpload"]
    assert len(stored) == SIZE
    assert hashlib.sha256(stored).hexdigest() == hashlib.sha256(content).hexdigest()
    assert head["ContentType"] == "application/zip"
    print(  # noqa: T201 - the probe's outcome, read with -rP
        f"multipart: {calls.count('UploadPart')} parts; ETag {head['ETag']!r}; "
        f"ContentLength {head['ContentLength']}"
    )


async def test_a_download_in_flight_when_its_object_is_deleted():
    content = _content(SIZE)
    key = f"test/{uuid.uuid4().hex}/pack.zip"
    await storage.put(key, content, "application/zip")

    stream = await storage.open(key)
    assert stream.length == SIZE
    received = bytearray()
    failure: str | None = None
    try:
        received += await stream.read_piece()
        await storage.delete(key)
        while piece := await stream.read_piece():
            received += piece
    except (BotoCoreError, ClientError, OSError) as exc:
        failure = type(exc).__name__
    finally:
        await stream.close()
        await storage.delete(key)

    whole = bytes(received) == content
    if failure is None and whole:
        outcome = "whole: the deleted object was served to its end"
    elif failure is None:
        outcome = f"short: the stream ended after {len(received)} of {SIZE} bytes"
    else:
        outcome = f"failed: {failure} after {len(received)} of {SIZE} bytes"
    print(f"download while deleted: {outcome}")  # noqa: T201 - read with -rP

    # Never a wrong file: what arrived is a prefix of the object, and only
    # the whole object is ever complete.
    assert content.startswith(bytes(received))
    assert whole or len(received) < SIZE
    # The object is gone afterwards.
    with pytest.raises(ClientError):
        await storage.open(key)
