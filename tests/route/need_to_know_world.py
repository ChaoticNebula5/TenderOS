"""PR 53 (decision 0149): the read world (read_world.py) with need-to-know
text behind every response B5a serves, each kind carrying a marker a test
can look for in a response's whole body.

On the read world's bid:
- a pricing workbook whose parsed chunk holds WORKBOOK_MARKER and an amount,
  on a sheet;
- a requirement citing that chunk first and the RFP's chunk second, and a
  role and a submission item read from the workbook chunk;
- two resolved pricing findings, grounded by the real resolve
  (commercial_service), so each note is a synthetic chunk and an evidence
  link as the application makes them: one on the workbook (NOTE_MARKER) and
  one on the read world's pricing sheet, which sits on a document of kind
  "rfp" (OTHER_NOTE_MARKER): the note that kind alone would hand to every
  member.

In the library:
- a chunk on the read world's resume, holding EXPERIENCE_MARKER, the
  employee's stored email in another case, a second address, a phone number
  written two ways, and the employee's stored city;
- an evidence link quoting that chunk whole, as retrieval stores it.

The read world's compliance entry and claim are given all three links, so
both traces serve them.
"""

import uuid
from dataclasses import dataclass

from fastapi.testclient import TestClient
from read_world import ReadWorld, build_read_world
from readiness_facts import project_and_review
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import commercial_service, readiness_service

WORKBOOK_MARKER = "ZXWORKBOOKRATE"
WORKBOOK_TEXT = f"Item 14 {WORKBOOK_MARKER} site supervision rate 48,75,000 per month"
NOTE_MARKER = "ZXNOTEONWORKBOOK"
NOTE_TEXT = f"{NOTE_MARKER}: line 14 is priced at 48,75,000, above the schedule's 41,00,000."
OTHER_NOTE_MARKER = "ZXNOTEONRFPKIND"
OTHER_NOTE_TEXT = f"{OTHER_NOTE_MARKER}: the summary total is 9,10,00,000 against 8,80,00,000."

EXPERIENCE_MARKER = "ZXEXPERIENCE"
# The read world's employee: email dana@example.com, location Pune.
STORED_EMAIL_AS_WRITTEN = "DANA@Example.COM"
SECOND_EMAIL = "dana.w@mail.example.org"
PHONE_ONE = "+91 98765 43210"
PHONE_TWO = "(022) 2345 6789"
CITY = "Pune"
RESUME_TEXT = (
    f"Dana Whitfield, {CITY}. {STORED_EMAIL_AS_WRITTEN} / {SECOND_EMAIL}. "
    f"Mobile {PHONE_ONE}, office {PHONE_TWO}. "
    f"{EXPERIENCE_MARKER}: site lead, {CITY} ring road, 2019 - 2023."
)
# Everything a role without view_personal_details must not be served.
CONTACT_DETAILS = (STORED_EMAIL_AS_WRITTEN, SECOND_EMAIL, PHONE_ONE, PHONE_TWO)
MASK = "[contact hidden]"

WORKBOOK_FILENAME = "boq-rates.xlsx"
WORKBOOK_SHEET = "BOQ"


@dataclass(frozen=True)
class NeedToKnowWorld:
    read: ReadWorld
    workbook_document_id: str
    workbook_chunk_id: str
    rfp_chunk_id: str
    # Cites the workbook chunk first, the RFP chunk second.
    requirement_id: str
    workbook_role_id: str
    workbook_item_id: str
    resume_chunk_id: str
    resume_link_id: str
    note_link_id: str
    other_note_link_id: str

    @property
    def headers(self) -> dict[str, dict[str, str]]:
        return self.read.headers


async def add_workbook_requirement(world: NeedToKnowWorld, code: str) -> str:
    """One more requirement citing the workbook chunk: the writes that
    consume a requirement (merge, split) get their own for each role."""
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.create(
            tender_id=uuid.UUID(world.read.tender_id),
            display_code=code,
            requirement_text=f"The bidder shall price site supervision ({code}).",
            normalized_text=f"the bidder shall price site supervision ({code.lower()}).",
            category="commercial",
            mandatory=True,
            source_chunk_id=uuid.UUID(world.workbook_chunk_id),
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return str(requirement.id)


async def build_need_to_know_world(
    client: TestClient, register_actor, add_member_with_role
) -> NeedToKnowWorld:
    read = await build_read_world(client, register_actor, add_member_with_role)
    tender_id = uuid.UUID(read.tender_id)
    admin_id = uuid.UUID(read.admin_user_id)

    async with UnitOfWork() as uow:
        rfp_requirement = await uow.requirements.get(uuid.UUID(read.requirement_id))
        assert rfp_requirement is not None
        rfp_chunk_id = rfp_requirement.source_chunk_id

        workbook = await uow.documents.create(
            tender_id=tender_id,
            organization_id=None,
            side="client",
            doc_type="pricing_workbook",
            filename=WORKBOOK_FILENAME,
            mime_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            file_size_bytes=1,
            storage_key=f"test/{uuid.uuid4().hex}/{WORKBOOK_FILENAME}",
            sha256=uuid.uuid4().hex,
        )
        workbook_chunk = await uow.documents.create_chunk(
            document_id=workbook.id,
            chunk_index=0,
            chunk_text=WORKBOOK_TEXT,
            normalized_text=WORKBOOK_TEXT.lower(),
            content_hash=uuid.uuid4().hex,
            sheet_name=WORKBOOK_SHEET,
            cell_range="A1:K48",
        )
        requirement = await uow.requirements.create(
            tender_id=tender_id,
            display_code="REQ-002",
            requirement_text="The bidder shall price site supervision per month.",
            normalized_text="the bidder shall price site supervision per month.",
            category="commercial",
            mandatory=True,
            source_chunk_id=workbook_chunk.id,
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.requirements.add_citation(requirement.id, rfp_chunk_id)
        role = await uow.talent.create_role_requirement(
            tender_id=tender_id,
            role_name="Site supervisor",
            content_fingerprint=uuid.uuid4().hex,
            source_chunk_id=workbook_chunk.id,
        )
        item = await uow.requirements.create_submission_item(
            tender_id,
            "Filled price schedule",
            True,
            uuid.uuid4().hex,
            source_chunk_id=workbook_chunk.id,
        )

        workbook_sheet = await uow.commercial.create_pricing_document(
            tender_id=tender_id, document_id=workbook.id, sheet_name=WORKBOOK_SHEET
        )
        note_finding = await uow.commercial.create_pricing_finding(
            tender_id=tender_id,
            finding_type="duplicate_cost",
            note=NOTE_TEXT,
            content_fingerprint=uuid.uuid4().hex,
            pricing_document_id=workbook_sheet.id,
        )
        # The read world's pricing sheet sits on its uploaded docx, kind "rfp".
        # PR 57: read by its id. The bid's list of sheets holds only those on
        # a pricing workbook, so it no longer returns this one; a sheet on a
        # document of another kind is what a workbook given another kind
        # leaves behind, and its finding's note is still pricing text.
        other_sheet = await uow.commercial.get_pricing_document(uuid.UUID(read.pricing_document_id))
        assert other_sheet is not None and other_sheet.id != workbook_sheet.id
        listed = await uow.commercial.list_pricing_documents_for_tender(tender_id)
        assert [sheet.id for sheet in listed] == [workbook_sheet.id]
        other_document = await uow.documents.get(other_sheet.document_id)
        assert other_document is not None and other_document.doc_type == "rfp"
        other_finding = await uow.commercial.create_pricing_finding(
            tender_id=tender_id,
            finding_type="wrong_total",
            note=OTHER_NOTE_TEXT,
            content_fingerprint=uuid.uuid4().hex,
            pricing_document_id=other_sheet.id,
        )

        resume_chunk = await uow.documents.create_chunk(
            document_id=uuid.UUID(read.resume_document_id),
            chunk_index=0,
            chunk_text=RESUME_TEXT,
            normalized_text=RESUME_TEXT.lower(),
            content_hash=uuid.uuid4().hex,
            page_num=1,
        )
        resume_link = await uow.compliance.create_evidence_link(
            tender_id=tender_id,
            source_kind="employee",
            content_fingerprint=uuid.uuid4().hex,
            knowledge_item_id=uuid.UUID(read.employee_id),
            source_chunk_id=resume_chunk.id,
            excerpt=RESUME_TEXT,
            verified=True,
            validity_status="valid",
        )
        await uow.commit()

    # The real resolve: each note becomes a synthetic chunk and a link.
    await commercial_service.resolve_pricing_finding(note_finding.id, admin_id)
    await commercial_service.resolve_pricing_finding(other_finding.id, admin_id)

    async with UnitOfWork() as uow:
        note_link = await uow.compliance.get_evidence_link_by_fingerprint(
            tender_id, commercial_service.pricing_finding_evidence_fingerprint(note_finding.id)
        )
        other_note_link = await uow.compliance.get_evidence_link_by_fingerprint(
            tender_id, commercial_service.pricing_finding_evidence_fingerprint(other_finding.id)
        )
        assert note_link is not None and other_note_link is not None
        for link_id in (resume_link.id, note_link.id, other_note_link.id):
            await uow.compliance.link_evidence(uuid.UUID(read.compliance_id), link_id)
            await uow.proposal.link_claim_evidence(uuid.UUID(read.claim_id), link_id)
        await uow.commit()

    # Projected and evaluated again, with the new rows in: the graph and
    # readiness reads then answer 200 over this text too (a stale graph
    # answers 409, which would hide what those reads serve).
    await project_and_review(tender_id)
    await readiness_service.evaluate_readiness(tender_id)

    return NeedToKnowWorld(
        read=read,
        workbook_document_id=str(workbook.id),
        workbook_chunk_id=str(workbook_chunk.id),
        rfp_chunk_id=str(rfp_chunk_id),
        requirement_id=str(requirement.id),
        workbook_role_id=str(role.id),
        workbook_item_id=str(item.id),
        resume_chunk_id=str(resume_chunk.id),
        resume_link_id=str(resume_link.id),
        note_link_id=str(note_link.id),
        other_note_link_id=str(other_note_link.id),
    )
