"""PR 61: the submission pack's files, names and words, from a hand-made
PackInputs tree (tests/pack_inputs.py) and an in-memory storage: no
database, no S3. The pack's contents on a real bid, its storage and its
races are tests/integration/test_submission_pack_build.py's.
"""

import asyncio
import dataclasses
import io
import re
import subprocess
import sys
import time
import zipfile
from decimal import Decimal

import pytest
from botocore.exceptions import ClientError
from docx import Document as open_docx
from openpyxl import load_workbook
from pack_inputs import PDF, file_ref, pack_inputs, signed, stored_objects, uid
from tenderos_backend.core.document_kinds import DOCUMENT_KINDS
from tenderos_backend.db.models.compliance import COMPLIANCE_ENTRY_STATUSES
from tenderos_backend.db.models.knowledge import Employee
from tenderos_backend.db.models.proposal import ProposalClaim
from tenderos_backend.db.models.requirement import Requirement, SubmissionItem
from tenderos_backend.domain.services import compliance_service
from tenderos_backend.domain.services.proposal_service import SECTION_TEMPLATES
from tenderos_backend.domain.services.requirement_service import wording_hash
from tenderos_backend.submission_pack import about, build, documents, names, reader, words
from tenderos_backend.submission_pack.inputs import Item, Match, PackInputs, Person
from tenderos_backend.submission_pack.ooxml import FIXED_ZIP_TIME
from tenderos_backend.submission_pack.text import Cleaner


class _Stored:
    def __init__(self, data: bytes) -> None:
        self._data = io.BytesIO(data)
        self.length = len(data)

    async def read_piece(self) -> bytes:
        return self._data.read(7)  # small pieces: the copy loop runs

    async def close(self) -> None:
        pass


def _storage(objects: dict[str, bytes]):  # type: ignore[no-untyped-def]
    async def open_object(key: str) -> _Stored:
        if key not in objects:
            raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")
        return _Stored(objects[key])

    return open_object


def _zip(inputs: PackInputs, objects: dict[str, bytes] | None = None) -> bytes:
    out = io.BytesIO()
    prepared = build.prepare(inputs)
    asyncio.run(build.write_zip(out, prepared, _storage(objects or stored_objects())))
    return out.getvalue()


def _entries(data: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


# ----------------------------------------------------------------------
# Names (D13)
# ----------------------------------------------------------------------

HOSTILE = [
    "../../etc/passwd",
    "/abs/path",
    "C:\\Windows\\x",
    "nul\x00byte",
    "\u202eexe.pdf",
    "x" * 300,
    "अमित शर्मा",
    "Same Name",
    "Same Name",
]


def test_entry_names_are_tenderos_own():
    base = pack_inputs()
    people = tuple(
        Person(
            uid(500 + i),
            name,
            None,
            None,
            None,
            "available",
            False,
            file_ref(600 + i, PDF, b"r%d" % i),
        )
        for i, name in enumerate(HOSTILE)
    )
    items = tuple(
        Item(
            uid(700 + i),
            name,
            True,
            "present",
            f"fp-{i}",
            None,
            Match(uid(800 + i), True, True, file_ref(800 + i, PDF, b"m%d" % i)),
        )
        for i, name in enumerate(HOSTILE)
    )
    role = dataclasses.replace(base.roles[0], people=people)
    inputs = dataclasses.replace(base, roles=(role,), items=items)
    objects = {f"test/pack/{600 + i}": b"r%d" % i for i in range(len(HOSTILE))}
    objects |= {f"test/pack/{800 + i}": b"m%d" % i for i in range(len(HOSTILE))}
    objects |= {
        w.storage_key: data
        for w, data in zip(base.workbooks, [b"PK fake pricing workbook"], strict=True)
    }

    entries = list(_entries(_zip(inputs, objects)))

    assert entries[:6] == list(names.GENERATED)
    for name in entries:
        assert names.ENTRY_NAME.fullmatch(name), name
    resumes = [n for n in entries if n.startswith("resumes/")]
    assert resumes[0] == "resumes/01-etc-passwd.pdf"
    assert resumes[3] == "resumes/04-nul-byte.pdf"
    assert resumes[5] == "resumes/06-" + "x" * names.MAX_SLUG + ".pdf"
    # Devanagari leaves nothing: the fixed word.
    assert resumes[6] == "resumes/07-person.pdf"
    # Two equal names, two entries.
    assert resumes[7:] == ["resumes/08-same-name.pdf", "resumes/09-same-name.pdf"]
    assert [n for n in entries if n.startswith("submission-documents/")][6] == (
        "submission-documents/07-document.pdf"
    )
    assert len(set(entries)) == len(entries)


def test_an_unknown_stored_type_is_never_named():
    with pytest.raises(names.UnknownFileTypeError):
        names.numbered(names.RESUMES, 1, "x", "person", "application/x-msdownload")
    assert names.numbered(names.PRICING, 100, "a", "b", PDF) == "pricing/100-a.pdf"


# ----------------------------------------------------------------------
# Text (D14)
# ----------------------------------------------------------------------


def _requirement_texts(texts: list[str]) -> PackInputs:
    base = pack_inputs()
    first = base.requirements[0]
    requirements = tuple(
        dataclasses.replace(
            first, id=uid(2000 + i), display_code=f"TEC-{i:03d}", requirement_text=t
        )
        for i, t in enumerate(texts)
    )
    return dataclasses.replace(base, requirements=requirements)


def test_text_cells_are_never_formulas():
    texts = ["=1+1", "+2", "-3", "@SUM(A1)", "\tfour", "\rfive", '=HYPERLINK("x")']
    data = _entries(_zip(_requirement_texts(texts)))[names.COMPLIANCE]

    sheet = load_workbook(io.BytesIO(data))["Compliance"]
    cells = [row[3] for row in sheet.iter_rows(min_row=2)]
    assert [cell.data_type for cell in cells] == ["s"] * len(texts)
    assert [cell.value for cell in cells][:4] == ["=1+1", "+2", "-3", "@SUM(A1)"]
    # And no cell anywhere in the pack's sheets is a formula.
    for name in (names.COMPLIANCE, names.TEAM, names.EVIDENCE, names.SUBMISSION_DOCUMENTS):
        workbook = load_workbook(io.BytesIO(_entries(_zip(_requirement_texts(texts)))[name]))
        for each in workbook.worksheets:
            for row in each.iter_rows():
                assert all(cell.data_type != "f" for cell in row), (name, each.title)


def test_control_characters_are_stripped_and_counted():
    inputs = _requirement_texts(["bell\x07here", "fine", "vertical\x0btab"])
    section = dataclasses.replace(inputs.sections[0], content="nul\x00in a section")
    inputs = dataclasses.replace(inputs, sections=(section, *inputs.sections[1:]))
    entries = _entries(_zip(inputs))

    sheet = load_workbook(io.BytesIO(entries[names.COMPLIANCE]))["Compliance"]
    assert [row[3].value for row in sheet.iter_rows(min_row=2)] == [
        "bellhere",
        "fine",
        "verticaltab",
    ]
    paragraphs = [p.text for p in open_docx(io.BytesIO(entries[names.PROPOSAL])).paragraphs]
    assert "nulin a section" in paragraphs
    # Each text counted once per writing: two requirement texts, each in the
    # Compliance sheet (Deviations holds none of them), and the section.
    about_text = entries[names.ABOUT].decode("utf-8")
    assert "Characters a document cannot hold were removed from 3 texts" in about_text

    cleaner = Cleaner()
    assert cleaner.text("a\x01b") == "ab" and cleaner.stripped == 1
    assert cleaner.text("\tok\r\n") == "\tok\r\n" and cleaner.stripped == 1
    with pytest.raises(TypeError):
        cleaner.write(load_workbook(io.BytesIO(entries[names.TEAM])).active["A1"], True)


# ----------------------------------------------------------------------
# Determinism (D16)
# ----------------------------------------------------------------------


def test_same_inputs_same_bytes():
    first = _zip(pack_inputs())
    time.sleep(2)
    second = _zip(pack_inputs())
    assert first == second
    # A different stored byte is a different pack.
    changed = pack_inputs()
    section = dataclasses.replace(changed.sections[0], content="Other words.")
    assert _zip(dataclasses.replace(changed, sections=(section, *changed.sections[1:]))) != first


def test_ooxml_repack_fixes_every_stamp():
    pack = zipfile.ZipFile(io.BytesIO(_zip(pack_inputs())))
    for outer in pack.infolist():
        assert outer.date_time == FIXED_ZIP_TIME, outer.filename
        assert outer.compress_type == zipfile.ZIP_STORED
        assert outer.create_system == 3
    for name in (
        names.PROPOSAL,
        names.COMPLIANCE,
        names.TEAM,
        names.EVIDENCE,
        names.SUBMISSION_DOCUMENTS,
    ):
        inner = zipfile.ZipFile(io.BytesIO(pack.read(name)))
        for info in inner.infolist():
            assert info.date_time == FIXED_ZIP_TIME, (name, info.filename)
            # Deflated inside a generated file; the pack's own entries stay
            # stored (checked above).
            assert info.compress_type == zipfile.ZIP_DEFLATED, (name, info.filename)
            assert info.create_system == 3
            assert info.external_attr == 0o644 << 16
        core = inner.read("docProps/core.xml").decode("utf-8")
        stamps = re.findall(r"<dcterms:(?:created|modified)[^>]*>([^<]*)<", core)
        assert stamps and set(stamps) == {"2026-01-01T00:00:00Z"}, (name, stamps)


def test_proposal_has_no_template_thumbnail():
    """python-docx's template carries a picture of a blank page as the
    document's preview: the proposal leaves it out, entry and content type,
    and still opens."""
    pack = zipfile.ZipFile(io.BytesIO(_zip(pack_inputs())))
    proposal = pack.read(names.PROPOSAL)
    inner = zipfile.ZipFile(io.BytesIO(proposal))
    assert not [n for n in inner.namelist() if n.startswith("docProps/thumbnail")]
    assert "thumbnail" not in inner.read("[Content_Types].xml").decode("utf-8")
    assert "thumbnail" not in inner.read("_rels/.rels").decode("utf-8")
    open_docx(io.BytesIO(proposal))


def test_a_stored_file_that_is_not_its_row_fails_the_build():
    objects = stored_objects()
    key = pack_inputs().workbooks[0].storage_key
    with pytest.raises(build.PackFileMissingError):
        _zip(pack_inputs(), {**objects, key: b"other bytes"})
    with pytest.raises(build.PackFileMissingError):
        _zip(pack_inputs(), {k: v for k, v in objects.items() if k != key})


# ----------------------------------------------------------------------
# The about file
# ----------------------------------------------------------------------


def test_about_file_is_internal():
    inputs = signed(pack_inputs(), None, waived=3)
    entries = _entries(_zip(inputs))
    assert list(entries)[0] == "internal-about-this-pack.txt"
    text = entries[names.ABOUT].decode("utf-8")
    lines = text.split("\n")
    assert lines[0] == (
        "For your team. This file is not part of the submission: leave it out when you submit."
    )
    assert "Readiness at sign-off: 3 blockers waived at sign-off." in lines
    assert "\r" not in text
    # No build time and no builder: the same state gives the same bytes.
    assert "built" not in text.lower()
    # Every other entry, with its size and hash, and not itself.
    listed = [line for line in lines if line.startswith("- ") and "  " in line]
    assert [line[2:].split("  ")[0] for line in listed] == list(entries)[1:]
    # The ready sign-off says so, and an unsigned pack says NOT SIGNED OFF.
    assert "Readiness at sign-off: Ready." in _entries(_zip(signed(pack_inputs(), None)))[
        names.ABOUT
    ].decode("utf-8")
    unsigned = _entries(_zip(pack_inputs()))[names.ABOUT].decode("utf-8")
    assert "NOT SIGNED OFF: built before the sign-off." in unsigned
    assert "Readiness at sign-off" not in unsigned


def test_about_file_names_the_gaps():
    text = _entries(_zip(pack_inputs()))[names.ABOUT].decode("utf-8")
    assert "- Section not drafted: Relevant Experience" in text
    assert "- Annex Notes: left out of proposal.docx: it has no text" in text
    assert "- No résumé on file for Ravi Iyer (Project Manager)" in text
    assert "- Bank guarantee: Matched file is not one of this bid's documents; left out" in text
    assert "- Company Overview: edited by a person" in text
    assert "- Technical Approach: as TenderOS drafted it; no person has edited it" in text


def _about_lines(inputs: PackInputs) -> list[str]:
    return _entries(_zip(inputs))[names.ABOUT].decode("utf-8").split("\n")


def test_the_resume_line_follows_the_files_only_when_a_resume_is_in_the_pack():
    # Asha's résumé is in the pack: the line comes after the files list.
    lines = _about_lines(pack_inputs())
    assert any(line.startswith(f"- {names.RESUMES}/") for line in lines)
    assert lines[-3:] == ["", about.RESUMES_AS_UPLOADED, ""]
    assert f"- {about.RESUMES_AS_UPLOADED}" not in lines
    # No one with a résumé: no résumé in the pack, and no line about them.
    inputs = pack_inputs()
    roles = tuple(
        dataclasses.replace(
            role, people=tuple(dataclasses.replace(p, resume=None) for p in role.people)
        )
        for role in inputs.roles
    )
    lines = _about_lines(dataclasses.replace(inputs, roles=roles))
    assert not any(line.startswith(f"- {names.RESUMES}/") for line in lines)
    assert about.RESUMES_AS_UPLOADED not in lines


def test_a_pack_with_no_gaps_says_none():
    inputs = pack_inputs()
    every_section = tuple(
        dataclasses.replace(inputs.sections[0], section_name=name, content="Text.")
        for name in reader.SECTION_ORDER
    )
    lines = _about_lines(dataclasses.replace(inputs, sections=every_section, roles=(), items=()))
    gaps = lines.index("Gaps:")
    assert lines[gaps + 1 : gaps + 3] == ["- None.", ""]


# ----------------------------------------------------------------------
# Order, words, roles
# ----------------------------------------------------------------------


def test_section_order_is_template_order():
    assert reader.SECTION_ORDER == tuple(t.name for t in SECTION_TEMPLATES)
    shuffled = ["Zeta", "Commercial Summary", "alpha", "Company Overview", "Proposed Team"]
    assert sorted(shuffled, key=reader.section_rank) == [
        "Company Overview",
        "Proposed Team",
        "Commercial Summary",
        "alpha",
        "Zeta",
    ]


def test_the_reader_s_wording_rule_is_compliance_s():
    class _Entry:
        def __init__(self, changed: bool, stored: str | None) -> None:
            self.requirement_changed_at = object() if changed else None
            self.analysed_text_hash = stored

    text = "The bidder shall supply signals."
    for changed, stored in [(False, None), (True, None), (True, wording_hash(text)), (True, "x")]:
        assert reader._current_wording(changed, stored, text) == (
            compliance_service.analysed_current_wording(_Entry(changed, stored), text)  # type: ignore[arg-type]
        )


def _allowed(table: object, column: str) -> set[str]:
    for constraint in table.__table__.constraints:  # type: ignore[attr-defined]
        sql = str(getattr(constraint, "sqltext", ""))
        if sql.startswith(column) and " IN " in sql:
            return set(re.findall(r"'([^']+)'", sql))
    raise AssertionError(f"no check on {column}")


def test_compliance_words_cover_every_status():
    assert set(words.COMPLIANCE) == set(COMPLIANCE_ENTRY_STATUSES)
    assert words.DEVIATIONS <= set(COMPLIANCE_ENTRY_STATUSES)
    assert set(words.CATEGORY) == _allowed(Requirement, "category")
    assert set(words.ITEM_STATUS) == _allowed(SubmissionItem, "status")
    assert set(words.AVAILABILITY) == _allowed(Employee, "availability_status")
    assert set(words.GROUNDING) == _allowed(ProposalClaim, "grounding_status")
    assert set(words.DOCUMENT_KIND) == set(DOCUMENT_KINDS)
    # Readiness's three shared words are the pack's.
    assert [
        words.COMPLIANCE[c] for c in ("fully_compliant", "partially_compliant", "non_compliant")
    ] == [
        "Met",
        "Partly met",
        "Not met",
    ]


def test_pack_handler_imports_no_model_code():
    """D19: the build reads rows and files and writes files. Importing the
    service and every pack module, in a fresh interpreter, loads no agent
    or model-client module."""
    code = (
        "import sys\n"
        "import tenderos_backend.domain.services.submission_pack_service\n"
        "import tenderos_backend.submission_pack.build\n"
        "loaded = sorted(m for m in sys.modules if m.startswith('tenderos_backend.agents'))\n"
        "print(','.join(loaded))\n"
    )
    result = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, check=True, timeout=120
    )
    assert result.stdout.strip() == ""


def test_team_sheet_rows_and_missing_words():
    sheet = load_workbook(io.BytesIO(_entries(_zip(pack_inputs()))[names.TEAM]))["Team"]
    rows = [[cell.value for cell in row] for row in sheet.iter_rows(values_only=False)]
    assert rows[0] == [heading for heading, _ in documents._TEAM_COLUMNS]
    assert rows[1] == [
        "Project Manager",
        10,
        "PMP",
        "None stated",
        "Asha Rao",
        "Project Manager",
        12,
        "Available",
        "resumes/01-asha-rao.pdf",
        None,
    ]
    assert rows[2][4:] == [
        "Ravi Iyer",
        "Not recorded",
        "Not recorded",
        "Not known",
        "No résumé on file",
        "Archived in the library",
    ]
    assert rows[3][:5] == [
        "Site Engineer",
        "Not stated",
        "None stated",
        "None stated",
        "No one selected",
    ]
    assert sheet.freeze_panes == "A2"
    assert all(cell.font.bold for cell in sheet[1])
    assert Decimal("12.0") == pack_inputs().roles[0].people[0].years_experience
