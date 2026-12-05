"""PR 54 (decision 0150): what a file response says about itself
(tenderos_api/file_headers.py). Files are user uploads, so every rule is
tested against the worst name and type an upload could have.
"""

from email.message import Message
from email.utils import collapse_rfc2231_value
from urllib.parse import unquote

import pytest
from tenderos_api.file_headers import (
    FILE_CONTENT_SECURITY_POLICY,
    OCTET_STREAM,
    SERVED_TYPES,
    content_disposition,
    is_inline_pdf,
    served_content_type,
)

PDF = "application/pdf"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def test_the_served_types_are_the_four_an_upload_is_validated_as():
    # Written out, sorted.
    assert frozenset({PDF, XLSX, DOCX, "text/csv"}) == SERVED_TYPES


@pytest.mark.parametrize("stored", sorted([PDF, DOCX, XLSX, "text/csv"]))
def test_a_validated_type_is_served_as_itself(stored):
    assert served_content_type(stored) == stored


@pytest.mark.parametrize(
    "stored",
    [
        None,
        "",
        "text/html",
        "image/svg+xml",
        "application/xhtml+xml",
        "text/javascript",
        "application/octet-stream",
        "APPLICATION/PDF",
        "application/pdf; charset=utf-8",
        "text/html, application/pdf",
    ],
)
def test_any_other_stored_type_is_served_as_bytes(stored):
    assert served_content_type(stored) == OCTET_STREAM


def test_only_a_stored_pdf_that_starts_as_one_is_shown():
    assert is_inline_pdf(PDF, b"%PDF-1.7\n...") is True
    # Stored as a PDF, and the bytes are a web page.
    assert is_inline_pdf(PDF, b"<html><script>alert(1)</script>") is False
    assert is_inline_pdf(PDF, b"") is False
    assert is_inline_pdf(PDF, b" %PDF-1.7") is False
    # A PDF's bytes stored as anything else.
    for stored in (None, OCTET_STREAM, "text/html", DOCX, "APPLICATION/PDF"):
        assert is_inline_pdf(stored, b"%PDF-1.7") is False, stored


def test_the_policy_sandboxes_the_response():
    directives = [part.strip() for part in FILE_CONTENT_SECURITY_POLICY.split(";")]
    assert directives == ["sandbox", "default-src 'none'", "frame-ancestors 'none'"]


def _parsed(header: str) -> Message:
    """The header as Python's own RFC 2231 parser reads it."""
    message = Message()
    message["Content-Disposition"] = header
    return message


def test_a_plain_name():
    header = content_disposition("rfp.pdf", inline=True)
    assert header == "inline; filename=\"rfp.pdf\"; filename*=UTF-8''rfp.pdf"
    assert content_disposition("rfp.docx", inline=False).startswith("attachment; ")


HOSTILE_NAMES = [
    'a".pdf',
    'a"; filename="evil.html',
    "a\r\nSet-Cookie: x=1.pdf",
    "a\nContent-Type: text/html\n\n<script>.pdf",
    "..\\..\\windows\\system32\\cmd.exe",
    "../../etc/passwd",
    "a;b=c.pdf",
    "a%0d%0aX: y.pdf",
    "निविदा दस्तावेज़.pdf",
    "報價單 final (2).xlsx",
    "name with spaces.docx",
    "\x00\x01\x02.pdf",
    "\x7f.pdf",
    "'.pdf",
    "a*b.pdf",
    "",
    "   ",
    "...",
    "\r\n",
]


@pytest.mark.parametrize("name", HOSTILE_NAMES)
def test_no_name_can_end_the_header_or_start_another(name):
    for inline in (True, False):
        header = content_disposition(name, inline=inline)
        # One line, plain ASCII, no control character.
        assert all(32 <= ord(char) < 127 for char in header), header
        disposition, plain, encoded = header.split("; ")
        assert disposition == ("inline" if inline else "attachment")

        # filename="...": a quoted value holding no quote and no backslash,
        # so the closing quote is the header's own.
        assert plain.startswith('filename="') and plain.endswith('"')
        inner = plain[len('filename="') : -1]
        assert inner != ""
        for char in '"\\/;%':
            assert char not in inner, (char, header)

        # filename*=UTF-8''...: only letters, digits, "-._~" and percent
        # escapes, so nothing in it is a separator.
        assert encoded.startswith("filename*=UTF-8''")
        value = encoded[len("filename*=UTF-8''") :]
        assert value != ""
        assert all(char.isalnum() or char in "-._~%" for char in value), header
        assert all(ord(char) < 128 for char in value)

        # And a real parser reads back exactly three parts: the disposition
        # and the name twice (Python's parser decodes filename* and reports
        # it under "filename" too, as a (charset, language, value) tuple).
        params = _parsed(header).get_params(header="content-disposition")
        assert [key for key, _ in params] == [disposition, "filename", "filename"]
        assert params[1][1] == inner
        assert params[2][1][0] == "UTF-8"
        assert collapse_rfc2231_value(params[2][1]) == unquote(value)


def test_the_real_name_survives_in_the_encoded_form():
    for name in ("निविदा दस्तावेज़.pdf", "報價單 final (2).xlsx", "a;b=c.pdf", "'.pdf", "a*b.pdf"):
        header = content_disposition(name, inline=False)
        value = header.split("filename*=UTF-8''", 1)[1]
        assert unquote(value) == name


def test_a_control_character_is_dropped_not_encoded():
    header = content_disposition("a\r\nb\x00c\x7f.pdf", inline=False)
    assert header == "attachment; filename=\"abc.pdf\"; filename*=UTF-8''abc.pdf"
    assert "%0D" not in header.upper() and "%0A" not in header.upper()


def test_a_name_with_nothing_left_is_called_document():
    for name in ("", "   ", "...", "\r\n", "\x00"):
        header = content_disposition(name, inline=False)
        assert 'filename="document"' in header, (name, header)
    # A name of only non-ASCII letters keeps its real name in filename*.
    header = content_disposition("報價單", inline=False)
    assert 'filename="document"' in header
    assert unquote(header.split("filename*=UTF-8''", 1)[1]) == "報價單"
