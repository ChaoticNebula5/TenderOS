"""Every name inside the pack is TenderOS's own (PR 61, D13).

Uploaded file names are free text: a name such as "../x", "C:\\x" or one
holding a NUL must never become a path inside the zip. So:

- the six generated files have fixed names;
- an uploaded file is `{folder}/{nn}-{slug}.{ext}`: `nn` its position (two
  digits, three past 99), so two equal slugs still differ; the slug from
  the person's name, the item's name, or a fixed word, as NFKD, then ASCII
  letters, digits and hyphens only, at most 60 characters, and a fixed word
  when nothing is left (an all-Devanagari name, say); the extension from the
  stored, validated type, never from the uploaded name.

Every entry name matches ENTRY_NAME (test_entry_names_are_tenderos_own).
"""

import re
import unicodedata
import uuid
from dataclasses import dataclass

from tenderos_backend.submission_pack.inputs import FileRef, PackInputs

ABOUT = "internal-about-this-pack.txt"
PROPOSAL = "proposal.docx"
COMPLIANCE = "compliance-statement.xlsx"
TEAM = "team.xlsx"
EVIDENCE = "evidence-index.xlsx"
SUBMISSION_DOCUMENTS = "submission-documents.xlsx"
# The generated files, in the zip's order, the about file first.
GENERATED = (ABOUT, PROPOSAL, COMPLIANCE, TEAM, EVIDENCE, SUBMISSION_DOCUMENTS)

RESUMES = "resumes"
MATCHED = "submission-documents"
PRICING = "pricing"
# The uploaded files' folders, in the zip's order after the generated files.
FOLDERS = (RESUMES, MATCHED, PRICING)

ENTRY_NAME = re.compile(r"^[a-z0-9-]+(/[0-9]{2,3}-[a-z0-9-]+)?\.(txt|docx|xlsx|pdf)$")

MAX_SLUG = 60

# The validated upload types (apps/api routes/documents.py allows .pdf,
# .docx and .xlsx only), by stored MIME type.
_EXTENSIONS = {
    "application/pdf": "pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
}


class UnknownFileTypeError(ValueError):
    """A stored file of a type no upload may have: never named in the pack."""


def slug(value: str, fallback: str) -> str:
    """Lower-case ASCII letters, digits and single hyphens, at most MAX_SLUG
    characters; `fallback` when nothing is left."""
    ascii_only = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode("ascii")
    words = re.sub(r"[^a-z0-9]+", "-", ascii_only.lower()).strip("-")
    cut = words[:MAX_SLUG].strip("-")
    return cut or fallback


def extension(mime_type: str | None) -> str:
    found = _EXTENSIONS.get(mime_type or "")
    if found is None:
        raise UnknownFileTypeError(mime_type)
    return found


def numbered(folder: str, position: int, name: str, fallback: str, mime_type: str | None) -> str:
    """The entry name of the `position`-th file (from 1) in `folder`."""
    if position < 1:
        raise ValueError("positions count from 1")
    width = 2 if position < 100 else 3
    return f"{folder}/{position:0{width}d}-{slug(name, fallback)}.{extension(mime_type)}"


@dataclass(frozen=True)
class FilePlan:
    """Which stored files the pack copies, and the entry name of each."""

    # knowledge item id -> the résumé's entry name, for a selected person
    # with a résumé on file (one file per person, in order of first
    # appearance across the roles).
    resumes: dict[uuid.UUID, str]
    # document id -> entry name, for a document a submission item is matched
    # to that is a current document of this bid (one file per document).
    matched: dict[uuid.UUID, str]
    # (entry name, file) in the zip's order: résumés, matched documents,
    # pricing workbooks, each by position.
    copies: tuple[tuple[str, FileRef], ...]


def plan_files(inputs: PackInputs) -> FilePlan:
    copies: list[tuple[str, FileRef]] = []

    resumes: dict[uuid.UUID, str] = {}
    for role in inputs.roles:
        for person in role.people:
            if person.resume is None or person.knowledge_item_id in resumes:
                continue
            path = numbered(
                RESUMES, len(resumes) + 1, person.name, "person", person.resume.mime_type
            )
            resumes[person.knowledge_item_id] = path
            copies.append((path, person.resume))

    matched: dict[uuid.UUID, str] = {}
    for item in inputs.items:
        match = item.match
        if match is None or not (match.on_this_bid and match.current) or match.file is None:
            continue
        if match.document_id in matched:
            continue
        path = numbered(MATCHED, len(matched) + 1, item.name, "document", match.file.mime_type)
        matched[match.document_id] = path
        copies.append((path, match.file))

    for position, workbook in enumerate(inputs.workbooks, start=1):
        path = numbered(
            PRICING,
            position,
            f"pricing-workbook-v{workbook.version}",
            "pricing-workbook",
            workbook.mime_type,
        )
        copies.append((path, workbook))

    return FilePlan(resumes=resumes, matched=matched, copies=tuple(copies))
