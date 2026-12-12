"""What a pack holds, as a hash per file, and its sign-off state (D6).

The basis is computed twice: when the sign-off is approved (stored in its
decision_payload as "pack_basis") and at every build. If the two are equal,
the pack holds what was signed off.

What goes in: the stored values that feed each generated file and folder,
from the snapshot's PackInputs: ids, codes, stored text, statuses as stored,
versions, flags, and each copied file's document id and SHA-256. What stays
out: every word a file renders (words.py), names of reviewers and editors,
the build's time and builder, and the layout. So rewording a status or
adding a column moves no basis, and a signed-off bid does not read changed
because TenderOS was upgraded.

PACK_BASIS_FORMAT moves only when what goes in changes. A sign-off basis of
another format is not compared: the pack says the sign-off is unrecorded,
never that the bid changed. tests/unit/test_submission_pack_basis.py pins a
fixture's hash, so any change to what goes in fails there first.
"""

import json
import uuid
from dataclasses import dataclass
from decimal import Decimal

from tenderos_backend.core.hashing import sha256_hex
from tenderos_backend.db.models.submission_pack import (
    PACK_CHANGED_SINCE_SIGN_OFF,
    PACK_NOT_SIGNED_OFF,
    PACK_SIGN_OFF_UNRECORDED,
    PACK_SIGNED_OFF,
)
from tenderos_backend.submission_pack import names
from tenderos_backend.submission_pack.inputs import (
    FileRef,
    Location,
    PackInputs,
    RequirementInput,
)

PACK_BASIS_FORMAT = 1

# The parts the basis hashes, in the zip's order: the five generated files
# and the pricing folder. The about file is not one: it describes the state,
# and would make the basis depend on itself.
PRICING_FOLDER = f"{names.PRICING}/"
PARTS: tuple[str, ...] = (
    names.PROPOSAL,
    names.COMPLIANCE,
    names.TEAM,
    names.EVIDENCE,
    names.SUBMISSION_DOCUMENTS,
    PRICING_FOLDER,
)


def _id(value: uuid.UUID | None) -> str | None:
    return None if value is None else str(value)


def _number(value: Decimal | None) -> str | None:
    # A number as text, so 5, 5.0 and 5.00 hash alike and no float rounds.
    return None if value is None else format(value.normalize(), "f")


def _file(file: FileRef | None) -> dict | None:
    if file is None:
        return None
    return {"document": _id(file.document_id), "sha256": file.sha256}


def _location(place: Location) -> dict:
    return {
        "chunk": _id(place.chunk_id),
        "document": _id(place.document_id),
        "filename": place.filename,
        "kind": place.document_kind,
        "page": place.page_num,
        "sheet": place.sheet_name,
        "heading": list(place.heading_path),
        "item": _id(place.knowledge_item_id),
        "item_title": place.knowledge_item_title,
        "source_kind": place.source_kind,
        "no_longer_in_file": place.no_longer_in_file,
        "superseded": place.document_superseded,
        "valid_until": None if place.valid_until is None else place.valid_until.isoformat(),
    }


def _proposal(inputs: PackInputs) -> dict:
    return {
        "tender": {"name": inputs.tender.name, "number": inputs.tender.tender_number},
        "sections": [
            {
                "id": _id(section.id),
                "name": section.section_name,
                "version": section.version,
                "content": section.content,
            }
            for section in inputs.sections
        ],
    }


def _requirement(requirement: RequirementInput) -> dict:
    entry = requirement.entry
    return {
        "id": _id(requirement.id),
        "code": requirement.display_code,
        "category": requirement.category,
        "mandatory": requirement.mandatory,
        "text": requirement.requirement_text,
        "mark": requirement.source_mark_reason,
        "entry": None
        if entry is None
        else {
            "id": _id(entry.id),
            "status": entry.status,
            "reasoning": entry.reasoning_summary,
            "decided_by": entry.decided_by,
            "human_approved": entry.human_approved,
            "current_wording": entry.current_wording,
        },
        "evidence": [_location(place) for place in requirement.evidence],
    }


def _compliance(inputs: PackInputs) -> dict:
    return {"requirements": [_requirement(r) for r in inputs.requirements]}


def _team(inputs: PackInputs) -> dict:
    return {
        "roles": [
            {
                "id": _id(role.id),
                "name": role.role_name,
                "min_years": _number(role.min_experience_years),
                "skills": list(role.required_skills),
                "certs": list(role.required_certs),
                "people": [
                    {
                        "item": _id(person.knowledge_item_id),
                        "name": person.name,
                        "code": person.employee_code,
                        "title": person.current_title,
                        "years": _number(person.years_experience),
                        "availability": person.availability_status,
                        "archived": person.archived,
                        "resume": _file(person.resume),
                    }
                    for person in role.people
                ],
            }
            for role in inputs.roles
        ]
    }


def _evidence(inputs: PackInputs) -> dict:
    return {
        "requirements": [
            {
                "code": requirement.display_code,
                "sources": [_location(place) for place in requirement.sources],
                "evidence": [_location(place) for place in requirement.evidence],
            }
            for requirement in inputs.requirements
        ],
        "claims": [
            {
                "id": _id(claim.id),
                "section": claim.section_name,
                "text": claim.claim_text,
                "span_start": claim.span_start,
                "grounding": claim.grounding_status,
                "evidence": [_location(place) for place in claim.evidence],
            }
            for claim in inputs.claims
        ],
    }


def _submission_documents(inputs: PackInputs) -> dict:
    return {
        "items": [
            {
                "id": _id(item.id),
                "name": item.name,
                "mandatory": item.mandatory,
                "status": item.status,
                "fingerprint": item.content_fingerprint,
                "source": None if item.source is None else _location(item.source),
                "match": None
                if item.match is None
                else {
                    "document": _id(item.match.document_id),
                    "on_this_bid": item.match.on_this_bid,
                    "current": item.match.current,
                    "file": _file(item.match.file),
                },
            }
            for item in inputs.items
        ]
    }


def _pricing(inputs: PackInputs) -> dict:
    return {"workbooks": [_file(file) for file in inputs.workbooks]}


_PART_VALUES = {
    names.PROPOSAL: _proposal,
    names.COMPLIANCE: _compliance,
    names.TEAM: _team,
    names.EVIDENCE: _evidence,
    names.SUBMISSION_DOCUMENTS: _submission_documents,
    PRICING_FOLDER: _pricing,
}


def canonical(value: object) -> bytes:
    """One byte string per value: keys sorted, no spaces, UTF-8 as is."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode(
        "utf-8"
    )


def part_values(inputs: PackInputs) -> dict[str, dict]:
    """What each part's hash is taken over (for tests and for reading)."""
    return {part: _PART_VALUES[part](inputs) for part in PARTS}


def compute(inputs: PackInputs) -> dict:
    """{"format": 1, "files": {part: sha256}, "hash": sha256 of the files}."""
    files = {part: sha256_hex(canonical(value)) for part, value in part_values(inputs).items()}
    return {
        "format": PACK_BASIS_FORMAT,
        "files": files,
        "hash": sha256_hex(canonical({"format": PACK_BASIS_FORMAT, "files": files})),
    }


@dataclass(frozen=True)
class PackState:
    state: str
    changed_files: tuple[str, ...]


def state_of(basis: dict, inputs: PackInputs) -> PackState:
    """The pack's state against the sign-off that counts (plan section 5)."""
    sign_off = inputs.sign_off
    if sign_off is None:
        return PackState(PACK_NOT_SIGNED_OFF, ())
    signed = sign_off.basis
    if (
        not isinstance(signed, dict)
        or signed.get("format") != PACK_BASIS_FORMAT
        or not isinstance(signed.get("files"), dict)
    ):
        # Before PR 61, or recorded in a form this version cannot compare.
        return PackState(PACK_SIGN_OFF_UNRECORDED, ())
    signed_files = signed["files"]
    changed = tuple(part for part in PARTS if basis["files"].get(part) != signed_files.get(part))
    if changed:
        return PackState(PACK_CHANGED_SINCE_SIGN_OFF, changed)
    return PackState(PACK_SIGNED_OFF, ())
