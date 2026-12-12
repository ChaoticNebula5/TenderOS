"""PR 61 (D6): the pack's basis, the hash per file of what the pack holds,
and the state it gives against a sign-off. From the hand-made tree in
tests/pack_inputs.py; no database.
"""

import dataclasses
import hashlib
import json
from datetime import UTC, date, datetime

import pytest
from pack_inputs import digest, pack_inputs, signed, uid
from tenderos_backend.db.models.submission_pack import (
    PACK_CHANGED_SINCE_SIGN_OFF,
    PACK_NOT_SIGNED_OFF,
    PACK_SIGN_OFF_UNRECORDED,
    PACK_SIGNED_OFF,
)
from tenderos_backend.submission_pack import basis, build, documents, names, words
from tenderos_backend.submission_pack.inputs import PackInputs

PIN_MESSAGE = (
    "the pack basis changed: if this is intended, move PACK_BASIS_FORMAT and update this pin; "
    "signed-off bids will then read as unrecorded, not changed."
)


def _files(inputs: PackInputs) -> dict[str, str]:
    return basis.compute(inputs)["files"]


# ----------------------------------------------------------------------
# What moves the basis, and what does not
# ----------------------------------------------------------------------


def _with_section_content(inputs: PackInputs) -> PackInputs:
    section = dataclasses.replace(inputs.sections[0], content="Edited by a person.")
    return dataclasses.replace(inputs, sections=(section, *inputs.sections[1:]))


def _with_answer(inputs: PackInputs) -> PackInputs:
    first = inputs.requirements[0]
    assert first.entry is not None
    entry = dataclasses.replace(first.entry, reasoning_summary="Overridden by a reviewer.")
    return dataclasses.replace(
        inputs, requirements=(dataclasses.replace(first, entry=entry), *inputs.requirements[1:])
    )


def _with_person_title(inputs: PackInputs) -> PackInputs:
    role = inputs.roles[0]
    person = dataclasses.replace(role.people[0], current_title="Programme Director")
    role = dataclasses.replace(role, people=(person, *role.people[1:]))
    return dataclasses.replace(inputs, roles=(role, *inputs.roles[1:]))


def _with_claim_text(inputs: PackInputs) -> PackInputs:
    claim = dataclasses.replace(inputs.claims[0], claim_text="We delivered eleven projects.")
    return dataclasses.replace(inputs, claims=(claim,))


def _with_item_status(inputs: PackInputs) -> PackInputs:
    item = dataclasses.replace(inputs.items[0], status="missing")
    return dataclasses.replace(inputs, items=(item, *inputs.items[1:]))


def _with_workbook_replaced(inputs: PackInputs) -> PackInputs:
    workbook = dataclasses.replace(inputs.workbooks[0], document_id=uid(921), sha256=digest("v3"))
    return dataclasses.replace(inputs, workbooks=(workbook,))


@pytest.mark.parametrize(
    ("change", "part"),
    [
        (_with_section_content, names.PROPOSAL),
        (_with_answer, names.COMPLIANCE),
        (_with_person_title, names.TEAM),
        (_with_claim_text, names.EVIDENCE),
        (_with_item_status, names.SUBMISSION_DOCUMENTS),
        (_with_workbook_replaced, basis.PRICING_FOLDER),
    ],
)
def test_basis_moves_with_each_file(change, part):  # type: ignore[no-untyped-def]
    before = _files(pack_inputs())
    after = _files(change(pack_inputs()))
    assert [p for p in basis.PARTS if before[p] != after[p]] == [part]


def test_a_renewed_item_moves_the_files_that_carry_its_evidence():
    """The knowledge item's valid-until date is in the basis: a certificate
    renewed after the sign-off makes the pack say it changed. Its evidence
    is in the compliance statement and the evidence index."""
    inputs = pack_inputs()
    first = inputs.requirements[0]
    renewed = dataclasses.replace(first.evidence[0], valid_until=date(2028, 3, 31))
    changed = dataclasses.replace(
        inputs,
        requirements=(
            dataclasses.replace(first, evidence=(renewed,)),
            *inputs.requirements[1:],
        ),
    )
    before, after = _files(inputs), _files(changed)
    assert [p for p in basis.PARTS if before[p] != after[p]] == [names.COMPLIANCE, names.EVIDENCE]


def test_basis_ignores_names_of_reviewers_and_build_time():
    inputs = pack_inputs()
    one = signed(inputs, None)
    assert one.sign_off is not None
    other = dataclasses.replace(
        one,
        sign_off=dataclasses.replace(
            one.sign_off,
            decided_by_name="Someone Else",
            decided_at=datetime(2027, 1, 1, tzinfo=UTC),
            gate_id=uid(71),
        ),
    )
    assert basis.compute(inputs) == basis.compute(one) == basis.compute(other)
    # Where a file is stored is not what it holds.
    moved = dataclasses.replace(
        inputs, workbooks=(dataclasses.replace(inputs.workbooks[0], storage_key="elsewhere"),)
    )
    assert basis.compute(moved) == basis.compute(inputs)


def test_basis_is_inputs_not_words(monkeypatch):
    before = basis.compute(pack_inputs())
    zip_before = build.prepare(pack_inputs()).generated
    monkeypatch.setitem(words.COMPLIANCE, "fully_compliant", "Fully met")
    monkeypatch.setitem(words.CATEGORY, "technical", "Engineering")
    monkeypatch.setattr(words, "NONE_STATED", "Nothing stated")
    monkeypatch.setattr(
        documents, "_COMPLIANCE_COLUMNS", (("Ref", 10), *documents._COMPLIANCE_COLUMNS[1:])
    )
    # The files changed; what they hold did not.
    assert build.prepare(pack_inputs()).generated != zip_before
    assert basis.compute(pack_inputs()) == before


# ----------------------------------------------------------------------
# States
# ----------------------------------------------------------------------


def test_pack_states_against_the_sign_off():
    inputs = pack_inputs()
    own = basis.compute(inputs)
    assert basis.state_of(own, inputs) == basis.PackState(PACK_NOT_SIGNED_OFF, ())
    assert basis.state_of(own, signed(inputs, own)) == basis.PackState(PACK_SIGNED_OFF, ())
    edited = _with_person_title(_with_section_content(inputs))
    assert basis.state_of(basis.compute(edited), signed(edited, own)) == basis.PackState(
        PACK_CHANGED_SINCE_SIGN_OFF, (names.PROPOSAL, names.TEAM)
    )
    assert basis.state_of(own, signed(inputs, None)).state == PACK_SIGN_OFF_UNRECORDED


@pytest.mark.parametrize("other_format", [0, 2, "1", None])
def test_another_format_reads_unrecorded(other_format):  # type: ignore[no-untyped-def]
    inputs = pack_inputs()
    own = basis.compute(inputs)
    edited = basis.compute(_with_section_content(inputs))
    for files in (own["files"], edited["files"]):
        recorded = {"format": other_format, "files": files, "hash": own["hash"]}
        state = basis.state_of(own, signed(inputs, recorded))
        assert state == basis.PackState(PACK_SIGN_OFF_UNRECORDED, ())


# ----------------------------------------------------------------------
# The pin
# ----------------------------------------------------------------------


def _id(n: int) -> str:
    return str(uid(n))


def _place(
    n: int,
    *,
    filename: str | None = "rfp.docx",
    kind: str | None = "rfp",
    page: int | None = None,
    sheet: str | None = None,
    heading: list[str] | None = None,
    item_title: str | None = None,
    source_kind: str | None = None,
    valid_until: str | None = None,
) -> dict:
    return {
        "chunk": _id(n) if filename else None,
        "document": _id(n + 1) if filename else None,
        "filename": filename,
        "kind": kind if filename else None,
        "page": page,
        "sheet": sheet,
        "heading": heading or [],
        "item": _id(n + 2) if item_title else None,
        "item_title": item_title,
        "source_kind": source_kind,
        "no_longer_in_file": False,
        "superseded": False,
        "valid_until": valid_until,
    }


def _file(n: int, content: bytes) -> dict:
    return {"document": _id(n), "sha256": hashlib.sha256(content).hexdigest()}


# What tests/pack_inputs.py's tree puts into each part, written out by hand.
_SOURCE_1 = _place(100, page=3)
_SOURCE_2 = _place(120, filename="boq.xlsx", kind="annexure", sheet="BOQ")
_EVIDENCE_1 = _place(
    110,
    filename=None,
    item_title="Signals project",
    source_kind="past_project",
    valid_until="2027-03-31",
)
PINNED_VALUES = {
    "proposal.docx": {
        "tender": {"name": "Fake Metro Signalling", "number": "T-2026/01"},
        "sections": [
            {
                "id": _id(10),
                "name": "Company Overview",
                "version": 1,
                "content": "We are a fake company.\n\nSecond line.",
            },
            {
                "id": _id(11),
                "name": "Technical Approach",
                "version": 2,
                "content": "We will install signals.",
            },
            {"id": _id(12), "name": "Annex Notes", "version": 1, "content": "   "},
        ],
    },
    "compliance-statement.xlsx": {
        "requirements": [
            {
                "id": _id(20),
                "code": "TEC-001",
                "category": "technical",
                "mandatory": True,
                "text": "The bidder shall supply signals.",
                "mark": None,
                "entry": {
                    "id": _id(21),
                    "status": "fully_compliant",
                    "reasoning": "Supplied before.",
                    "decided_by": "analysis",
                    "human_approved": True,
                    "current_wording": True,
                },
                "evidence": [_EVIDENCE_1],
            },
            {
                "id": _id(30),
                "code": "TEC-002",
                "category": "eligibility",
                "mandatory": False,
                "text": "=SUM(A1) is not a formula here.",
                "mark": "replaced",
                "entry": {
                    "id": _id(31),
                    "status": "partially_compliant",
                    "reasoning": None,
                    "decided_by": "reviewer",
                    "human_approved": False,
                    "current_wording": False,
                },
                "evidence": [],
            },
        ]
    },
    "team.xlsx": {
        "roles": [
            {
                "id": _id(40),
                "name": "Project Manager",
                "min_years": "10",
                "skills": ["PMP"],
                "certs": [],
                "people": [
                    {
                        "item": _id(300),
                        "name": "Asha Rao",
                        "code": "E-1",
                        "title": "Project Manager",
                        "years": "12",
                        "availability": "available",
                        "archived": False,
                        "resume": _file(900, b"%PDF-1.4 fake resume of Asha"),
                    },
                    {
                        "item": _id(301),
                        "name": "Ravi Iyer",
                        "code": None,
                        "title": None,
                        "years": None,
                        "availability": "unknown",
                        "archived": True,
                        "resume": None,
                    },
                ],
            },
            {
                "id": _id(41),
                "name": "Site Engineer",
                "min_years": None,
                "skills": [],
                "certs": [],
                "people": [],
            },
        ]
    },
    "evidence-index.xlsx": {
        "requirements": [
            {"code": "TEC-001", "sources": [_SOURCE_1], "evidence": [_EVIDENCE_1]},
            {"code": "TEC-002", "sources": [_SOURCE_2], "evidence": []},
        ],
        "claims": [
            {
                "id": _id(50),
                "section": "Company Overview",
                "text": "We delivered ten signal projects.",
                "span_start": 0,
                "grounding": "grounded",
                "evidence": [_place(130, heading=["Annex A", "Projects"])],
            }
        ],
    },
    "submission-documents.xlsx": {
        "items": [
            {
                "id": _id(60),
                "name": "Signed cover letter",
                "mandatory": True,
                "status": "present",
                "fingerprint": "fp-cover",
                "source": _place(140, page=1),
                "match": {
                    "document": _id(910),
                    "on_this_bid": True,
                    "current": True,
                    "file": _file(910, b"%PDF-1.4 fake signed cover letter"),
                },
            },
            {
                "id": _id(61),
                "name": "Bank guarantee",
                "mandatory": True,
                "status": "needs_review",
                "fingerprint": "fp-bank",
                "source": None,
                "match": {
                    "document": _id(999),
                    "on_this_bid": False,
                    "current": True,
                    "file": None,
                },
            },
        ]
    },
    "pricing/": {"workbooks": [_file(920, b"PK fake pricing workbook")]},
}


def _sha256_of(value: object) -> str:
    # The canonical form written out here, not basis.canonical: a change to
    # the form is a change to the basis too.
    text = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def pinned_basis() -> dict:
    files = {part: _sha256_of(value) for part, value in PINNED_VALUES.items()}
    return {"format": 1, "files": files, "hash": _sha256_of({"format": 1, "files": files})}


def test_basis_of_the_fixture_is_pinned():
    inputs = pack_inputs()
    assert basis.PACK_BASIS_FORMAT == 1, PIN_MESSAGE
    assert list(basis.PARTS) == list(PINNED_VALUES), PIN_MESSAGE
    assert basis.part_values(inputs) == PINNED_VALUES, PIN_MESSAGE
    assert basis.compute(inputs) == pinned_basis(), PIN_MESSAGE
