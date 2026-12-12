"""Fixed bytes for a generated .docx or .xlsx, and for the pack's own zip
(PR 61, D16: the same bid state gives the same pack bytes).

Adapted from scripts/synthetic_common.py's deterministic_ooxml (measured
2026-10-22, probed again for PR 61 on 2026-12-12): the backend may not import
scripts. What varies between two saves of one document, for both python-docx
and openpyxl: every zip entry's timestamp, and the created and modified dates
in docProps/core.xml (openpyxl stamps `modified` at save time whatever the
workbook says). Each entry is rewritten in its own order with a fixed time,
fixed attributes and the platform byte pinned, so Windows and Linux agree.

Why the entries here are deflated when the script's are stored: deflate
output depends on the zlib build, and the script's bytes are compared across
machines (fixture manifests pin their SHA-256), so it stores them and is left
as it is. Nothing compares pack bytes across machines: whether a pack is up
to date, and which files changed since the sign-off, come from the basis,
a hash over stored values (basis.py), never from file bytes. So one image
gives the same bytes for the same bid, and another zlib build changes only
bytes nobody compares. Deflating takes proposal.docx from about 830 KB to
about 35 KB (python-docx's template styles were most of it).

fixed_entry, which the pack's own entries use, stays stored: those entries
are .docx, .xlsx, PDF and other uploaded files, already compressed.
"""

import io
import re
import zipfile

# The earliest time a zip entry can hold.
FIXED_ZIP_TIME = (1980, 1, 1, 0, 0, 0)
_FIXED_W3CDTF = b"2026-01-01T00:00:00Z"
_CORE_DATES = re.compile(rb"(<dcterms:(?:created|modified)\b[^>]*>)[^<]*(</dcterms:)")
# Set here, not left to zlib's default, so a change of default changes nothing.
_INNER_LEVEL = 6


def fixed_entry(name: str) -> zipfile.ZipInfo:
    """A zip entry header with nothing in it that depends on when or where
    it was written: the pack's own entries use it too."""
    info = zipfile.ZipInfo(name, date_time=FIXED_ZIP_TIME)
    info.compress_type = zipfile.ZIP_STORED
    info.create_system = 3
    info.external_attr = 0o644 << 16
    return info


def deterministic_ooxml(content: bytes) -> bytes:
    """The same .docx or .xlsx with every write-time value fixed."""
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(content)) as src, zipfile.ZipFile(out, "w") as dst:
        for info in src.infolist():
            data = src.read(info.filename)
            if info.filename == "docProps/core.xml":
                data = _CORE_DATES.sub(rb"\g<1>" + _FIXED_W3CDTF + rb"\g<2>", data)
            dst.writestr(
                fixed_entry(info.filename),
                data,
                compress_type=zipfile.ZIP_DEFLATED,
                compresslevel=_INNER_LEVEL,
            )
    return out.getvalue()
