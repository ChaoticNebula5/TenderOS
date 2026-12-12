import asyncio
from dataclasses import dataclass
from typing import IO

import boto3
from boto3.s3.transfer import TransferConfig
from botocore.config import Config as BotoConfig
from botocore.exceptions import ClientError
from botocore.response import StreamingBody

from tenderos_backend.core.config import settings

# put_file's parts: boto3's own default of 8 MiB, written out so the
# multipart threshold is a fact of this code, not of a library default, and
# the probe test can size its file past it. One thread: the worker uploads
# one pack at a time, and parts in order keep the memory to one part.
PUT_FILE_PART_BYTES = 8 * 1024 * 1024
_PUT_FILE_CONFIG = TransferConfig(
    multipart_threshold=PUT_FILE_PART_BYTES,
    multipart_chunksize=PUT_FILE_PART_BYTES,
    max_concurrency=1,
    use_threads=False,
)


class ObjectStorage:
    """Thin wrapper around a boto3 S3 client pointed at the S3-compatible
    store (VersityGW locally and in CI; any S3 server via S3_ENDPOINT_URL).

    boto3 is a synchronous library - every method here wraps its blocking
    calls in asyncio.to_thread internally, so no caller (API route or worker
    job) can accidentally call the raw client and stall the event loop the
    way B2's asyncio.run()-per-iteration bug once did.
    """

    def __init__(self) -> None:
        self._client = boto3.client(
            "s3",
            endpoint_url=settings.s3_endpoint_url,
            aws_access_key_id=settings.s3_access_key,
            aws_secret_access_key=settings.s3_secret_key,
            region_name=settings.s3_region,
            config=BotoConfig(signature_version="s3v4"),
        )
        self._bucket = settings.s3_bucket
        self._bucket_ready = False
        self._ensure_bucket_lock = asyncio.Lock()

    async def _ensure_bucket(self) -> None:
        if self._bucket_ready:
            return
        async with self._ensure_bucket_lock:
            if self._bucket_ready:
                return

            def _create_if_missing() -> None:
                try:
                    self._client.head_bucket(Bucket=self._bucket)
                except ClientError:
                    self._client.create_bucket(Bucket=self._bucket)

            await asyncio.to_thread(_create_if_missing)
            self._bucket_ready = True

    async def put(self, key: str, data: bytes, content_type: str | None = None) -> None:
        await self._ensure_bucket()
        extra = {"ContentType": content_type} if content_type else {}
        await asyncio.to_thread(
            self._client.put_object, Bucket=self._bucket, Key=key, Body=data, **extra
        )

    async def put_file(self, key: str, fileobj: IO[bytes], content_type: str | None = None) -> None:
        """PR 61: stores an open binary file from its current position to its
        end, for an object too large to hold in memory (the submission pack,
        built in a temporary file). boto3's upload_fileobj sends it in parts
        of PUT_FILE_PART_BYTES once it is larger than one part (a multipart
        upload), and aborts the upload if a part fails, so a failure leaves
        no object under the key. The caller keeps the file open and closes
        it."""
        await self._ensure_bucket()
        extra = {"ContentType": content_type} if content_type else {}
        await asyncio.to_thread(
            self._client.upload_fileobj,
            fileobj,
            self._bucket,
            key,
            ExtraArgs=extra or None,
            Config=_PUT_FILE_CONFIG,
        )

    async def get(self, key: str) -> bytes:
        await self._ensure_bucket()
        response = await asyncio.to_thread(self._client.get_object, Bucket=self._bucket, Key=key)
        return await asyncio.to_thread(response["Body"].read)

    async def delete(self, key: str) -> None:
        """PR 57b: removes a stored file, a removed document's once no row
        names its key any more. Called after the row's delete has
        committed, so a failure here leaves a file no row names, never a row
        without its file. S3 answers a delete of a missing key with success,
        so a repeat is harmless."""
        await self._ensure_bucket()
        await asyncio.to_thread(self._client.delete_object, Bucket=self._bucket, Key=key)

    async def open(self, key: str) -> "StoredObject":
        """The object as a stream (PR 54, the file route): its length, and
        its bytes a piece at a time, so serving a 50 MB file holds one piece
        in memory and not the file. `get` stays for the parse job, which
        needs the whole file anyway."""
        await self._ensure_bucket()
        response = await asyncio.to_thread(self._client.get_object, Bucket=self._bucket, Key=key)
        return StoredObject(length=int(response["ContentLength"]), _body=response["Body"])


# One piece of a streamed object. 64 KiB: large enough that a 50 MB file is
# under a thousand reads, small enough to be nothing in memory.
STREAM_PIECE_BYTES = 64 * 1024


@dataclass
class StoredObject:
    """An object opened for streaming. Read it with `read_piece` until it
    returns b"", then `close` (also on any early exit: the connection goes
    back to the client's pool)."""

    length: int
    _body: StreamingBody

    async def read_piece(self) -> bytes:
        return await asyncio.to_thread(self._body.read, STREAM_PIECE_BYTES)

    async def close(self) -> None:
        await asyncio.to_thread(self._body.close)


storage = ObjectStorage()
