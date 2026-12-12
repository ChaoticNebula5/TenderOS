"""What one build reads: the bid in one snapshot, as plain frozen values.

reader.py fills this tree inside one REPEATABLE READ READ ONLY transaction
(D3); everything after that works from it alone: the basis (basis.py), the
five generated files (documents.py), the about file (about.py) and the list
of files to copy (build.py). Nothing here holds a database row or a
session, so the transaction can end before any file is read from storage,
and a test can build a pack from a hand-made tree with no database at all.

Every value is stored, as stored: codes, ids, stored text, versions, flags.
No word a file renders is here (words.py has those), which is what lets the
basis hash this tree's values and stay unmoved when a word changes (D6).
"""

import uuid
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal


@dataclass(frozen=True)
class FileRef:
    """A stored file the pack copies: a résumé, a matched document or a
    pricing workbook."""

    document_id: uuid.UUID
    version: int
    mime_type: str | None
    sha256: str
    file_size_bytes: int
    storage_key: str


@dataclass(frozen=True)
class Location:
    """Where a requirement, an answer's evidence, a claim's evidence or a
    submission item comes from: a place in a file, a knowledge item, or
    both, or neither (an evidence link with no source left)."""

    chunk_id: uuid.UUID | None
    document_id: uuid.UUID | None
    filename: str | None
    document_kind: str | None
    page_num: int | None
    sheet_name: str | None
    heading_path: tuple[str, ...]
    knowledge_item_id: uuid.UUID | None
    knowledge_item_title: str | None
    # The evidence link's source_kind ('employee', 'certification', ...);
    # None for a requirement's or an item's source.
    source_kind: str | None
    no_longer_in_file: bool
    document_superseded: bool
    # The knowledge item's valid-until date, as stored; None for a source or
    # a link with no item. Shown, never judged: the link's validity_status is
    # the record of match time and is never updated, and judging against
    # today would make the pack's bytes depend on the build date (D16).
    valid_until: date | None


@dataclass(frozen=True)
class Entry:
    """A requirement's compliance answer."""

    id: uuid.UUID
    status: str
    reasoning_summary: str | None
    decided_by: str  # 'analysis' or 'reviewer'
    human_approved: bool
    # compliance_service.analysed_current_wording's answer, read in the
    # snapshot.
    current_wording: bool


@dataclass(frozen=True)
class RequirementInput:
    id: uuid.UUID
    display_code: str
    category: str
    mandatory: bool
    requirement_text: str
    source_mark_reason: str | None
    entry: Entry | None
    # The primary citation first, then the others (list_citations' order).
    sources: tuple[Location, ...]
    # The answer's evidence, in (created_at, id) order.
    evidence: tuple[Location, ...]


@dataclass(frozen=True)
class Section:
    """The latest version of one proposal section."""

    id: uuid.UUID
    section_name: str
    version: int
    content: str
    status: str  # 'draft' means no person edited it (D8)


@dataclass(frozen=True)
class Person:
    knowledge_item_id: uuid.UUID
    name: str
    employee_code: str | None
    current_title: str | None
    years_experience: Decimal | None
    availability_status: str
    archived: bool
    resume: FileRef | None


@dataclass(frozen=True)
class Role:
    id: uuid.UUID
    role_name: str
    content_fingerprint: str
    min_experience_years: Decimal | None
    required_skills: tuple[str, ...]
    required_certs: tuple[str, ...]
    # The selected people, by (name, employee code, knowledge item id).
    people: tuple[Person, ...]


@dataclass(frozen=True)
class Claim:
    """A current factual claim of the latest sections."""

    id: uuid.UUID
    section_name: str
    claim_text: str
    span_start: int | None
    grounding_status: str
    evidence: tuple[Location, ...]


@dataclass(frozen=True)
class Match:
    """The document a submission item is matched to, and whether the pack
    may include it: only a current document of this bid (D17)."""

    document_id: uuid.UUID
    on_this_bid: bool
    current: bool
    file: FileRef | None  # None when the row is gone or has no size


@dataclass(frozen=True)
class Item:
    id: uuid.UUID
    name: str
    mandatory: bool
    status: str
    content_fingerprint: str
    source: Location | None
    match: Match | None


@dataclass(frozen=True)
class SignOff:
    """The latest run's approved final-readiness gate (D9)."""

    gate_id: uuid.UUID
    decided_by_name: str | None
    decided_at: datetime | None
    waived: bool
    waived_count: int
    # decision_payload["pack_basis"]; None for a sign-off from before PR 61.
    basis: dict | None


@dataclass(frozen=True)
class Tender:
    id: uuid.UUID
    name: str
    tender_number: str | None
    client_name: str | None


@dataclass(frozen=True)
class PackInputs:
    tender: Tender
    sections: tuple[Section, ...]  # template order, then by name
    requirements: tuple[RequirementInput, ...]  # by display_code
    roles: tuple[Role, ...]
    claims: tuple[Claim, ...]  # section template order, span, id
    items: tuple[Item, ...]  # by (name case-folded, fingerprint)
    workbooks: tuple[FileRef, ...]  # current pricing workbooks, oldest first
    sign_off: SignOff | None
    # The latest run has none, but an earlier run was signed off (D9).
    earlier_sign_off: bool
