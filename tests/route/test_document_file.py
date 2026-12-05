"""PR 54 (decision 0150): GET /documents/{document_id}/file sends a
document's bytes, and says about them only what is safe to say.

- The bytes are the stored bytes, whole, with their length.
- The type is the STORED one when it is one of the four an upload is
  validated as, else application/octet-stream. Only a stored PDF that
  starts as a PDF is inline; everything else is an attachment.
- Every file response is sandboxed and never cached, and carries TWO
  policy headers: its own and the default every API response carries. A
  JSON route carries only the default.
- No file name can break the header it sits in.
- A Range header is ignored: 200 and the whole file.
- The file is sent a piece at a time, never read whole.
- No token: 401. No document: 404. No file behind the row: 404.
- An upload stores the type its bytes were checked against, never the one
  the client claimed.

Who may open which kind is test_document_file_access.py; the record of
openings is test_document_file_audit.py.
"""

import io
import uuid
from email.message import Message
from email.utils import collapse_rfc2231_value

import docx
import pytest
from fastapi.testclient import TestClient
from file_world import DOCX, OCTET_STREAM, PDF, XLSX, FileWorld, build_file_world, stored_document
from tenderos_backend.db import storage as storage_module
from tenderos_backend.db.storage import STREAM_PIECE_BYTES, ObjectStorage, StoredObject
from tenderos_backend.db.unit_of_work import UnitOfWork

pytestmark = pytest.mark.asyncio

DEFAULT_POLICY = "default-src 'none'"
FILE_POLICY = "sandbox; default-src 'none'; frame-ancestors 'none'"
PDF_BYTES = b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n%%EOF\n"
HTML_BYTES = b"<!doctype html><html><script>document.title='ZXRAN'</script></html>"


@pytest.fixture
def world(client: TestClient, register_actor, add_member_with_role) -> FileWorld:
    return build_file_world(client, register_actor, add_member_with_role)


def _get(client: TestClient, world: FileWorld, document_id: str, **headers: str):
    return client.get(
        f"/documents/{document_id}/file", headers={**world.headers["admin"], **headers}
    )


async def test_a_pdf_is_sent_whole_and_shown_and_says_only_what_is_safe(
    client: TestClient, world: FileWorld
):
    document_id = await stored_document(
        world, kind="rfp", content=PDF_BYTES, filename="rfp.pdf", mime_type=PDF
    )

    response = _get(client, world, document_id)

    assert response.status_code == 200
    assert response.content == PDF_BYTES
    headers = response.headers
    assert headers["content-length"] == str(len(PDF_BYTES))
    assert headers["content-type"] == PDF
    assert (
        headers["content-disposition"] == "inline; filename=\"rfp.pdf\"; filename*=UTF-8''rfp.pdf"
    )
    assert headers["cache-control"] == "private, no-store"
    assert headers["accept-ranges"] == "none"
    assert headers["x-content-type-options"] == "nosniff"
    assert headers["x-frame-options"] == "DENY"
    # Both policies, each its own header: a browser enforces every one, so
    # the route's can only tighten the default, never replace it.
    assert sorted(headers.get_list("content-security-policy")) == sorted(
        [DEFAULT_POLICY, FILE_POLICY]
    )


async def test_a_json_route_carries_only_the_default_policy(client: TestClient, world: FileWorld):
    document_id = await stored_document(world, kind="rfp", content=PDF_BYTES)
    for path in (f"/documents/{document_id}", f"/tenders/{world.tender_id}/documents"):
        response = client.get(path, headers=world.headers["admin"])
        assert response.status_code == 200, response.text
        assert response.headers.get_list("content-security-policy") == [DEFAULT_POLICY]
    # An error from the file route is JSON too: one policy, no file header.
    refused = client.get(f"/documents/{uuid.uuid4()}/file", headers=world.headers["admin"])
    assert refused.status_code == 404
    assert refused.headers.get_list("content-security-policy") == [DEFAULT_POLICY]
    assert "content-disposition" not in refused.headers


# (stored type, the file's bytes) -> (served type, disposition)
SERVED = [
    # A stored PDF that starts as one: the only file a browser shows.
    ((PDF, PDF_BYTES), (PDF, "inline")),
    # Stored as a PDF, and the bytes are a web page: saved, never shown.
    ((PDF, HTML_BYTES), (PDF, "attachment")),
    ((PDF, b""), (PDF, "attachment")),
    # A PDF's bytes stored as something else: the stored type decides.
    ((OCTET_STREAM, PDF_BYTES), (OCTET_STREAM, "attachment")),
    ((None, PDF_BYTES), (OCTET_STREAM, "attachment")),
    # The other validated types: served as themselves, always saved.
    ((DOCX, b"PK\x03\x04docx"), (DOCX, "attachment")),
    ((XLSX, b"PK\x03\x04xlsx"), (XLSX, "attachment")),
    (("text/csv", b"a,b\n1,2\n"), ("text/csv", "attachment")),
    # A type no upload is validated as: bytes, whatever it claims to be.
    (("text/html", HTML_BYTES), (OCTET_STREAM, "attachment")),
    (("image/svg+xml", b"<svg onload='x'/>"), (OCTET_STREAM, "attachment")),
    (("application/xhtml+xml", HTML_BYTES), (OCTET_STREAM, "attachment")),
    (("text/html", PDF_BYTES), (OCTET_STREAM, "attachment")),
]


async def test_the_type_is_the_stored_one_and_only_a_real_pdf_is_shown(
    client: TestClient, world: FileWorld
):
    problems = []
    for (stored, content), (served, disposition) in SERVED:
        document_id = await stored_document(
            world, kind="rfp", content=content, filename="file.bin", mime_type=stored
        )
        response = _get(client, world, document_id)
        assert response.status_code == 200, response.text
        assert response.content == content
        got = (
            response.headers["content-type"].split(";")[0],
            response.headers["content-disposition"].split(";")[0],
        )
        if got != (served, disposition):
            problems.append(f"stored {stored!r}, {content[:12]!r}: {got}")
        # Whatever the type, the response is sandboxed and not sniffed.
        assert FILE_POLICY in response.headers.get_list("content-security-policy")
        assert response.headers["x-content-type-options"] == "nosniff"
    assert problems == []


HOSTILE_NAMES = [
    'a"; filename="evil.html',
    "a\r\nSet-Cookie: session=1.pdf",
    "a\nContent-Type: text/html\n\n<script>.pdf",
    "..\\..\\windows\\system32\\cmd.exe",
    "../../etc/passwd",
    "निविदा दस्तावेज़.pdf",
    "報價單 final (2).xlsx",
    # (A NUL cannot be stored in a text column, so no stored name has one.)
    "\x01\x02.pdf",
    "",
]


async def test_no_file_name_breaks_the_response(client: TestClient, world: FileWorld):
    for name in HOSTILE_NAMES:
        document_id = await stored_document(
            world, kind="rfp", content=PDF_BYTES, filename=name, mime_type=PDF
        )
        response = _get(client, world, document_id)
        assert response.status_code == 200, (name, response.text)
        assert response.content == PDF_BYTES
        # The name added no header and changed none.
        assert "set-cookie" not in response.headers
        assert response.headers["content-type"] == PDF
        header = response.headers["content-disposition"]
        message = Message()
        message["Content-Disposition"] = header
        params = message.get_params(header="content-disposition")
        assert [key for key, _ in params] == ["inline", "filename", "filename"], header
        plain = params[1][1]
        assert plain and not any(char in plain for char in '"\\/;%\r\n'), header
        printable = "".join(char for char in name if ord(char) >= 32)
        assert collapse_rfc2231_value(params[2][1]) == (printable or "document")


async def test_a_range_header_is_ignored(client: TestClient, world: FileWorld):
    document_id = await stored_document(world, kind="rfp", content=PDF_BYTES)
    for value in ("bytes=0-3", "bytes=5-", "bytes=-4", "bytes=0-0,5-9", "bytes=999999-"):
        response = _get(client, world, document_id, Range=value)
        assert response.status_code == 200, value
        assert response.content == PDF_BYTES
        assert "content-range" not in response.headers
        assert response.headers["accept-ranges"] == "none"


async def test_a_large_file_is_sent_a_piece_at_a_time(
    client: TestClient, world: FileWorld, monkeypatch
):
    content = b"%PDF-1.7\n" + bytes(range(256)) * 1100  # about 4.3 pieces
    document_id = await stored_document(world, kind="rfp", content=content)

    sizes: list[int] = []
    closed: list[int] = []
    real_read, real_close = StoredObject.read_piece, StoredObject.close

    async def read_piece(self):
        piece = await real_read(self)
        sizes.append(len(piece))
        return piece

    async def close(self):
        closed.append(1)
        await real_close(self)

    async def whole_file(self, key):
        raise AssertionError("the file route read the whole object into memory")

    monkeypatch.setattr(StoredObject, "read_piece", read_piece)
    monkeypatch.setattr(StoredObject, "close", close)
    monkeypatch.setattr(ObjectStorage, "get", whole_file)

    response = _get(client, world, document_id)

    assert response.status_code == 200
    assert response.content == content
    assert response.headers["content-length"] == str(len(content))
    # No piece larger than the piece size, more than one of them, and the
    # read that found the end.
    assert storage_module.STREAM_PIECE_BYTES == STREAM_PIECE_BYTES == 64 * 1024
    assert max(sizes) <= STREAM_PIECE_BYTES
    assert sum(sizes) == len(content)
    assert len([size for size in sizes if size]) >= len(content) // STREAM_PIECE_BYTES
    assert sizes[-1] == 0
    assert closed == [1], "the stored object is closed once the file is sent"


async def test_no_token_no_document_and_no_file(client: TestClient, world: FileWorld):
    document_id = await stored_document(world, kind="rfp", content=PDF_BYTES)
    assert client.get(f"/documents/{document_id}/file").status_code == 401

    assert _get(client, world, str(uuid.uuid4())).status_code == 404
    assert _get(client, world, "not-a-uuid").status_code in (404, 422)

    missing = await stored_document(world, kind="rfp", content=PDF_BYTES, in_storage=False)
    response = _get(client, world, missing)
    assert response.status_code == 404
    assert response.json() == {"detail": "The document's file was not found"}
    assert "content-disposition" not in response.headers


def _docx_bytes(text: str) -> bytes:
    document = docx.Document()
    document.add_paragraph(text)
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


async def test_an_upload_stores_the_type_its_bytes_were_checked_against(
    client: TestClient, world: FileWorld
):
    # A claim that is positively wrong is refused at upload, as before.
    for wrong in ("text/html", PDF):
        refused = client.post(
            f"/tenders/{world.tender_id}/documents",
            files={"file": ("rfp.docx", _docx_bytes("Refused."), wrong)},
            headers=world.headers["admin"],
        )
        assert refused.status_code == 415, refused.text

    # A client that asserts nothing (no type, or the generic one) is
    # accepted; before PR 54 its "nothing" was what got stored.
    for claimed in (OCTET_STREAM, "", DOCX):
        # Its own bytes each time: the same bytes again would be met as a
        # duplicate and nothing would be stored.
        content = _docx_bytes(f"The bidder must be registered ({claimed}).")
        uploaded = client.post(
            f"/tenders/{world.tender_id}/documents",
            files={"file": (f"rfp-{claimed.replace('/', '-')}.docx", content, claimed)},
            headers=world.headers["admin"],
        )
        assert uploaded.status_code in (200, 202), uploaded.text
        document_id = uploaded.json()["id"]
        assert uploaded.json()["mime_type"] == DOCX, claimed
        async with UnitOfWork() as uow:
            stored = await uow.documents.get(uuid.UUID(document_id))
        assert stored is not None and stored.mime_type == DOCX

        response = _get(client, world, document_id)
        assert response.status_code == 200
        assert response.content == content
        assert response.headers["content-type"] == DOCX
        assert response.headers["content-disposition"].startswith("attachment; ")
