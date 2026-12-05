"""What a file response says about itself (PR 54, decision 0150): its type,
whether the browser may show it, its name, and its policy.

Files are user uploads, so every answer here assumes the worst of the
bytes. Pure functions, no I/O, so each rule has its own unit test
(tests/unit/test_file_headers.py); routes/document_files.py puts them on
the response.

The rules:

- The type is the STORED one, and only when it is one of the four types an
  upload can be validated as. Anything else, none included, is served as
  application/octet-stream. It is never worked out from the file's name.
- Only a PDF is shown by the browser (inline), and only when both the stored
  type says PDF and the file's first bytes are the PDF signature. Every
  other file is an attachment, which a browser saves and does not render.
- The file's name goes into Content-Disposition twice (RFC 6266): a plain
  ASCII fallback, and the real name percent-encoded as UTF-8 (RFC 5987) for
  the browsers that read it. Neither can end the header or start another.
- The policy sandboxes the response: if a browser ever does render it, it
  runs no script and has no origin.

These headers protect a browser that NAVIGATES to the file. The web app
does not: it fetches the bytes with its token and builds its own Blob, and
decides that Blob's type itself (apps/web/src/api/client.ts,
fetchDocumentFile), because a Blob carries none of these headers.
"""

from urllib.parse import quote

PDF = "application/pdf"
OCTET_STREAM = "application/octet-stream"

# The types an upload is validated as (routes/documents.py, _ALLOWED_TYPES),
# sorted. A stored type outside this list is not served.
SERVED_TYPES: frozenset[str] = frozenset(
    {
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "text/csv",
    }
)

_PDF_SIGNATURE = b"%PDF-"

# Sandboxed: no script, no forms, no same-origin access, and nothing may
# frame it. Sent beside the default policy every API response carries
# (main.py); a browser enforces both.
FILE_CONTENT_SECURITY_POLICY = "sandbox; default-src 'none'; frame-ancestors 'none'"

_FALLBACK_NAME = "document"


def served_content_type(stored: str | None) -> str:
    """The Content-Type for a file whose stored type is `stored`."""
    return stored if stored in SERVED_TYPES else OCTET_STREAM


def is_inline_pdf(stored: str | None, first_bytes: bytes) -> bool:
    """Whether the browser may show this file: a stored PDF that starts as
    one. Both, because the stored type of an old upload is what a client
    claimed, and the signature alone says nothing about how it was stored."""
    return stored == PDF and first_bytes.startswith(_PDF_SIGNATURE)


def _ascii_fallback(filename: str) -> str:
    """The name as plain printable ASCII with nothing that means something
    inside a quoted header value: no quote, no backslash, no path
    separator, no control character. A name with nothing left is
    "document"."""
    kept = [char if (32 <= ord(char) < 127 and char not in '"\\/;%') else "_" for char in filename]
    cleaned = "".join(kept).strip(" .")
    return cleaned if cleaned.strip("_") else _FALLBACK_NAME


def content_disposition(filename: str, *, inline: bool) -> str:
    """Content-Disposition for a file named `filename` (the stored name,
    never a value from the request).

    filename* is the real name, percent-encoded as UTF-8 with no character
    left as it is except letters, digits and "-._~" (RFC 5987's attr-char,
    less the ones a careless parser might mistake), so no byte of the name
    can close the parameter. A control character is dropped first: no file
    is named with one, and a CR or LF must never reach a header."""
    printable = "".join(char for char in filename if ord(char) >= 32 and ord(char) != 127)
    encoded = quote(printable, safe="-._~") or _FALLBACK_NAME
    disposition = "inline" if inline else "attachment"
    return f"{disposition}; filename=\"{_ascii_fallback(printable)}\"; filename*=UTF-8''{encoded}"
