"""PR 61 (B11), build step 2: the bid's submission pack, built as the worker
builds it (the request, then jobs.operations.run_operation) on the fake
provider and the test stack's S3, and opened from storage.

- What each file holds, on the six-state bid (tests/six_state_bid.py) with a
  matched submission item and two selected people, one without a résumé:
  every entry's name, every sheet's columns and rows, the missing-value
  words, no stored code, no contact detail in a generated file, and each
  copied file's bytes against its row.
- A match to a superseded version or to another bid's document is left out
  and said in the sheet and the about file (D17).
- Evidence shows its knowledge item's valid-until date, and never a
  judgement of it (the link's stored validity records match time).
- A stored file missing fails the build PACK_FILE_MISSING; files over the
  cap fail it PACK_TOO_LARGE before any stored file is read (D5). Neither
  leaves a row or an object.
- The pack's state against the sign-off: not signed off; signed off and
  unchanged; changed, one change per file, naming that file only;
  unrecorded (a sign-off approved before PR 61). The latest run's sign-off
  is the one that counts (D9).
- A new pack replaces the row and deletes the old object; GET's view says
  when a pack built now would differ.

The sign-off route's own write of the basis, and the waiver through the
route, are tests/route/test_submission_pack_routes.py's. Every value is fake.
"""

import hashlib
import io
import uuid
import zipfile
from datetime import date

import docx
import pack_world
import pytest
import review_world
from document_versions import pdf, replace
from openpyxl import load_workbook
from pack_world import CLAIM, PDF, REQUIREMENT, SECTION, XLSX, sheet_rows
from sqlalchemy import select, text, update
from tenderos_backend.core.config import settings
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.models.submission_pack import (
    PACK_CHANGED_SINCE_SIGN_OFF,
    PACK_NOT_SIGNED_OFF,
    PACK_SIGN_OFF_UNRECORDED,
    PACK_SIGNED_OFF,
)
from tenderos_backend.db.models.talent import RoleMatch
from tenderos_backend.db.session import get_session
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    document_service,
    requirement_service,
    submission_pack_service,
)
from tenderos_backend.submission_pack import about, names, words
from tenderos_backend.submission_pack.reader import SECTION_ORDER

pytestmark = pytest.mark.asyncio

ROLE = "Project Manager"
ASHA_RESUME = "resumes/01-asha-rao.pdf"
COVER = "submission-documents/01-signed-cover-letter.pdf"
# Contact details pack_world gives Asha: never in a generated file (only in
# her résumé, as uploaded).
CONTACT = ("asha.fake@example.com", "Fake City")
# Every stored code a sheet could leak in place of its word.
STORED_CODES = (
    set(words.COMPLIANCE)
    | set(words.CATEGORY)
    | set(words.AVAILABILITY)
    | set(words.GROUNDING)
    | set(words.ITEM_STATUS)
    | set(words.DOCUMENT_KIND)
)


async def _document(document_id: uuid.UUID) -> Document:
    async with get_session() as session:
        row = await session.get(Document, document_id)
    assert row is not None
    return row


async def _built_rows(world: dict) -> list[AuditEvent]:
    async with get_session() as session:
        result = await session.execute(
            select(AuditEvent)
            .where(
                AuditEvent.tender_id == world["tender"],
                AuditEvent.action == submission_pack_service.ACTION_SUBMISSION_PACK_BUILT,
            )
            .order_by(AuditEvent.created_at)
        )
        return list(result.scalars().all())


def _ooxml_text(data: bytes) -> str:
    """Every part of a .docx or .xlsx, as text."""
    with zipfile.ZipFile(io.BytesIO(data)) as parts:
        return "".join(parts.read(name).decode("utf-8", "replace") for name in parts.namelist())


def _paragraphs(data: bytes) -> list[tuple[str, str]]:
    return [(p.style.name, p.text) for p in docx.Document(io.BytesIO(data)).paragraphs]


def _cell_values(pack: zipfile.ZipFile, name: str) -> set:
    """Every cell value of every sheet of one of the pack's workbooks."""
    workbook = load_workbook(io.BytesIO(pack.read(name)), read_only=True)
    return {
        value
        for sheet in workbook.worksheets
        for row in sheet.iter_rows(values_only=True)
        for value in row
        if value is not None
    }


def _manifest_of(pack: zipfile.ZipFile) -> list[dict]:
    return [
        {
            "path": name,
            "bytes": len(pack.read(name)),
            "sha256": hashlib.sha256(pack.read(name)).hexdigest(),
        }
        for name in pack.namelist()
    ]


# ----------------------------------------------------------------------
# Contents, file by file
# ----------------------------------------------------------------------


async def test_pack_contents_file_by_file_on_the_six_state_bid(monkeypatch):
    """One build of the six-state bid, checked file by file (building the
    six-state bid once per file would take each test a minute)."""
    world = await pack_world.pack_world(monkeypatch, six_state=True)
    workbook = world["six"]["not_a_requirement_source"]

    ended = await pack_world.build(world)

    assert (ended.status, ended.error_code) == ("succeeded", None)
    row = await pack_world.pack_row(world)
    assert row is not None
    assert (row.operation_id, row.built_by) == (ended.id, world["actor"])
    assert (row.state, row.sign_off_gate_id, row.changed_files) == (PACK_NOT_SIGNED_OFF, None, [])
    pack = await pack_world.pack_zip(world)

    # The entries, in the zip's order, each name TenderOS's own.
    pricing = "pricing/01-pricing-workbook-v1.xlsx"
    assert pack.namelist() == [*names.GENERATED, ASHA_RESUME, COVER, pricing]
    assert all(names.ENTRY_NAME.match(name) for name in pack.namelist())
    # The row's manifest is the zip's, entry for entry.
    assert row.manifest == _manifest_of(pack)

    # The copies: each the stored bytes of its row.
    assert pack.read(ASHA_RESUME) == world["resume_bytes"]
    cover = await _document(world["cover"])
    assert pack.read(COVER) == await storage.get(cover.storage_key)
    stored_workbook = await _document(workbook)
    assert pack.read(pricing) == await storage.get(stored_workbook.storage_key)

    # proposal.docx: the title, then each drafted section's heading and lines.
    assert _paragraphs(pack.read(names.PROPOSAL)) == [
        ("Title", "Review Bid"),
        ("Heading 1", "Company Overview"),
        *[("Normal", line) for line in SECTION.split("\n") if line],
    ]

    # compliance-statement.xlsx.
    compliance = sheet_rows(pack, names.COMPLIANCE, "Compliance")
    assert compliance[0] == (
        "Code",
        "Category",
        "Mandatory",
        "Requirement",
        "Status",
        "Answer",
        "Decided by",
        "Evidence",
        "Note",
    )
    (tec,) = [r for r in compliance[1:] if r[0] == "TEC-001"]
    assert tec[:7] == (
        "TEC-001",
        "Technical",
        "Yes",
        REQUIREMENT,
        words.COMPLIANCE["fully_compliant"],
        "Signals were supplied on two earlier projects.",
        "TenderOS",
    )
    assert tec[7].startswith("rfp.txt") and tec[8] is None
    assert sheet_rows(pack, names.COMPLIANCE, "Deviations")[1:] == [
        (words.NO_DEVIATIONS,) + (None,) * 8
    ]

    # team.xlsx: one row per selected person, Ravi with no résumé.
    team = sheet_rows(pack, names.TEAM, "Team")
    assert team[0][4:] == (
        "Person",
        "Title",
        "Years of experience",
        "Availability",
        "Résumé",
        "Note",
    )
    asha, ravi = team[1:]
    assert asha[:7] == (ROLE, 10, "PMP", words.NONE_STATED, "Asha Rao", ROLE, 12)
    assert ravi[:7] == (
        ROLE,
        10,
        "PMP",
        words.NONE_STATED,
        "Ravi Iyer",
        words.NOT_RECORDED,
        words.NOT_RECORDED,
    )
    assert {asha[7], ravi[7]} <= set(words.AVAILABILITY.values())
    assert (asha[8:], ravi[8:]) == ((ASHA_RESUME, None), (words.NO_RESUME, None))

    # evidence-index.xlsx: the requirement's source and evidence, the claim's.
    by_requirement = [
        r for r in sheet_rows(pack, names.EVIDENCE, "By requirement") if r[0] == "TEC-001"
    ]
    assert [(r[1], r[2]) for r in by_requirement] == [
        (words.REQUIREMENT_SOURCE, "rfp.txt"),
        (words.COMPLIANCE_EVIDENCE, "rfp.txt"),
    ]
    assert {r[3] for r in by_requirement} == {words.DOCUMENT_KIND["rfp"]}
    by_claim = sheet_rows(pack, names.EVIDENCE, "By claim")
    assert by_claim[0][:5] == ("Section", "Claim no.", "Claim", "Grounding", "File")
    assert [r[:5] for r in by_claim[1:]] == [
        ("Company Overview", 1, CLAIM, words.GROUNDING["grounded"], "rfp.txt")
    ]

    # submission-documents.xlsx: the matched cover letter, in the pack.
    assert sheet_rows(pack, names.SUBMISSION_DOCUMENTS, "Required documents")[1:] == [
        ("Signed cover letter", "Yes", "Present", COVER, words.NO_SOURCE, None)
    ]

    # No stored code in any sheet, no contact detail in any generated file.
    for name in names.GENERATED[2:]:
        leaked = STORED_CODES & _cell_values(pack, name)
        assert not leaked, (name, leaked)
    for name in names.GENERATED[1:]:
        inside = _ooxml_text(pack.read(name))
        assert not [c for c in CONTACT if c in inside], name

    # The about file: internal, not signed off, the gaps, every entry.
    text_of = pack_world.about_text(pack)
    lines = text_of.split("\n")
    assert lines[0] == about.FIRST_LINE
    assert "\r" not in text_of
    assert "NOT SIGNED OFF: built before the sign-off." in lines
    assert "An earlier run was signed off." not in lines
    for section in SECTION_ORDER:
        if section != "Company Overview":
            assert f"- Section not drafted: {section}" in lines
    assert f"- No résumé on file for Ravi Iyer ({ROLE})" in lines
    listed = [line for line in lines if line.startswith("- ") and "  " in line]
    assert listed == [
        f"- {entry['path']}  {entry['bytes']}  {entry['sha256']}" for entry in row.manifest[1:]
    ]
    # Asha's résumé is in the pack: the line comes after the files, not in
    # the gaps.
    assert lines[-3:] == ["", about.RESUMES_AS_UPLOADED, ""]
    assert f"- {about.RESUMES_AS_UPLOADED}" not in lines
    assert not [c for c in CONTACT if c in text_of]

    # The build's own history row.
    (built,) = await _built_rows(world)
    assert (built.actor_type, built.actor_id) == ("system", "submission_pack")
    assert built.after["operation_id"] == str(ended.id)
    assert built.after["state"] == PACK_NOT_SIGNED_OFF


# ----------------------------------------------------------------------
# What is left out, and the two named failures
# ----------------------------------------------------------------------


async def test_pack_leaves_out_superseded_and_foreign_matches():
    world = await pack_world.pack_world()
    other = await review_world.bid()
    tag = uuid.uuid4().hex

    # A match to this bid's document, then the document replaced: the match
    # stays on the older version (replace leaves it, needs_review).
    annex = await pack_world.upload(
        world, "company_registration.pdf", pdf(f"reg {tag}"), PDF, "bidder_document"
    )
    foreign = await pack_world.upload(
        other, "their_letter.pdf", pdf(f"theirs {tag}"), PDF, "bidder_document"
    )
    async with UnitOfWork() as uow:
        older = await uow.requirements.create_submission_item(
            world["tender"], "Company registration", True, uuid.uuid4().hex
        )
        theirs = await uow.requirements.create_submission_item(
            world["tender"], "Their letter", False, uuid.uuid4().hex
        )
        # Written past the service, which now refuses it (D17): a match
        # stored before PR 61, to another organization's bid.
        await uow.requirements.update_submission_item(
            theirs.id, status="present", matched_document_id=foreign
        )
        await uow.commit()
    await requirement_service.patch_submission_item(
        older.id, world["org"], world["actor"], "present", annex
    )
    await replace(world, annex, f"reg v2 {tag}", filename="company_registration.pdf")

    ended = await pack_world.build(world)

    assert ended.status == "succeeded", ended.error_code
    pack = await pack_world.pack_zip(world)
    copied = [n for n in pack.namelist() if n.startswith(f"{names.MATCHED}/")]
    assert copied == [COVER], "only the current document of this bid is copied"
    rows = {r[0]: r for r in sheet_rows(pack, names.SUBMISSION_DOCUMENTS, "Required documents")[1:]}
    assert (rows["Company registration"][3], rows["Company registration"][5]) == (
        None,
        words.MATCH_OLDER_VERSION,
    )
    assert (rows["Their letter"][3], rows["Their letter"][5]) == (None, words.MATCH_NOT_ON_BID)
    assert (rows["Signed cover letter"][3], rows["Signed cover letter"][5]) == (COVER, None)
    lines = pack_world.about_text(pack).split("\n")
    assert f"- Company registration: {words.MATCH_OLDER_VERSION}" in lines
    assert f"- Their letter: {words.MATCH_NOT_ON_BID}" in lines


async def test_evidence_shows_the_items_valid_until_and_does_not_judge_it():
    """A certification renewed since the analysis: its link still records
    'expired' from match time, which is never updated. The evidence index
    shows the item's own date and no expiry note; the pack does not judge
    the date against the day it is built."""
    world = await pack_world.pack_world()
    async with UnitOfWork() as uow:
        item, _ = await uow.knowledge.create_certification(
            world["org"], "ISO 9001 certificate", uuid.uuid4().hex, valid_until=date(2027, 3, 31)
        )
        link = await uow.compliance.create_evidence_link(
            world["tender"],
            "certification",
            uuid.uuid4().hex,
            knowledge_item_id=item.id,
            validity_status="expired",
        )
        await uow.compliance.link_evidence(world["entry"], link.id)
        await uow.commit()

    assert (await pack_world.build(world)).status == "succeeded"

    pack = await pack_world.pack_zip(world)
    header, *rows = sheet_rows(pack, names.EVIDENCE, "By requirement")
    assert header[7:] == ("Knowledge item", "Valid until", "Note")
    (certificate,) = [r for r in rows if r[7] and r[7].startswith("ISO 9001 certificate")]
    assert certificate[8:] == ("31 Mar 2027", None)
    # A place in a file has no item, so no date.
    assert {r[8] for r in rows if r[2] == "rfp.txt"} == {None}


async def _no_pack_and_no_object(world: dict, operation_id: uuid.UUID) -> None:
    assert await pack_world.pack_row(world) is None
    key = submission_pack_service.pack_storage_key(world["tender"], operation_id)
    assert not await pack_world.object_exists(key)
    assert await _built_rows(world) == []


async def test_missing_object_fails_the_build():
    world = await pack_world.pack_world()
    cover = await _document(world["cover"])
    await storage.delete(cover.storage_key)

    ended = await pack_world.build(world)

    assert (ended.status, ended.error_code) == ("failed", "PACK_FILE_MISSING")
    assert ended.error_message == (
        "A file this pack needs is missing from storage, or is not the file that was "
        "uploaded. Upload it again, then build the pack again."
    )
    await _no_pack_and_no_object(world, ended.id)


async def test_a_stored_file_that_is_not_its_row_fails_the_build_too():
    world = await pack_world.pack_world()
    cover = await _document(world["cover"])
    await storage.put(cover.storage_key, b"%PDF-1.7\nnot the uploaded file\n%%EOF\n")

    ended = await pack_world.build(world)

    assert (ended.status, ended.error_code) == ("failed", "PACK_FILE_MISSING")
    await _no_pack_and_no_object(world, ended.id)


async def test_pack_too_large_fails_before_reading(monkeypatch):
    world = await pack_world.pack_world()
    # The rows say 2 MB to copy; the cap is 1 MB. No stored file is opened.
    async with get_session() as session:
        await session.execute(
            update(Document)
            .where(Document.id == world["cover"])
            .values(file_size_bytes=2 * 1024 * 1024)
        )
        await session.commit()
    monkeypatch.setattr(settings, "submission_pack_max_mb", 1)
    opened: list[str] = []
    real_open = storage.open

    async def open_and_note(key: str):
        opened.append(key)
        return await real_open(key)

    monkeypatch.setattr(storage, "open", open_and_note)

    ended = await pack_world.build(world)

    assert (ended.status, ended.error_code) == ("failed", "PACK_TOO_LARGE")
    assert ended.error_message == (
        "The files this pack would hold are larger than allowed. Remove or replace large "
        "files, then build the pack again."
    )
    assert opened == [], "no stored file is read before the cap is checked"
    await _no_pack_and_no_object(world, ended.id)


# ----------------------------------------------------------------------
# The pack's state against the sign-off
# ----------------------------------------------------------------------


async def test_pack_states_not_signed_off_and_signed_off():
    world = await pack_world.pack_world()

    assert (await pack_world.build(world)).status == "succeeded"
    first = await pack_world.pack_row(world)
    assert first is not None and first.state == PACK_NOT_SIGNED_OFF

    gate_id = await pack_world.sign_off(world)
    assert (await pack_world.build(world)).status == "succeeded"
    row = await pack_world.pack_row(world)
    assert row is not None
    assert (row.state, row.sign_off_gate_id, row.changed_files) == (PACK_SIGNED_OFF, gate_id, [])
    lines = pack_world.about_text(await pack_world.pack_zip(world)).split("\n")
    signed = [line for line in lines if line.startswith("Signed off on ")]
    assert len(signed) == 1
    assert signed[0].endswith(" by Test User. Nothing in this pack has changed since.")
    assert "Readiness at sign-off: Ready." in lines


async def _edit_section(world: dict) -> None:
    async with get_session() as session:
        await session.execute(
            text("UPDATE proposal_sections SET content = content || ' Edited.' WHERE id = :id"),
            {"id": world["section"]},
        )
        await session.commit()


async def _override_compliance(world: dict) -> None:
    async with UnitOfWork() as uow:
        await uow.compliance.update_compliance_entry(
            world["entry"], status="partially_compliant", decided_by="reviewer"
        )
        await uow.commit()


async def _swap_selection(world: dict) -> None:
    """Ravi out, Meena in."""
    async with UnitOfWork() as uow:
        meena, _ = await uow.knowledge.create_employee(
            world["org"], "Meena Das", uuid.uuid4().hex, "Meena Das"
        )
        match = await uow.talent.create_role_match(world["role"], meena.id)
        await uow.talent.update_role_match(match.id, human_selected=True)
        await uow.session.execute(
            update(RoleMatch)
            .where(
                RoleMatch.role_requirement_id == world["role"],
                RoleMatch.employee_knowledge_item_id == world["ravi"],
            )
            .values(human_selected=False)
        )
        await uow.commit()


async def _match_another_document(world: dict) -> None:
    other = await pack_world.upload(
        world,
        "signed_cover_letter_v2.pdf",
        pdf(f"another cover {uuid.uuid4().hex}"),
        PDF,
        "bidder_document",
    )
    await requirement_service.patch_submission_item(
        world["item"], world["org"], world["actor"], "present", other
    )


async def _replace_workbook(world: dict) -> None:
    replaced = await document_service.replace_document(
        world["workbook"],
        world["org"],
        world["actor"],
        filename="pricing.xlsx",
        content=pack_world.workbook_bytes(rate=1300),
        mime_type=XLSX,
        kind=None,
        may_leave=lambda _kind: True,
    )
    assert replaced is not None


CHANGES = {
    "section edit": (_edit_section, names.PROPOSAL),
    "compliance override": (_override_compliance, names.COMPLIANCE),
    "selection swap": (_swap_selection, names.TEAM),
    "matched item": (_match_another_document, names.SUBMISSION_DOCUMENTS),
    "workbook replace": (_replace_workbook, "pricing/"),
}


@pytest.mark.parametrize("change", list(CHANGES))
async def test_pack_states_changed_since_the_sign_off(change):
    make, changed = CHANGES[change]
    world = await pack_world.pack_world()
    gate_id = await pack_world.sign_off(world)
    await make(world)

    assert (await pack_world.build(world)).status == "succeeded"

    row = await pack_world.pack_row(world)
    assert row is not None
    assert (row.state, row.sign_off_gate_id) == (PACK_CHANGED_SINCE_SIGN_OFF, gate_id)
    assert row.changed_files == [changed], "only the changed file is named"
    lines = pack_world.about_text(await pack_world.pack_zip(world)).split("\n")
    (line,) = [line for line in lines if line.startswith("CHANGED SINCE THE SIGN-OFF.")]
    assert line.endswith(f"These differ from what was signed off: {changed}.")


async def test_pack_states_sign_off_unrecorded():
    """A sign-off approved before PR 61 recorded no basis."""
    world = await pack_world.pack_world()
    gate_id = await pack_world.sign_off(world, basis=None)

    assert (await pack_world.build(world)).status == "succeeded"

    row = await pack_world.pack_row(world)
    assert row is not None
    assert (row.state, row.sign_off_gate_id, row.changed_files) == (
        PACK_SIGN_OFF_UNRECORDED,
        gate_id,
        [],
    )
    text_of = pack_world.about_text(await pack_world.pack_zip(world))
    assert "TenderOS did not yet record what a sign-off covers" in text_of


async def test_a_waived_sign_off_gives_the_count_and_never_the_reason():
    world = await pack_world.pack_world()
    waived = [{"category": "fake_blocker", "title": "Fake"}] * 2
    await pack_world.sign_off(world, waived_blockers=waived)

    assert (await pack_world.build(world)).status == "succeeded"

    text_of = pack_world.about_text(await pack_world.pack_zip(world))
    assert "Readiness at sign-off: 2 blockers waived at sign-off." in text_of.split("\n")
    assert pack_world.WAIVER_REASON not in text_of
    assert "Fake reason" not in text_of


async def test_latest_run_sign_off_counts():
    world = await pack_world.pack_world()
    first_gate = await pack_world.sign_off(world)
    # The bid is worked on again: a newer run, not signed off.
    second_run = await pack_world.new_run(world)

    assert (await pack_world.build(world)).status == "succeeded"
    row = await pack_world.pack_row(world)
    assert row is not None
    assert (row.state, row.sign_off_gate_id) == (PACK_NOT_SIGNED_OFF, None)
    lines = pack_world.about_text(await pack_world.pack_zip(world)).split("\n")
    assert "An earlier run was signed off." in lines

    # The newer run signed off: its sign-off is the one that counts.
    second_gate = await pack_world.sign_off(world, run_id=second_run)
    assert (await pack_world.build(world)).status == "succeeded"
    row = await pack_world.pack_row(world)
    assert row is not None
    assert (row.state, row.sign_off_gate_id) == (PACK_SIGNED_OFF, second_gate)
    assert second_gate != first_gate


# ----------------------------------------------------------------------
# Publishing, and what GET's view says
# ----------------------------------------------------------------------


async def test_publish_replaces_the_row_and_deletes_the_old_object():
    world = await pack_world.pack_world()
    first = await pack_world.build(world)
    first_row = await pack_world.pack_row(world)
    assert first_row is not None and await pack_world.object_exists(first_row.storage_key)

    second = await pack_world.build(world)

    row = await pack_world.pack_row(world)
    assert row is not None
    assert row.operation_id == second.id != first.id
    assert row.storage_key == submission_pack_service.pack_storage_key(world["tender"], second.id)
    assert await pack_world.object_exists(row.storage_key)
    assert not await pack_world.object_exists(first_row.storage_key), "the old object is deleted"
    async with get_session() as session:
        count = await session.scalar(
            text("SELECT count(*) FROM submission_packs WHERE tender_id = :t"),
            {"t": world["tender"]},
        )
    assert count == 1
    assert [r.after["operation_id"] for r in await _built_rows(world)] == [
        str(first.id),
        str(second.id),
    ]
    # The same bid gives the same bytes (D16): only the key differs.
    assert row.sha256 == first_row.sha256


async def test_get_pack_says_when_it_is_out_of_date():
    world = await pack_world.pack_world()
    assert await submission_pack_service.get_pack_view(world["tender"]) is None

    await pack_world.sign_off(world)
    await pack_world.build(world)
    view = await submission_pack_service.get_pack_view(world["tender"])
    assert view is not None and view.up_to_date is True
    assert (view.built_by_name, view.sign_off_decided_by_name) == ("Test User", "Test User")

    await _edit_section(world)
    view = await submission_pack_service.get_pack_view(world["tender"])
    assert view is not None and view.up_to_date is False
    assert view.pack.state == PACK_SIGNED_OFF, "the stored pack is as it was built"

    await pack_world.build(world)
    view = await submission_pack_service.get_pack_view(world["tender"])
    assert view is not None and view.up_to_date is True

    # A new sign-off with nothing changed: the pack names an older sign-off.
    await pack_world.sign_off(world)
    view = await submission_pack_service.get_pack_view(world["tender"])
    assert view is not None and view.up_to_date is False
