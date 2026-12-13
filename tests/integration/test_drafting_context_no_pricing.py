"""PR 58 (D15): drafting's context offers no pricing finding, resolved or
not, and no evidence link that is a pricing finding's.

The live eval of 10 Dec found Commercial Summary telling the buyer about our
own price checks ("a currency mismatch ... was identified"): drafting was
offered every resolved finding as an evidence fact, and v2's "write every
fact you rely on as a sentence" made the model state them. These tests hold
the context builder to the rule for every section, on a real ingest and
resolve, with a finding's link also attached by hand to a compliance entry
and to a selected team match (the second way a finding's note could reach
drafting: production attaches only retrieved evidence, by reading, but the
rule is about the source, not the path). A commercial term and ordinary
evidence are still offered: the positive control.
"""

import io
import uuid
from dataclasses import dataclass
from pathlib import Path

import docx
import pytest
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.commercial import FindingExplanation
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    commercial_service,
    document_service,
    proposal_service,
)
from tenderos_worker.jobs.ingestion import parse_and_embed_document

pytestmark = pytest.mark.asyncio

_PRICING_WORKBOOK = (
    Path(__file__).resolve().parent.parent.parent
    / "data"
    / "synthetic"
    / "tender_a"
    / "pricing_schedule_1.xlsx"
)
_TERM = "All prices quoted shall be inclusive of applicable duties and denominated in USD."
_TERM_EVIDENCE = "Our standard price list is quoted in USD inclusive of duties."
_TEAM_EVIDENCE = "Led commercial delivery on three prior telecom migrations."


@dataclass(frozen=True)
class _Bid:
    tender_id: uuid.UUID
    finding_notes: frozenset[str]
    finding_link_ids: frozenset[uuid.UUID]
    resolved: int
    unresolved: int


async def _bid_with_findings_and_a_commercial_term() -> _Bid:
    async with get_session() as session:
        org = Organization(name="D15 Org")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="D15 Tender")
        session.add(tender)
        await session.flush()
        await session.commit()
        org_id, tender_id = org.id, tender.id

    # The pricing workbook, validated: real findings, all but one resolved,
    # so each resolved one has a real evidence link quoting its note.
    await document_service.create_document(
        tender_id=tender_id,
        organization_id=org_id,
        actor_user_id=uuid.uuid4(),
        filename="pricing_schedule_1.xlsx",
        content=_PRICING_WORKBOOK.read_bytes(),
        mime_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    client = FakeLLMClient()
    client.script(
        "commercial_explanation",
        FindingExplanation,
        [FindingExplanation(severity="major", explanation="A pricing check found this.")] * 8,
    )
    findings = await commercial_service.evaluate_commercial_for_tender(
        client, "fake-model", tender_id
    )
    assert len(findings) >= 2, "the fixture gives at least two findings"
    for finding in findings[:-1]:
        await commercial_service.resolve_pricing_finding(finding.id, uuid.uuid4())

    # A document chunk for the ordinary rows to cite.
    page = docx.Document()
    page.add_paragraph(_TERM)
    buf = io.BytesIO()
    page.save(buf)
    document, _ = await document_service.create_document(
        tender_id=tender_id,
        organization_id=org_id,
        actor_user_id=uuid.uuid4(),
        filename="terms.docx",
        content=buf.getvalue(),
        mime_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )
    await parse_and_embed_document(str(document.id))

    async with UnitOfWork() as uow:
        chunk_id = (await uow.documents.list_chunks_for_document(document.id))[0].id
        link_ids = []
        for finding in findings[:-1]:
            link = await uow.compliance.get_evidence_link_by_fingerprint(
                tender_id, commercial_service.pricing_finding_evidence_fingerprint(finding.id)
            )
            assert link is not None, "a resolved finding has its evidence link"
            link_ids.append(link.id)

        # A commercial term the buyer should read, approved, with ordinary
        # evidence, and one finding's link attached to the same entry.
        requirement = await uow.requirements.create(
            tender_id=tender_id,
            display_code="REQ-017",
            requirement_text=_TERM,
            normalized_text=_TERM.lower(),
            category="commercial",
            mandatory=True,
            source_chunk_id=chunk_id,
            content_fingerprint=str(uuid.uuid4()),
        )
        entry = await uow.compliance.create_compliance_entry(
            requirement_id=requirement.id, status="fully_compliant"
        )
        await uow.compliance.update_compliance_entry(entry.id, human_approved=True)
        ordinary = await uow.compliance.create_evidence_link(
            tender_id=tender_id,
            source_kind="document_excerpt",
            content_fingerprint=str(uuid.uuid4()),
            source_chunk_id=chunk_id,
            excerpt=_TERM_EVIDENCE,
            verified=True,
            validity_status="valid",
        )
        await uow.compliance.link_evidence(entry.id, ordinary.id)
        await uow.compliance.link_evidence(entry.id, link_ids[0])

        # A selected team member with ordinary evidence, and the same
        # finding's link attached to the match.
        item, _ = await uow.knowledge.create_employee(
            organization_id=org_id,
            name="Dana Whitfield",
            content_fingerprint=str(uuid.uuid4()),
            title="Dana Whitfield",
            current_title="Commercial Manager",
        )
        role = await uow.talent.create_role_requirement(
            tender_id=tender_id, role_name="Commercial Lead", content_fingerprint=str(uuid.uuid4())
        )
        match = await uow.talent.create_role_match(
            role_requirement_id=role.id, employee_knowledge_item_id=item.id
        )
        await uow.talent.update_role_match(match.id, human_selected=True)
        team_evidence = await uow.compliance.create_evidence_link(
            tender_id=tender_id,
            source_kind="employee",
            content_fingerprint=str(uuid.uuid4()),
            source_chunk_id=chunk_id,
            excerpt=_TEAM_EVIDENCE,
            verified=True,
            validity_status="valid",
        )
        await uow.talent.link_role_match_evidence(match.id, team_evidence.id, "technical_fit")
        await uow.talent.link_role_match_evidence(match.id, link_ids[0], "technical_fit")
        await uow.commit()

    return _Bid(
        tender_id=tender_id,
        finding_notes=frozenset(f.note for f in findings if f.note),
        finding_link_ids=frozenset(link_ids),
        resolved=len(findings) - 1,
        unresolved=1,
    )


async def test_a_bid_with_pricing_findings_offers_drafting_none_of_them():
    bid = await _bid_with_findings_and_a_commercial_term()
    assert bid.resolved >= 1 and bid.unresolved == 1

    by_section = {}
    async with UnitOfWork() as uow:
        for template in proposal_service.SECTION_TEMPLATES:
            by_section[template.name] = await proposal_service._build_grounded_context(
                uow, bid.tender_id, template
            )

    for name, facts in by_section.items():
        for fact in facts:
            assert "pricing finding" not in fact.excerpt.lower(), (name, fact.label)
            assert fact.excerpt not in bid.finding_notes, (name, fact.label)
            assert fact.evidence_link_id not in bid.finding_link_ids, (name, fact.label)

    # The positive control: what a buyer should read is still offered, with
    # labels that run on without a gap where the finding's link was skipped.
    commercial = by_section["Commercial Summary"]
    assert [(f.label, f.kind, f.excerpt) for f in commercial] == [
        ("requirement_1", "requirement", _TERM),
        ("evidence_1", "evidence", _TERM_EVIDENCE),
    ]
    team = by_section["Proposed Team"]
    assert [(f.label, f.kind, f.excerpt) for f in team] == [
        (
            "employee_1",
            "employee",
            "Dana Whitfield, Commercial Manager, selected for role: Commercial Lead",
        ),
        ("evidence_1", "evidence", _TEAM_EVIDENCE),
    ]


async def test_the_exclusion_is_drafting_s_only():
    """The builders exclude only what _build_grounded_context hands them:
    called without it (as the claim check that reads a cited link's validity
    does), the finding's link attached to the entry is still offered. And the
    pricing read still counts every resolved finding: nothing else's view of
    the findings changed."""
    bid = await _bid_with_findings_and_a_commercial_term()
    async with UnitOfWork() as uow:
        plain = await proposal_service._facts_from_compliance(
            uow, bid.tender_id, frozenset({"commercial"})
        )
    assert {f.evidence_link_id for f in plain} & bid.finding_link_ids

    findings = await commercial_service.list_pricing_findings_for_tender(bid.tender_id)
    assert sum(1 for f in findings if f.resolved) == bid.resolved
