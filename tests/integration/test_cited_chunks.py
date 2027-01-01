"""PR 53 (decision 0149): the reads behind every citation and trace, against
real Postgres: DocumentRepository.cited_chunks, ComplianceRepository.
evidence_sources, and the two functions of domain/services/cited_sources.py
that apply the rule to their rows.

The rule is written twice, and this is where the two are held equal:
- in SQL (repositories/documents.loadable_text), so text a caller may not
  read is never selected;
- in Python (TextAccess.rule_for), which says what the caller is told.
A chunk of every kind, origin and scope is read as every role, and the SQL
must have loaded the text exactly where the Python says it is not withheld.

Also here:
- a synthetic chunk on a bid's document needs view_pricing whatever the
  document's kind, and one on the certificates sheet is every member's;
- a resume's stored email is hidden through each of the three ways a resume
  is linked to an employee, with an address the pattern would not find, so
  it is the stored value that hid it;
- masking runs only on resume-kind text;
- a link with no chunk is read as stored, and a link with no excerpt has
  nothing withheld.
"""

import itertools
import uuid
from typing import Any

import pytest
from readers import text_access
from tenderos_backend.core.contact_masking import MARKER
from tenderos_backend.core.document_kinds import DOCUMENT_KINDS
from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.document import CHUNK_ORIGIN_PARSED, CHUNK_ORIGIN_SYNTHETIC
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import auth_service
from tenderos_backend.domain.services.cited_sources import (
    cited_sources_in_uow,
    evidence_sources_in_uow,
)

pytestmark = pytest.mark.asyncio

UNKNOWN_KIND = "a_kind_added_later"
# Not an address to the pattern (no top-level domain): only the stored value
# can hide it.
STORED_EMAIL = "r.iyer@corp-intranet"
RESUME_TEXT = "Reach R.IYER@CORP-INTRANET. Twelve years on metro depots in Pune."
MASKED_TEXT = f"Reach {MARKER}. Twelve years on metro depots in Pune."
READS_RESUMES_MASKED = Role.COMMERCIAL_REVIEWER
READS_PERSONAL_DETAILS = Role.TALENT_REVIEWER


async def _org_and_tender() -> tuple[uuid.UUID, uuid.UUID]:
    registered = await auth_service.register(
        email=f"{uuid.uuid4().hex}@example.com",
        password=uuid.uuid4().hex,
        organization_name=f"Cited {uuid.uuid4().hex[:8]}",
        display_name="Test User",
    )
    org_id = registered.organization.id
    async with UnitOfWork() as uow:
        tender = Tender(organization_id=org_id, name="Cited bid")
        uow.session.add(tender)
        await uow.session.flush()
        await uow.commit()
        return org_id, tender.id


async def _chunk(
    uow: UnitOfWork,
    *,
    kind: str,
    text: str,
    tender_id: uuid.UUID | None = None,
    organization_id: uuid.UUID | None = None,
    origin: str = CHUNK_ORIGIN_PARSED,
    **place: Any,
) -> tuple[uuid.UUID, uuid.UUID]:
    """(document id, chunk id): one chunk on a new document of this kind, on
    the bid or in the library. `place`: its page, headings or sheet."""
    name = f"{uuid.uuid4().hex[:8]}.pdf"
    document = await uow.documents.create(
        side="client" if tender_id is not None else "company",
        doc_type=kind,
        filename=name,
        storage_key=f"test/{uuid.uuid4().hex}/{name}",
        sha256=uuid.uuid4().hex,
        mime_type="application/pdf",
        file_size_bytes=1,
        tender_id=tender_id,
        organization_id=organization_id,
    )
    chunk = await uow.documents.create_chunk(
        document_id=document.id,
        chunk_index=0,
        chunk_text=text,
        normalized_text=text.lower(),
        content_hash=uuid.uuid4().hex,
        origin=origin,
        **place,
    )
    return document.id, chunk.id


async def test_the_sql_loads_text_exactly_where_the_rule_does_not_withhold_it():
    org_id, tender_id = await _org_and_tender()
    kinds = sorted(DOCUMENT_KINDS) + [UNKNOWN_KIND]
    cases: dict[uuid.UUID, tuple[str, bool, bool]] = {}
    links: dict[uuid.UUID, uuid.UUID] = {}
    async with UnitOfWork() as uow:
        for kind, synthetic, on_bid in itertools.product(kinds, (False, True), (False, True)):
            _, chunk_id = await _chunk(
                uow,
                kind=kind,
                text=f"text of {kind} {synthetic} {on_bid}",
                origin=CHUNK_ORIGIN_SYNTHETIC if synthetic else CHUNK_ORIGIN_PARSED,
                **({"tender_id": tender_id} if on_bid else {"organization_id": org_id}),
            )
            cases[chunk_id] = (kind, synthetic, on_bid)
            link = await uow.compliance.create_evidence_link(
                tender_id=tender_id,
                source_kind="document_excerpt",
                content_fingerprint=uuid.uuid4().hex,
                source_chunk_id=chunk_id,
                excerpt=f"excerpt of {kind} {synthetic} {on_bid}",
            )
            links[link.id] = chunk_id
        await uow.commit()
    # 21 kinds (the 20 the code writes, the company's own nine papers among
    # them, and one it does not know) by parsed or synthetic by on a bid or in
    # the library.
    assert len(cases) == 84

    withheld_somewhere = served_somewhere = 0
    for role in Role:
        access = text_access(role)
        async with UnitOfWork() as uow:
            rows = await uow.documents.cited_chunks(cases, access=access, with_text=True)
            sources = await cited_sources_in_uow(uow, cases, access=access, with_text=True)
            link_rows = await uow.compliance.evidence_sources(links, access=access)
            evidence = await evidence_sources_in_uow(uow, links, access=access)
        assert set(rows) == set(sources) == set(cases)
        for chunk_id, (kind, synthetic, on_bid) in cases.items():
            rule, restricted_to = access.rule_for(kind, synthetic=synthetic, on_bid=on_bid)
            label = f"{role} {kind} synthetic={synthetic} on_bid={on_bid}"
            # The repository: the text left the database only if not withheld.
            assert (rows[chunk_id].text is not None) == (rule != "withheld"), label
            assert (rows[chunk_id].synthetic, rows[chunk_id].on_bid) == (synthetic, on_bid), label
            # The service: what the caller is told agrees with what it got.
            source = sources[chunk_id]
            assert (source.text is None) == source.text_withheld == (rule == "withheld"), label
            assert source.text_restricted_to == restricted_to, label
            withheld_somewhere += source.text_withheld
            served_somewhere += not source.text_withheld
        for link_id, chunk_id in links.items():
            kind, synthetic, on_bid = cases[chunk_id]
            rule, restricted_to = access.rule_for(kind, synthetic=synthetic, on_bid=on_bid)
            label = f"evidence, {role} {kind} synthetic={synthetic} on_bid={on_bid}"
            assert (link_rows[link_id].excerpt is not None) == (rule != "withheld"), label
            assert link_rows[link_id].has_excerpt is True, label
            entry = evidence[link_id]
            assert (entry.excerpt is None) == entry.text_withheld == (rule == "withheld"), label
            assert entry.text_restricted_to == restricted_to, label
    # Both outcomes were really met, many times each.
    assert withheld_somewhere > 50 and served_somewhere > 50


async def test_a_read_for_places_only_loads_no_text_and_still_says_what_is_withheld():
    org_id, tender_id = await _org_and_tender()
    async with UnitOfWork() as uow:
        _, workbook_chunk = await _chunk(
            uow, kind="pricing_workbook", text="Rate 48,75,000", tender_id=tender_id
        )
        _, rfp_chunk = await _chunk(uow, kind="rfp", text="Clause 4.", tender_id=tender_id)
        await uow.commit()
    ids = [workbook_chunk, rfp_chunk]
    for role in Role:
        access = text_access(role)
        async with UnitOfWork() as uow:
            rows = await uow.documents.cited_chunks(ids, access=access, with_text=False)
            sources = await cited_sources_in_uow(uow, ids, access=access, with_text=False)
        assert [rows[i].text for i in ids] == [None, None]
        assert [sources[i].text for i in ids] == [None, None]
        pricing = access.pricing_notes
        assert sources[workbook_chunk].text_withheld is (not pricing)
        assert sources[workbook_chunk].text_restricted_to == (None if pricing else "pricing")
        assert sources[rfp_chunk].text_withheld is False


@pytest.mark.parametrize(
    ("kind", "role", "text_served", "place_served"),
    [
        ("audited_accounts", Role.SOLUTION_ARCHITECT, False, False),
        ("company_unsorted", Role.TALENT_REVIEWER, False, False),
        ("audited_accounts", Role.COMMERCIAL_REVIEWER, True, True),
        ("company_policy", Role.SOLUTION_ARCHITECT, True, True),
        # Any other kind's place is served whatever becomes of its text.
        ("pricing_workbook", Role.SOLUTION_ARCHITECT, False, True),
        (UNKNOWN_KIND, Role.ADMIN, False, True),
    ],
)
async def test_a_closed_money_papers_headings_and_sheet_go_with_its_text(
    kind: str, role: Role, text_served: bool, place_served: bool
):
    """They are the paper's own words, and can hold the figure. The page's
    number says nothing of it and stays, in both reads."""
    org_id, tender_id = await _org_and_tender()
    async with UnitOfWork() as uow:
        _, chunk_id = await _chunk(
            uow,
            kind=kind,
            text="Revenue 31 crore",
            organization_id=org_id,
            page_num=14,
            heading_path=["Note 24: 31 crore"],
            sheet_name="Average 31 crore",
        )
        links = [
            await uow.compliance.create_evidence_link(
                tender_id=tender_id,
                source_kind="company_document",
                content_fingerprint=uuid.uuid4().hex,
                source_chunk_id=chunk_id,
                excerpt=excerpt,
            )
            # The second has no excerpt, so nothing of it reads as withheld,
            # and its place is closed all the same.
            for excerpt in ("Revenue 31 crore", None)
        ]
        await uow.commit()

    access = text_access(role)
    async with UnitOfWork() as uow:
        cited = await cited_sources_in_uow(uow, [chunk_id], access=access, with_text=True)
        evidence = await evidence_sources_in_uow(uow, [link.id for link in links], access=access)

    source, (quoted, unquoted) = cited[chunk_id], (evidence[link.id] for link in links)
    assert (source.text is not None, quoted.excerpt is not None) == (text_served, text_served)
    assert unquoted.text_withheld is False
    for read in (source, quoted, unquoted):
        assert bool(read.heading_path) is place_served, read
        assert bool(read.sheet_name) is place_served, read
        assert read.page_num == 14


async def test_a_note_on_a_bid_document_needs_view_pricing_whatever_the_kind():
    """Commercial validation prices every .xlsx until kinds are set by
    people, so a note can sit on a document the classifier called an
    amendment. Its parsed text is every member's; the note is not."""
    _, tender_id = await _org_and_tender()
    async with UnitOfWork() as uow:
        document_id, parsed = await _chunk(
            uow, kind="amendment", text="Amendment 2 revises the schedule.", tender_id=tender_id
        )
        note = await uow.documents.create_chunk(
            document_id=document_id,
            chunk_index=1,
            chunk_text="Line 14 is priced at 48,75,000.",
            normalized_text="line 14 is priced at 48,75,000.",
            content_hash=uuid.uuid4().hex,
            origin=CHUNK_ORIGIN_SYNTHETIC,
        )
        await uow.commit()
    for role in Role:
        access = text_access(role)
        async with UnitOfWork() as uow:
            sources = await cited_sources_in_uow(
                uow, [parsed, note.id], access=access, with_text=True
            )
        assert sources[parsed].text == "Amendment 2 revises the schedule.", role
        if access.pricing_notes:
            assert sources[note.id].text == "Line 14 is priced at 48,75,000.", role
        else:
            assert sources[note.id].text is None, role
            assert sources[note.id].text_restricted_to == "pricing", role


async def test_a_certificate_rows_sentence_is_every_members():
    """The other writer of synthetic chunks: an imported certificate row,
    on the certificates sheet, a library document."""
    org_id, _ = await _org_and_tender()
    sentence = "ISO 9001, issued by Example Registrar, valid from 2024-01-01 to 2027-01-01."
    async with UnitOfWork() as uow:
        _, chunk_id = await _chunk(
            uow,
            kind="certification_documents",
            text=sentence,
            organization_id=org_id,
            origin=CHUNK_ORIGIN_SYNTHETIC,
        )
        await uow.commit()
    for role in Role:
        async with UnitOfWork() as uow:
            sources = await cited_sources_in_uow(
                uow, [chunk_id], access=text_access(role), with_text=True
            )
        assert sources[chunk_id].text == sentence, role
        assert sources[chunk_id].contact_details_masked is False, role


async def _resume_with_employee(org_id: uuid.UUID, how: str) -> tuple[uuid.UUID, uuid.UUID]:
    """(resume chunk id, employee's knowledge item id). `how` is the way the
    resume is linked to the employee whose stored email it holds."""
    async with UnitOfWork() as uow:
        document_id, chunk_id = await _chunk(
            uow, kind="resume", text=RESUME_TEXT, organization_id=org_id
        )
        item, _ = await uow.knowledge.create_employee(
            organization_id=org_id,
            name="R Iyer",
            content_fingerprint=uuid.uuid4().hex,
            title="R Iyer",
            email=STORED_EMAIL,
            resume_document_id=document_id if how == "current_resume" else None,
        )
        if how == "imported_from":
            batch = await uow.knowledge.create_import_batch(org_id, "bulk_resumes")
            imported = await uow.knowledge.create_import_item(
                batch.id, "resume-1", source_document_id=document_id
            )
            imported.target_knowledge_item_id = item.id
        await uow.commit()
        return chunk_id, item.id


@pytest.mark.parametrize("how", ["current_resume", "imported_from"])
async def test_a_cited_resume_chunk_hides_its_employees_stored_email(how):
    org_id, _ = await _org_and_tender()
    chunk_id, _ = await _resume_with_employee(org_id, how)

    async with UnitOfWork() as uow:
        masked = await cited_sources_in_uow(
            uow, [chunk_id], access=text_access(READS_RESUMES_MASKED), with_text=True
        )
        full = await cited_sources_in_uow(
            uow, [chunk_id], access=text_access(READS_PERSONAL_DETAILS), with_text=True
        )

    assert masked[chunk_id].text == MASKED_TEXT
    assert masked[chunk_id].contact_details_masked is True
    assert masked[chunk_id].text_withheld is False
    assert full[chunk_id].text == RESUME_TEXT
    assert full[chunk_id].contact_details_masked is False


@pytest.mark.parametrize("how", ["current_resume", "imported_from", "the_evidences_item"])
async def test_a_trace_excerpt_hides_its_employees_stored_email(how):
    org_id, tender_id = await _org_and_tender()
    chunk_id, item_id = await _resume_with_employee(org_id, how)
    async with UnitOfWork() as uow:
        link = await uow.compliance.create_evidence_link(
            tender_id=tender_id,
            source_kind="employee",
            content_fingerprint=uuid.uuid4().hex,
            # Only the third way goes through the evidence's own item.
            knowledge_item_id=item_id if how == "the_evidences_item" else None,
            source_chunk_id=chunk_id,
            excerpt=RESUME_TEXT,
        )
        await uow.commit()

    async with UnitOfWork() as uow:
        masked = await evidence_sources_in_uow(
            uow, [link.id], access=text_access(READS_RESUMES_MASKED)
        )
        full = await evidence_sources_in_uow(
            uow, [link.id], access=text_access(READS_PERSONAL_DETAILS)
        )

    assert masked[link.id].excerpt == MASKED_TEXT
    assert masked[link.id].contact_details_masked is True
    assert masked[link.id].text_withheld is False
    assert full[link.id].excerpt == RESUME_TEXT
    assert full[link.id].contact_details_masked is False


async def test_a_resume_with_no_contact_detail_is_served_unmarked():
    org_id, _ = await _org_and_tender()
    text = "Twelve years on metro depots in Pune, 2011 - 2023."
    async with UnitOfWork() as uow:
        _, chunk_id = await _chunk(uow, kind="resume", text=text, organization_id=org_id)
        await uow.commit()
    async with UnitOfWork() as uow:
        sources = await cited_sources_in_uow(
            uow, [chunk_id], access=text_access(READS_RESUMES_MASKED), with_text=True
        )
    assert (sources[chunk_id].text, sources[chunk_id].contact_details_masked) == (text, False)


async def test_masking_runs_only_on_resume_text():
    """An RFP's contact line is the client's published address, and a
    workbook's ten-digit amount is not a phone number: neither is touched."""
    _, tender_id = await _org_and_tender()
    text = "Queries to tenders@example.org or 98765 43210 before the deadline."
    async with UnitOfWork() as uow:
        _, chunk_id = await _chunk(uow, kind="rfp", text=text, tender_id=tender_id)
        await uow.commit()
    async with UnitOfWork() as uow:
        sources = await cited_sources_in_uow(
            uow, [chunk_id], access=text_access(READS_RESUMES_MASKED), with_text=True
        )
    assert (sources[chunk_id].text, sources[chunk_id].contact_details_masked) == (text, False)


async def test_a_link_with_no_chunk_is_read_as_stored_and_no_excerpt_withholds_nothing():
    org_id, tender_id = await _org_and_tender()
    async with UnitOfWork() as uow:
        item, _ = await uow.knowledge.create_capability(
            organization_id=org_id, title="Depot handover", content_fingerprint=uuid.uuid4().hex
        )
        no_chunk = await uow.compliance.create_evidence_link(
            tender_id=tender_id,
            source_kind="capability",
            content_fingerprint=uuid.uuid4().hex,
            knowledge_item_id=item.id,
            excerpt="Written by the service.",
        )
        _, workbook_chunk = await _chunk(
            uow, kind="pricing_workbook", text="Rate 48,75,000", tender_id=tender_id
        )
        no_excerpt = await uow.compliance.create_evidence_link(
            tender_id=tender_id,
            source_kind="document_excerpt",
            content_fingerprint=uuid.uuid4().hex,
            source_chunk_id=workbook_chunk,
        )
        await uow.commit()

    # A role that reads no pricing and no personal details.
    access = text_access(Role.PROPOSAL_WRITER)
    async with UnitOfWork() as uow:
        sources = await evidence_sources_in_uow(
            uow, [no_chunk.id, no_excerpt.id, uuid.uuid4()], access=access
        )

    assert set(sources) == {no_chunk.id, no_excerpt.id}, "an id with no row is absent"
    stored = sources[no_chunk.id]
    assert (stored.excerpt, stored.text_withheld) == ("Written by the service.", False)
    assert (stored.document_id, stored.document_kind, stored.heading_path) == (None, None, None)
    assert stored.knowledge_item_title == "Depot handover"
    nothing = sources[no_excerpt.id]
    assert (nothing.excerpt, nothing.text_withheld, nothing.text_restricted_to) == (
        None,
        False,
        None,
    )
    assert nothing.document_kind == "pricing_workbook"


async def test_no_ids_reads_nothing():
    async with UnitOfWork() as uow:
        access = text_access(Role.ADMIN)
        assert await cited_sources_in_uow(uow, [], access=access, with_text=True) == {}
        assert await evidence_sources_in_uow(uow, [], access=access) == {}
        assert (
            await uow.knowledge.contact_emails(resume_document_ids=[], knowledge_item_ids=[]) == {}
        )
