"""PR 53 (decision 0149): what both traces serve of each evidence link, from
the one builder they share (cited_sources.evidence_sources_in_uow).

One compliance entry and one claim hold the same six links:
- a past project: its client and dates, and no valid_until of its own;
- a certificate: its valid_until, on a sheet of the certificates file, and
  no past-project facts;
- a page of a PDF: the page and the document's page count;
- text under a Word heading: the heading path, and no page;
- an item with no chunk: no document, no place, its excerpt as stored;
- a chunk with no excerpt recorded: its place, a null excerpt, and nothing
  "withheld" (there is no text to withhold).

The two traces must answer with the same entries, field for field: before
PR 53 the compliance trace served a page and headings and the claim trace
neither.

Who may read which text is tests/route/test_need_to_know_text.py.
"""

import uuid
from datetime import date

import pytest
from citation_seed import chunk_on_new_document, new_bid
from claim_rows import NOT_LOCATED
from fastapi.testclient import TestClient
from tenderos_backend.db.unit_of_work import UnitOfWork

EVIDENCE_FIELDS = {
    "evidence_link_id",
    "source_kind",
    "excerpt",
    "verified",
    "validity_status",
    "knowledge_item_id",
    "knowledge_item_title",
    "valid_until",
    "past_project",
    "document_id",
    "document_filename",
    "document_kind",
    "page_num",
    "page_count",
    "sheet_name",
    "heading_path",
    "text_withheld",
    "text_restricted_to",
    "contact_details_masked",
    # PR 57b: the chunk is not in its file as it now reads; its document was
    # replaced.
    "no_longer_in_file",
    "document_superseded",
}


async def _traced(org_id: str) -> dict[str, str]:
    org = uuid.UUID(org_id)
    async with UnitOfWork() as uow:
        tender = await new_bid(uow, org_id)
        _, requirement_chunk = await chunk_on_new_document(
            uow, kind="rfp", filename="rfp.pdf", text="Clause 9.", tender_id=tender.id, page_num=3
        )
        requirement = await uow.requirements.create(
            tender_id=tender.id,
            display_code="EXP-001",
            requirement_text="The bidder shall have completed two metro depots.",
            normalized_text="the bidder shall have completed two metro depots.",
            category="experience",
            mandatory=True,
            source_chunk_id=requirement_chunk.id,
            content_fingerprint=uuid.uuid4().hex,
        )
        entry = await uow.compliance.create_compliance_entry(
            requirement_id=requirement.id, status="not_reviewed"
        )
        section = await uow.proposal.create_proposal_section(
            tender_id=tender.id, section_name="A section no template names", content="Text."
        )
        claim = await uow.proposal.create_proposal_claim(
            section_id=section.id,
            claim_text="We have completed two metro depots.",
            claim_type="experience",
            is_factual=True,
            grounding_status="grounded",
            content_fingerprint=uuid.uuid4().hex,
            **NOT_LOCATED,
        )

        capability_doc, capability_chunk = await chunk_on_new_document(
            uow,
            kind="capability_statement",
            filename="capability.pdf",
            text="Metro depot fit-out for Example Metro, 2019 to 2022.",
            organization_id=org,
            page_count=18,
            page_num=7,
        )
        project, _ = await uow.knowledge.create_past_project(
            organization_id=org,
            title="Metro depot fit-out",
            content_fingerprint=uuid.uuid4().hex,
            client_name="Example Metro",
            start_date=date(2019, 4, 1),
            end_date=date(2022, 3, 31),
            source_document_id=capability_doc.id,
            source_chunk_id=capability_chunk.id,
        )
        sheet_doc, sheet_chunk = await chunk_on_new_document(
            uow,
            kind="certification_documents",
            filename="certificates.xlsx",
            text="ISO 9001, issued by Example Registrar, valid from 2024-01-01 to 2099-12-31.",
            organization_id=org,
            sheet_name="Certificates",
        )
        certificate, _ = await uow.knowledge.create_certification(
            organization_id=org,
            title="ISO 9001",
            content_fingerprint=uuid.uuid4().hex,
            issuer="Example Registrar",
            valid_until=date(2099, 12, 31),
            source_document_id=sheet_doc.id,
            source_chunk_id=sheet_chunk.id,
        )
        word_doc, word_chunk = await chunk_on_new_document(
            uow,
            kind="capability_statement",
            filename="method-statement.docx",
            text="Our depot method follows a four-stage handover.",
            organization_id=org,
            heading_path=["3 Delivery", "3.4 Handover"],
        )
        capability, _ = await uow.knowledge.create_capability(
            organization_id=org,
            title="Depot handover",
            content_fingerprint=uuid.uuid4().hex,
            source_document_id=word_doc.id,
        )

        async def link(kind: str, **fields) -> str:
            row = await uow.compliance.create_evidence_link(
                tender_id=tender.id,
                source_kind=kind,
                content_fingerprint=uuid.uuid4().hex,
                verified=True,
                validity_status="valid",
                **fields,
            )
            await uow.compliance.link_evidence(entry.id, row.id)
            await uow.proposal.link_claim_evidence(claim.id, row.id)
            return str(row.id)

        ids = {
            "project": await link(
                "past_project",
                knowledge_item_id=project.id,
                source_chunk_id=capability_chunk.id,
                excerpt="Metro depot fit-out for Example Metro, 2019 to 2022.",
            ),
            "certificate": await link(
                "certification",
                knowledge_item_id=certificate.id,
                source_chunk_id=sheet_chunk.id,
                excerpt="ISO 9001, issued by Example Registrar.",
            ),
            "page": await link(
                "document_excerpt", source_chunk_id=requirement_chunk.id, excerpt="Clause 9."
            ),
            "headings": await link(
                "capability",
                knowledge_item_id=capability.id,
                source_chunk_id=word_chunk.id,
                excerpt="Our depot method follows a four-stage handover.",
            ),
            "no_chunk": await link(
                "capability", knowledge_item_id=capability.id, excerpt="Written by the service."
            ),
            "no_excerpt": await link("document_excerpt", source_chunk_id=word_chunk.id),
        }
        await uow.commit()
        return ids | {
            "compliance_id": str(entry.id),
            "claim_id": str(claim.id),
            "capability_document_id": str(capability_doc.id),
            "sheet_document_id": str(sheet_doc.id),
            "word_document_id": str(word_doc.id),
            "project_item_id": str(project.id),
            "certificate_item_id": str(certificate.id),
        }


def _assert_evidence(evidence: list[dict], seeded: dict[str, str]) -> None:
    assert all(set(entry) == EVIDENCE_FIELDS for entry in evidence)
    by_id = {entry["evidence_link_id"]: entry for entry in evidence}
    assert len(by_id) == len(evidence) == 6
    # Nothing here is need-to-know for the admin who asks.
    assert all(entry["text_withheld"] is False for entry in evidence)
    assert all(entry["text_restricted_to"] is None for entry in evidence)
    assert all(entry["contact_details_masked"] is False for entry in evidence)

    project = by_id[seeded["project"]]
    assert project["past_project"] == {
        "client_name": "Example Metro",
        "start_date": "2019-04-01",
        "end_date": "2022-03-31",
    }
    assert project["knowledge_item_id"] == seeded["project_item_id"]
    assert project["knowledge_item_title"] == "Metro depot fit-out"
    assert project["valid_until"] is None
    assert project["document_id"] == seeded["capability_document_id"]
    assert (project["document_kind"], project["document_filename"]) == (
        "capability_statement",
        "capability.pdf",
    )
    assert (project["page_num"], project["page_count"], project["sheet_name"]) == (7, 18, None)

    certificate = by_id[seeded["certificate"]]
    assert certificate["valid_until"] == "2099-12-31"
    assert certificate["past_project"] is None
    assert certificate["knowledge_item_id"] == seeded["certificate_item_id"]
    assert certificate["document_id"] == seeded["sheet_document_id"]
    assert (certificate["sheet_name"], certificate["page_num"], certificate["page_count"]) == (
        "Certificates",
        None,
        None,
    )
    assert certificate["validity_status"] == "valid"

    page = by_id[seeded["page"]]
    assert (page["document_kind"], page["page_num"], page["heading_path"]) == ("rfp", 3, [])
    assert (page["knowledge_item_id"], page["valid_until"], page["past_project"]) == (
        None,
        None,
        None,
    )
    assert page["excerpt"] == "Clause 9."

    headings = by_id[seeded["headings"]]
    assert headings["heading_path"] == ["3 Delivery", "3.4 Handover"]
    assert headings["document_id"] == seeded["word_document_id"]
    assert (headings["page_num"], headings["page_count"], headings["sheet_name"]) == (
        None,
        None,
        None,
    )
    assert headings["past_project"] is None

    no_chunk = by_id[seeded["no_chunk"]]
    assert no_chunk["excerpt"] == "Written by the service."
    for field in (
        "document_id",
        "document_filename",
        "document_kind",
        "page_num",
        "page_count",
        "sheet_name",
        "heading_path",
    ):
        assert no_chunk[field] is None, field
    assert no_chunk["knowledge_item_title"] == "Depot handover"

    no_excerpt = by_id[seeded["no_excerpt"]]
    assert no_excerpt["excerpt"] is None
    assert no_excerpt["text_withheld"] is False
    assert no_excerpt["document_id"] == seeded["word_document_id"]


@pytest.mark.asyncio
async def test_both_traces_serve_the_same_evidence_with_its_place_and_facts(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    seeded = await _traced(org_id)

    compliance = client.get(f"/compliance/{seeded['compliance_id']}/trace", headers=headers)
    claim = client.get(f"/proposal/claims/{seeded['claim_id']}/trace", headers=headers)

    assert compliance.status_code == 200, compliance.text
    assert claim.status_code == 200, claim.text
    _assert_evidence(compliance.json()["evidence"], seeded)
    _assert_evidence(claim.json()["evidence"], seeded)
    assert claim.json()["currently_in_scope_evidence"] == []

    def keyed(entries: list[dict]) -> dict[str, dict]:
        return {entry["evidence_link_id"]: entry for entry in entries}

    assert keyed(compliance.json()["evidence"]) == keyed(claim.json()["evidence"])
    # TenderOS's own answer is in effect, so its latest one cites the same.
    assert compliance.json()["automated_evidence"] == compliance.json()["evidence"]


@pytest.mark.asyncio
async def test_a_persons_proof_and_the_newer_one_are_served_apart(
    client: TestClient, register_actor
):
    """TenderOS answered after a person did, citing the certificate and the
    page. The person's answer rests on the certificate and the project."""
    headers, _, org_id = register_actor()
    seeded = await _traced(org_id)
    path = f"/compliance/{seeded['compliance_id']}"
    before = client.get(f"{path}/trace", headers=headers).json()["evidence"]
    own = {seeded["certificate"], seeded["project"]}
    newer = {seeded["certificate"], seeded["page"]}
    async with UnitOfWork() as uow:
        entry_id = uuid.UUID(seeded["compliance_id"])
        await uow.compliance.set_latest_evidence(
            entry_id, {uuid.UUID(link) for link in own}, in_effect=True
        )
        await uow.compliance.set_latest_evidence(
            entry_id, {uuid.UUID(link) for link in newer}, in_effect=False
        )
        await uow.commit()

    trace = client.get(f"{path}/trace", headers=headers).json()

    # Each entry as it was served before, in the same order.
    assert trace["evidence"] == [e for e in before if e["evidence_link_id"] in own]
    assert trace["automated_evidence"] == [e for e in before if e["evidence_link_id"] in newer]
