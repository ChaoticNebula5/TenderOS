"""The pack's five generated files, from the snapshot's PackInputs.

Each function returns the file's bytes, already repacked by
ooxml.deterministic_ooxml, so the same inputs give the same bytes (D16).
Columns, sorts and missing-value words are section 3 of the plan; the sorts
themselves are the reader's (inputs are already in order). Every text goes
through the build's one Cleaner (D14); every word for a stored code comes
from words.py.

The xlsx layout is one bold header row, frozen, and fixed column widths,
nothing more: these files are for the client's reader, not a dashboard.
"""

import io
import uuid
from collections.abc import Sequence
from decimal import Decimal

from docx import Document as new_docx
from docx.document import Document as Docx
from docx.opc.constants import RELATIONSHIP_TYPE
from openpyxl import Workbook
from openpyxl.styles import Font
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet

from tenderos_backend.submission_pack import words
from tenderos_backend.submission_pack.inputs import Location, PackInputs, RequirementInput
from tenderos_backend.submission_pack.names import FilePlan
from tenderos_backend.submission_pack.ooxml import deterministic_ooxml
from tenderos_backend.submission_pack.text import Cleaner

Cell = str | int | float | None
_BOLD = Font(bold=True)
_CREATOR = "TenderOS"


# ----------------------------------------------------------------------
# Shared
# ----------------------------------------------------------------------


def _number(value: Decimal | None) -> int | float | None:
    if value is None:
        return None
    return int(value) if value == value.to_integral_value() else float(value)


def _file_place(place: Location) -> str:
    """Where in a file: "{file} p. {page}", "{file}, sheet {name}",
    "{file}, {heading > path}", or the file alone."""
    if place.filename is None:
        return ""
    if place.page_num is not None:
        return f"{place.filename} p. {place.page_num}"
    if place.sheet_name:
        return f"{place.filename}, sheet {place.sheet_name}"
    if place.heading_path:
        return f"{place.filename}, {' > '.join(place.heading_path)}"
    return place.filename


def _item_name(place: Location) -> str:
    if place.knowledge_item_title is None:
        return ""
    kind = words.EVIDENCE_KIND.get(place.source_kind or "", words.OTHER.lower())
    return f"{place.knowledge_item_title} ({kind})"


def _notes(place: Location) -> list[str]:
    notes = []
    if place.no_longer_in_file:
        notes.append(words.NO_LONGER_IN_FILE)
    if place.document_superseded:
        notes.append(words.OLDER_VERSION)
    return notes


def location_text(place: Location) -> str:
    """One location as one line of text, its notes after it."""
    text = ", ".join(part for part in (_item_name(place), _file_place(place)) if part)
    return " ".join([text, *_notes(place)]).strip()


def _sheet(
    workbook: Workbook,
    cleaner: Cleaner,
    title: str,
    columns: Sequence[tuple[str, int]],
    rows: Sequence[Sequence[Cell]],
) -> Worksheet:
    sheet = workbook.create_sheet(title)
    for index, (heading, width) in enumerate(columns, start=1):
        cell = sheet.cell(row=1, column=index)
        cleaner.write(cell, heading)
        cell.font = _BOLD
        sheet.column_dimensions[get_column_letter(index)].width = width
    for row_index, row in enumerate(rows, start=2):
        for index, value in enumerate(row, start=1):
            cleaner.write(sheet.cell(row=row_index, column=index), value)
    sheet.freeze_panes = "A2"
    return sheet


def _workbook() -> Workbook:
    workbook = Workbook()
    workbook.remove(workbook.active)
    workbook.properties.creator = _CREATOR
    workbook.properties.lastModifiedBy = _CREATOR
    return workbook


def _save(workbook: Workbook) -> bytes:
    out = io.BytesIO()
    workbook.save(out)
    return deterministic_ooxml(out.getvalue())


# ----------------------------------------------------------------------
# proposal.docx
# ----------------------------------------------------------------------


def _drop_thumbnail(document: Docx) -> None:
    """python-docx's default template carries docProps/thumbnail.jpeg, a
    blank page a file browser would show as the proposal's preview. Dropping
    the package relationship drops the entry and its content type on save."""
    rels = document.part.package.rels
    for r_id in [r for r, rel in rels.items() if rel.reltype == RELATIONSHIP_TYPE.THUMBNAIL]:
        rels.pop(r_id)


def proposal(inputs: PackInputs, cleaner: Cleaner) -> bytes:
    document = new_docx()
    _drop_thumbnail(document)
    tender_name = cleaner.text(inputs.tender.name)
    properties = document.core_properties
    properties.title = tender_name
    properties.author = ""
    properties.last_modified_by = ""
    properties.revision = 1

    document.add_heading(tender_name, level=0)
    if inputs.tender.tender_number:
        document.add_paragraph(cleaner.text(f"Tender {inputs.tender.tender_number}"))
    for section in inputs.sections:
        if not section.content.strip():
            continue  # named in the about file instead
        document.add_heading(cleaner.text(section.section_name), level=1)
        for line in section.content.split("\n"):
            if line.strip():
                document.add_paragraph(cleaner.text(line))

    out = io.BytesIO()
    document.save(out)
    return deterministic_ooxml(out.getvalue())


# ----------------------------------------------------------------------
# compliance-statement.xlsx
# ----------------------------------------------------------------------

_COMPLIANCE_COLUMNS = (
    ("Code", 10),
    ("Category", 14),
    ("Mandatory", 11),
    ("Requirement", 60),
    ("Status", 20),
    ("Answer", 60),
    ("Decided by", 28),
    ("Evidence", 50),
    ("Note", 36),
)


def _compliance_row(requirement: RequirementInput) -> list[Cell]:
    entry = requirement.entry
    evidence = [text for text in (location_text(p) for p in requirement.evidence) if text]
    notes = []
    if entry is not None and not entry.current_wording:
        notes.append(words.WORDING_CHANGED)
    if requirement.source_mark_reason is not None:
        notes.append(words.word(words.SOURCE_MARK, requirement.source_mark_reason))
    return [
        requirement.display_code,
        words.word(words.CATEGORY, requirement.category),
        words.yes_no(requirement.mandatory),
        requirement.requirement_text,
        words.word(words.COMPLIANCE, entry.status) if entry else words.NOT_CHECKED,
        entry.reasoning_summary if entry else None,
        words.decided_by(entry.decided_by, entry.human_approved) if entry else None,
        "; ".join(evidence) if evidence else words.NONE_LINKED,
        "; ".join(notes) or None,
    ]


def compliance_statement(inputs: PackInputs, cleaner: Cleaner) -> bytes:
    rows = [_compliance_row(r) for r in inputs.requirements]
    deviations: list[list[Cell]] = [
        row
        for requirement, row in zip(inputs.requirements, rows, strict=True)
        if requirement.entry is not None and requirement.entry.status in words.DEVIATIONS
    ]
    if not deviations:
        deviations = [[words.NO_DEVIATIONS]]
    workbook = _workbook()
    _sheet(workbook, cleaner, "Compliance", _COMPLIANCE_COLUMNS, rows)
    _sheet(workbook, cleaner, "Deviations", _COMPLIANCE_COLUMNS, deviations)
    return _save(workbook)


# ----------------------------------------------------------------------
# team.xlsx
# ----------------------------------------------------------------------

_TEAM_COLUMNS = (
    ("Role", 30),
    ("Minimum years", 15),
    ("Required skills", 40),
    ("Required certifications", 40),
    ("Person", 28),
    ("Title", 28),
    ("Years of experience", 20),
    ("Availability", 16),
    ("Résumé", 36),
    ("Note", 40),
)


def team(inputs: PackInputs, plan: FilePlan, cleaner: Cleaner) -> bytes:
    roles_of: dict[uuid.UUID, list[str]] = {}
    for role in inputs.roles:
        for person in role.people:
            roles_of.setdefault(person.knowledge_item_id, []).append(role.role_name)

    rows: list[list[Cell]] = []
    for role in inputs.roles:
        role_cells: list[Cell] = [
            role.role_name,
            _number(role.min_experience_years)
            if role.min_experience_years is not None
            else words.NOT_STATED,
            "; ".join(role.required_skills) or words.NONE_STATED,
            "; ".join(role.required_certs) or words.NONE_STATED,
        ]
        if not role.people:
            rows.append([*role_cells, words.NO_ONE_SELECTED])
            continue
        for person in role.people:
            notes = []
            if person.archived:
                notes.append(words.ARCHIVED)
            notes.extend(
                words.ALSO_SELECTED.format(role=other)
                for other in roles_of[person.knowledge_item_id]
                if other != role.role_name
            )
            rows.append(
                [
                    *role_cells,
                    person.name,
                    person.current_title or words.NOT_RECORDED,
                    _number(person.years_experience)
                    if person.years_experience is not None
                    else words.NOT_RECORDED,
                    words.word(words.AVAILABILITY, person.availability_status),
                    plan.resumes.get(person.knowledge_item_id, words.NO_RESUME),
                    "; ".join(notes) or None,
                ]
            )
    workbook = _workbook()
    _sheet(workbook, cleaner, "Team", _TEAM_COLUMNS, rows)
    return _save(workbook)


# ----------------------------------------------------------------------
# evidence-index.xlsx
# ----------------------------------------------------------------------

_PLACE_COLUMNS = (
    ("File", 36),
    ("Kind of file", 20),
    ("Page", 8),
    ("Sheet", 18),
    ("Section heading", 40),
    ("Knowledge item", 36),
    ("Valid until", 14),
    ("Note", 30),
)


def _place_cells(place: Location) -> list[Cell]:
    # The item's date as stored, as text; the pack does not judge it against
    # the build date (inputs.Location.valid_until says why).
    return [
        place.filename,
        words.word(words.DOCUMENT_KIND, place.document_kind) or None,
        place.page_num,
        place.sheet_name,
        " > ".join(place.heading_path) or None,
        _item_name(place) or None,
        None if place.valid_until is None else words.day_text(place.valid_until),
        " ".join(_notes(place)) or None,
    ]


def evidence_index(inputs: PackInputs, cleaner: Cleaner) -> bytes:
    by_requirement: list[list[Cell]] = []
    for requirement in inputs.requirements:
        places = [(words.REQUIREMENT_SOURCE, p) for p in requirement.sources] + [
            (words.COMPLIANCE_EVIDENCE, p) for p in requirement.evidence
        ]
        if not places:
            by_requirement.append([requirement.display_code, None, words.NO_LOCATION])
        for link, place in places:
            by_requirement.append([requirement.display_code, link, *_place_cells(place)])

    by_claim: list[list[Cell]] = []
    number_in_section: dict[str, int] = {}
    for claim in inputs.claims:
        number = number_in_section.get(claim.section_name, 0) + 1
        number_in_section[claim.section_name] = number
        claim_cells: list[Cell] = [
            claim.section_name,
            number,
            claim.claim_text,
            words.word(words.GROUNDING, claim.grounding_status),
        ]
        if not claim.evidence:
            by_claim.append([*claim_cells, words.NO_EVIDENCE_LINKED])
        for place in claim.evidence:
            by_claim.append([*claim_cells, *_place_cells(place)])

    workbook = _workbook()
    _sheet(
        workbook,
        cleaner,
        "By requirement",
        (("Code", 10), ("Link", 22), *_PLACE_COLUMNS),
        by_requirement,
    )
    _sheet(
        workbook,
        cleaner,
        "By claim",
        (("Section", 26), ("Claim no.", 10), ("Claim", 60), ("Grounding", 22), *_PLACE_COLUMNS),
        by_claim,
    )
    return _save(workbook)


# ----------------------------------------------------------------------
# submission-documents.xlsx
# ----------------------------------------------------------------------

_ITEM_COLUMNS = (
    ("Document required", 40),
    ("Mandatory", 11),
    ("Status", 16),
    ("File in this pack", 40),
    ("Source", 40),
    ("Note", 50),
)


def left_out_note(on_this_bid: bool, current: bool) -> str | None:
    """Why a matched file is not in the pack (D17), or None if it is."""
    if not on_this_bid:
        return words.MATCH_NOT_ON_BID
    if not current:
        return words.MATCH_OLDER_VERSION
    return None


def submission_documents(inputs: PackInputs, plan: FilePlan, cleaner: Cleaner) -> bytes:
    rows: list[list[Cell]] = []
    for item in inputs.items:
        path = None
        note = None
        if item.match is not None:
            path = plan.matched.get(item.match.document_id)
            note = left_out_note(item.match.on_this_bid, item.match.current)
        rows.append(
            [
                item.name,
                words.yes_no(item.mandatory),
                words.word(words.ITEM_STATUS, item.status),
                path,
                (location_text(item.source) if item.source else "") or words.NO_SOURCE,
                note,
            ]
        )
    if not rows:
        rows = [[words.NO_ITEMS]]
    workbook = _workbook()
    _sheet(workbook, cleaner, "Required documents", _ITEM_COLUMNS, rows)
    return _save(workbook)
