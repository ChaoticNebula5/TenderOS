"""A hand-made PackInputs tree for the submission pack's unit tests.

No database: every value is fixed here (ids are uuid.UUID(int=n), hashes are
computed from short texts), so a test can change one value and see what
moves. Every name and value is fake.
"""

import dataclasses
import hashlib
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

from tenderos_backend.submission_pack.inputs import (
    Claim,
    Entry,
    FileRef,
    Item,
    Location,
    Match,
    PackInputs,
    Person,
    RequirementInput,
    Role,
    Section,
    SignOff,
    Tender,
)

DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
PDF = "application/pdf"


def uid(n: int) -> uuid.UUID:
    return uuid.UUID(int=n)


def digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def file_ref(n: int, mime_type: str, content: bytes, version: int = 1) -> FileRef:
    return FileRef(
        document_id=uid(n),
        version=version,
        mime_type=mime_type,
        sha256=hashlib.sha256(content).hexdigest(),
        file_size_bytes=len(content),
        storage_key=f"test/pack/{n}",
    )


# The stored files' bytes, by storage key (for a fake storage).
RESUME_BYTES = b"%PDF-1.4 fake resume of Asha"
MATCHED_BYTES = b"%PDF-1.4 fake signed cover letter"
WORKBOOK_BYTES = b"PK fake pricing workbook"
# The one knowledge item's valid-until date (the evidence index shows it).
VALID_UNTIL = date(2027, 3, 31)


def place(
    n: int,
    *,
    filename: str | None = "rfp.docx",
    kind: str | None = "rfp",
    page: int | None = None,
    sheet: str | None = None,
    heading: tuple[str, ...] = (),
    item_title: str | None = None,
    source_kind: str | None = None,
    valid_until: date | None = None,
) -> Location:
    return Location(
        chunk_id=uid(n) if filename else None,
        document_id=uid(n + 1) if filename else None,
        filename=filename,
        document_kind=kind if filename else None,
        page_num=page,
        sheet_name=sheet,
        heading_path=heading,
        knowledge_item_id=uid(n + 2) if item_title else None,
        knowledge_item_title=item_title,
        source_kind=source_kind,
        no_longer_in_file=False,
        document_superseded=False,
        valid_until=valid_until,
    )


def pack_inputs() -> PackInputs:
    resume = file_ref(900, PDF, RESUME_BYTES)
    matched = file_ref(910, PDF, MATCHED_BYTES)
    workbook = file_ref(920, XLSX, WORKBOOK_BYTES, version=2)
    asha = Person(
        knowledge_item_id=uid(300),
        name="Asha Rao",
        employee_code="E-1",
        current_title="Project Manager",
        years_experience=Decimal("12.0"),
        availability_status="available",
        archived=False,
        resume=resume,
    )
    ravi = Person(
        knowledge_item_id=uid(301),
        name="Ravi Iyer",
        employee_code=None,
        current_title=None,
        years_experience=None,
        availability_status="unknown",
        archived=True,
        resume=None,
    )
    return PackInputs(
        tender=Tender(
            id=uid(1), name="Fake Metro Signalling", tender_number="T-2026/01", client_name=None
        ),
        sections=(
            Section(
                uid(10), "Company Overview", 1, "We are a fake company.\n\nSecond line.", "review"
            ),
            Section(uid(11), "Technical Approach", 2, "We will install signals.", "draft"),
            Section(uid(12), "Annex Notes", 1, "   ", "draft"),
        ),
        requirements=(
            RequirementInput(
                id=uid(20),
                display_code="TEC-001",
                category="technical",
                mandatory=True,
                requirement_text="The bidder shall supply signals.",
                source_mark_reason=None,
                entry=Entry(uid(21), "fully_compliant", "Supplied before.", "analysis", True, True),
                sources=(place(100, page=3),),
                evidence=(
                    place(
                        110,
                        filename=None,
                        item_title="Signals project",
                        source_kind="past_project",
                        valid_until=VALID_UNTIL,
                    ),
                ),
            ),
            RequirementInput(
                id=uid(30),
                display_code="TEC-002",
                category="eligibility",
                mandatory=False,
                requirement_text="=SUM(A1) is not a formula here.",
                source_mark_reason="replaced",
                entry=Entry(uid(31), "partially_compliant", None, "reviewer", False, False),
                sources=(place(120, sheet="BOQ", filename="boq.xlsx", kind="annexure"),),
                evidence=(),
            ),
        ),
        roles=(
            Role(
                uid(40),
                "Project Manager",
                "fp-pm",
                Decimal("10"),
                ("PMP",),
                (),
                (asha, ravi),
            ),
            Role(uid(41), "Site Engineer", "fp-se", None, (), (), ()),
        ),
        claims=(
            Claim(
                uid(50),
                "Company Overview",
                "We delivered ten signal projects.",
                0,
                "grounded",
                (place(130, heading=("Annex A", "Projects")),),
            ),
        ),
        items=(
            Item(
                uid(60),
                "Signed cover letter",
                True,
                "present",
                "fp-cover",
                place(140, page=1),
                Match(matched.document_id, True, True, matched),
            ),
            Item(
                uid(61),
                "Bank guarantee",
                True,
                "needs_review",
                "fp-bank",
                None,
                Match(uid(999), False, True, None),
            ),
        ),
        workbooks=(workbook,),
        sign_off=None,
        earlier_sign_off=False,
    )


def signed(inputs: PackInputs, basis: dict | None, *, waived: int = 0) -> PackInputs:
    """The same inputs with a sign-off holding `basis`."""
    return dataclasses.replace(
        inputs,
        sign_off=SignOff(
            gate_id=uid(70),
            decided_by_name="Fake Approver",
            decided_at=datetime(2026, 12, 12, 6, 0, tzinfo=UTC),
            waived=waived > 0,
            waived_count=waived,
            basis=basis,
        ),
    )


def stored_objects() -> dict[str, bytes]:
    inputs = pack_inputs()
    found = {}
    for role in inputs.roles:
        for person in role.people:
            if person.resume:
                found[person.resume.storage_key] = RESUME_BYTES
    for item in inputs.items:
        if item.match and item.match.file:
            found[item.match.file.storage_key] = MATCHED_BYTES
    for workbook in inputs.workbooks:
        found[workbook.storage_key] = WORKBOOK_BYTES
    return found
