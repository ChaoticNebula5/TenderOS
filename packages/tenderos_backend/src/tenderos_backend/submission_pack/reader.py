"""The build's one read: the bid, in one snapshot, into a PackInputs tree.

read_inputs runs inside the caller's UnitOfWork(snapshot=True) (D3): every
statement below sees the bid as it was at the first one, so the statement,
the index, the team sheet and the basis agree with each other even while
people go on working on the bid. It writes nothing.

It reads with full access (D15): the pack is built for, and downloaded by,
the bid manager and the admin, who read every kind of document and every
person's details. It reads no text a file does not show: chunk text is not
loaded at all.

Order is decided here, once, so every file and the basis see the same order:
requirements by display code, sections in template order, roles and people
as drafting sorts them, claims by section then span, items by name.
"""

import uuid
from collections.abc import Iterable
from decimal import Decimal

from tenderos_backend.core.document_kinds import (
    DOC_TYPE_PRICING_WORKBOOK,
    DOCUMENT_KINDS,
    TextAccess,
)
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.repositories.compliance import EvidenceSourceRow
from tenderos_backend.db.repositories.documents import CitedChunkRow
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services.requirement_service import wording_hash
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

# Every kind read in full, nothing masked (D15). Only locations are read, so
# this decides no text; it is passed because the repository asks for it.
FULL_ACCESS = TextAccess(full=DOCUMENT_KINDS, masked=frozenset(), pricing_notes=True)

# proposal_service.SECTION_TEMPLATES' names, in its order. A copy, so the
# pack does not import the drafting service (and with it the model client,
# D19); tests/unit/test_submission_pack_files.py holds the two equal.
SECTION_ORDER: tuple[str, ...] = (
    "Company Overview",
    "Relevant Experience",
    "Technical Approach",
    "Proposed Team",
    "Compliance and Eligibility",
    "Commercial Summary",
)


class TenderGoneError(Exception):
    """The bid was deleted before the build read it."""


def section_rank(name: str) -> tuple[int, str]:
    """Template sections in template order, then any other by its
    case-folded name."""
    if name in SECTION_ORDER:
        return (SECTION_ORDER.index(name), "")
    return (len(SECTION_ORDER), name.casefold())


def _current_wording(marked: bool, stored_hash: str | None, text: str) -> bool:
    # compliance_service.analysed_current_wording's rule, on the snapshot's
    # own requirement text (that function's caller reads the text in a
    # transaction of its own, and the module imports the model client).
    if not marked:
        return True
    if stored_hash is None:
        return False
    return stored_hash == wording_hash(text)


def _chunk_location(row: CitedChunkRow) -> Location:
    return Location(
        chunk_id=row.chunk_id,
        document_id=row.document_id,
        filename=row.document_filename,
        document_kind=row.document_kind,
        page_num=row.page_num,
        sheet_name=row.sheet_name,
        heading_path=tuple(row.heading_path or ()),
        knowledge_item_id=None,
        knowledge_item_title=None,
        source_kind=None,
        no_longer_in_file=row.no_longer_in_file,
        document_superseded=row.document_superseded,
        valid_until=None,
    )


def _evidence_location(row: EvidenceSourceRow) -> Location:
    return Location(
        chunk_id=row.chunk_id,
        document_id=row.document_id,
        filename=row.document_filename,
        document_kind=row.document_kind,
        page_num=row.page_num,
        sheet_name=row.sheet_name,
        heading_path=tuple(row.heading_path or ()),
        knowledge_item_id=row.knowledge_item_id,
        knowledge_item_title=row.knowledge_item_title,
        source_kind=row.source_kind,
        no_longer_in_file=row.no_longer_in_file,
        document_superseded=row.document_superseded,
        # The knowledge item's own date (None with no item), not the link's
        # validity_status, which records match time and is never updated.
        valid_until=row.valid_until,
    )


def _file(document: Document | None) -> FileRef | None:
    # A row with no recorded size cannot be checked against the cap, so it
    # is never copied (every upload path records one).
    if document is None or document.file_size_bytes is None:
        return None
    return FileRef(
        document_id=document.id,
        version=document.version,
        mime_type=document.mime_type,
        sha256=document.sha256,
        file_size_bytes=document.file_size_bytes,
        storage_key=document.storage_key,
    )


def _strings(values: Iterable[object] | None) -> tuple[str, ...]:
    return tuple(str(value) for value in values or ())


def _decimal(value: object) -> Decimal | None:
    if value is None:
        return None
    return value if isinstance(value, Decimal) else Decimal(str(value))


async def read_inputs(uow: UnitOfWork, tender_id: uuid.UUID) -> PackInputs:
    tender = await uow.tenders.get(tender_id)
    if tender is None:
        raise TenderGoneError(str(tender_id))

    # --- The proposal: the latest version of each section. ---
    latest = await uow.proposal.latest_sections_for_tender(tender_id)
    sections = tuple(
        Section(
            id=row.id,
            section_name=row.section_name,
            version=row.version,
            content=row.content,
            status=row.status,
        )
        for row in sorted(latest, key=lambda row: section_rank(row.section_name))
    )

    # --- Requirements, their answers, sources and evidence. ---
    requirements = await uow.requirements.list_for_tender(tender_id)
    requirement_ids = [row.id for row in requirements]
    entries = await uow.compliance.list_compliance_entries_by_requirement_ids(requirement_ids)
    citations = await uow.requirements.list_citations(requirement_ids)
    cited = await uow.documents.cited_chunks(
        {chunk_id for chunk_ids in citations.values() for chunk_id in chunk_ids},
        access=FULL_ACCESS,
        with_text=False,
    )
    links_by_entry = await uow.compliance.list_evidence_for_compliance_entries(
        [entry.id for entry in entries.values()]
    )
    ordered_links = {
        entry_id: [link.id for link in sorted(links, key=lambda link: (link.created_at, link.id))]
        for entry_id, links in links_by_entry.items()
    }

    # --- Claims: current, factual, with their evidence. ---
    section_names = {section.id: section.section_name for section in sections}
    claims_rows = [
        claim
        for claim in await uow.proposal.list_current_claims_for_tender(tender_id)
        if claim.is_factual and claim.section_id in section_names
    ]
    claim_links = await uow.proposal.evidence_link_ids_for_claims([c.id for c in claims_rows])

    evidence = await uow.compliance.evidence_sources(
        {link_id for ids in ordered_links.values() for link_id in ids}
        | {link_id for ids in claim_links.values() for link_id in ids},
        access=FULL_ACCESS,
    )

    def _locations(link_ids: list[uuid.UUID]) -> tuple[Location, ...]:
        return tuple(_evidence_location(evidence[i]) for i in link_ids if i in evidence)

    requirement_inputs = []
    for row in requirements:
        entry_row = entries.get(row.id)
        entry = None
        if entry_row is not None:
            entry = Entry(
                id=entry_row.id,
                status=entry_row.status,
                reasoning_summary=entry_row.reasoning_summary,
                decided_by=entry_row.decided_by,
                human_approved=entry_row.human_approved,
                current_wording=_current_wording(
                    entry_row.requirement_changed_at is not None,
                    entry_row.analysed_text_hash,
                    row.requirement_text,
                ),
            )
        requirement_inputs.append(
            RequirementInput(
                id=row.id,
                display_code=row.display_code,
                category=row.category,
                mandatory=row.mandatory,
                requirement_text=row.requirement_text,
                source_mark_reason=row.source_mark_reason,
                entry=entry,
                sources=tuple(
                    _chunk_location(cited[c]) for c in citations.get(row.id, []) if c in cited
                ),
                evidence=_locations(ordered_links.get(entry.id, []) if entry else []),
            )
        )

    claims = tuple(
        Claim(
            id=claim.id,
            section_name=section_names[claim.section_id],
            claim_text=claim.claim_text,
            span_start=claim.span_start,
            grounding_status=claim.grounding_status,
            evidence=_locations(claim_links.get(claim.id, [])),
        )
        for claim in sorted(
            claims_rows,
            key=lambda c: (
                section_rank(section_names[c.section_id]),
                c.span_start is None,
                c.span_start or 0,
                c.id,
            ),
        )
    )

    # --- The team: roles in scope, the people selected, their résumés. ---
    roles_rows = sorted(
        await uow.talent.list_role_requirements_for_tender(tender_id),
        key=lambda role: (role.role_name.casefold(), role.content_fingerprint, role.id),
    )
    selected = await uow.talent.selected_matches_for_tender(tender_id)
    archived = await uow.knowledge.archived_item_ids({item_id for _, item_id, _ in selected})
    resume_ids = {e.resume_document_id for _, _, e in selected if e and e.resume_document_id}
    resumes = {
        document_id: await uow.documents.get(document_id) for document_id in sorted(resume_ids)
    }
    people_by_role: dict[uuid.UUID, list[Person]] = {}
    for role_id, item_id, employee in selected:
        resume_row = (
            resumes.get(employee.resume_document_id)
            if employee and employee.resume_document_id
            else None
        )
        people_by_role.setdefault(role_id, []).append(
            Person(
                knowledge_item_id=item_id,
                name=employee.name if employee else "",
                employee_code=employee.employee_code if employee else None,
                current_title=employee.current_title if employee else None,
                years_experience=_decimal(employee.years_experience) if employee else None,
                availability_status=employee.availability_status if employee else "unknown",
                archived=item_id in archived,
                resume=_file(resume_row),
            )
        )
    roles = tuple(
        Role(
            id=role.id,
            role_name=role.role_name,
            content_fingerprint=role.content_fingerprint,
            min_experience_years=_decimal(role.min_experience_years),
            required_skills=_strings(role.required_skills),
            required_certs=_strings(role.required_certs),
            people=tuple(
                sorted(
                    people_by_role.get(role.id, []),
                    key=lambda p: (p.name, p.employee_code or "", p.knowledge_item_id),
                )
            ),
        )
        for role in roles_rows
    )

    # --- Required documents and the files they are matched to. ---
    item_rows = sorted(
        await uow.requirements.list_submission_items_for_tender(tender_id),
        key=lambda item: (item.name.casefold(), item.content_fingerprint, item.id),
    )
    item_sources = await uow.documents.cited_chunks(
        {item.source_chunk_id for item in item_rows if item.source_chunk_id},
        access=FULL_ACCESS,
        with_text=False,
    )
    items = []
    for item in item_rows:
        match = None
        if item.matched_document_id is not None:
            document = await uow.documents.get(item.matched_document_id)
            match = Match(
                document_id=item.matched_document_id,
                on_this_bid=document is not None and document.tender_id == tender_id,
                current=document is not None and document.superseded_at is None,
                file=_file(document),
            )
        source = item_sources.get(item.source_chunk_id) if item.source_chunk_id else None
        items.append(
            Item(
                id=item.id,
                name=item.name,
                mandatory=item.mandatory,
                status=item.status,
                content_fingerprint=item.content_fingerprint,
                source=_chunk_location(source) if source else None,
                match=match,
            )
        )

    # --- Pricing workbooks: every current one, oldest first. ---
    workbooks = tuple(
        file
        for file in (
            _file(document)
            for document in await uow.documents.list_for_tender(tender_id)
            if document.doc_type == DOC_TYPE_PRICING_WORKBOOK
        )
        if file is not None
    )

    # --- The sign-off that counts (D9). ---
    gate, earlier = await uow.gates.latest_approved_sign_off(tender_id)
    sign_off = None
    if gate is not None:
        payload = gate.decision_payload or {}
        names = await uow.users.display_names([gate.decided_by] if gate.decided_by else [])
        basis = payload.get("pack_basis")
        sign_off = SignOff(
            gate_id=gate.id,
            decided_by_name=names.get(gate.decided_by) if gate.decided_by else None,
            decided_at=gate.decided_at,
            waived=bool(payload.get("waived")),
            waived_count=len(payload.get("waived_blockers") or []),
            basis=basis if isinstance(basis, dict) else None,
        )

    return PackInputs(
        tender=Tender(
            id=tender.id,
            name=tender.name,
            tender_number=tender.tender_number,
            client_name=tender.client_name,
        ),
        sections=sections,
        requirements=tuple(requirement_inputs),
        roles=roles,
        claims=claims,
        items=tuple(items),
        workbooks=workbooks,
        sign_off=sign_off,
        earlier_sign_off=earlier,
    )
