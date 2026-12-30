"""PR 53 (decision 0149): each read that gained citations costs the same
number of SQL statements for 3 rows as for 30.

- The requirements list: the rows, the citation order, the cited chunks with
  their documents. Three statements, whatever the count.
- The roles list: the rows, their source chunks with their documents.
- The submission items list: the rows in the tender's order, their source
  chunks with their documents. Neither statement reads a chunk's text.
- The compliance trace and the claim trace: the evidence links with their
  chunks, documents, items and past projects in one statement, their
  validity in one, and the stored emails to mask in one. Before PR 53 each
  trace read up to four statements per link.

Every row is on its own document, and every evidence link has its own
employee and resume, so a query per row, per document or per person would
grow with the count. The traces are called as a commercial reviewer, who
reads resumes masked, so the statement that reads the stored emails is in
the count too. Counted on the app's engine with before_cursor_execute, as
test_bid_history_query_count.py counts.

The claim's section name matches no template, so the claim trace's "in
scope now" read (drafting's own _build_grounded_context, which PR 53 does
not change and which grows with the bid: KNOWN_LIMITATIONS) is not called.
"""

import uuid
from dataclasses import dataclass

import pytest
from claim_rows import NOT_LOCATED
from fastapi.testclient import TestClient
from sqlalchemy import event
from tenderos_backend.db import session as db_session
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.unit_of_work import UnitOfWork


@dataclass(frozen=True)
class Counted:
    tender_id: uuid.UUID
    compliance_id: uuid.UUID
    claim_id: uuid.UUID


async def _bid_with(org_id: str, rows: int) -> Counted:
    """A bid with `rows` requirements (each citing two chunks on two
    documents of its own), `rows` roles and `rows` submission items (each
    with its own source), and one compliance entry and one claim holding
    `rows` evidence links, each a different employee's resume."""
    org = uuid.UUID(org_id)
    async with UnitOfWork() as uow:
        tender = Tender(organization_id=org, name="Counted bid")
        uow.session.add(tender)
        await uow.session.flush()

        async def chunk_on_new_document(scope: dict, kind: str, name: str, text: str, **place):
            document = await uow.documents.create(
                side="client" if "tender_id" in scope else "company",
                doc_type=kind,
                filename=name,
                storage_key=f"test/{uuid.uuid4().hex}/{name}",
                sha256=uuid.uuid4().hex,
                mime_type="application/pdf",
                file_size_bytes=1,
                **scope,
            )
            chunk = await uow.documents.create_chunk(
                document_id=document.id,
                chunk_index=0,
                chunk_text=text,
                normalized_text=text.lower(),
                content_hash=uuid.uuid4().hex,
                **place,
            )
            return document, chunk

        first_chunk = None
        for i in range(rows):
            _, primary = await chunk_on_new_document(
                {"tender_id": tender.id}, "rfp", f"rfp-{i}.pdf", f"Clause {i}.", page_num=i + 1
            )
            _, second = await chunk_on_new_document(
                {"tender_id": tender.id}, "annexure", f"annexure-{i}.docx", f"Annexure {i}."
            )
            first_chunk = first_chunk or primary
            requirement = await uow.requirements.create(
                tender_id=tender.id,
                display_code=f"REQ-{i:03d}",
                requirement_text=f"Requirement {i}.",
                normalized_text=f"requirement {i}.",
                category="technical",
                mandatory=True,
                source_chunk_id=primary.id,
                content_fingerprint=uuid.uuid4().hex,
            )
            await uow.requirements.add_citation(requirement.id, second.id)
            await uow.talent.create_role_requirement(
                tender_id=tender.id,
                role_name=f"Role {i}",
                content_fingerprint=uuid.uuid4().hex,
                source_chunk_id=primary.id,
            )
            await uow.requirements.create_submission_item(
                tender.id, f"Form {i}", True, uuid.uuid4().hex, source_chunk_id=primary.id
            )

        assert first_chunk is not None
        traced = await uow.requirements.create(
            tender_id=tender.id,
            display_code="REQ-TRACE",
            requirement_text="The team shall have metro experience.",
            normalized_text="the team shall have metro experience.",
            category="experience",
            mandatory=True,
            source_chunk_id=first_chunk.id,
            content_fingerprint=uuid.uuid4().hex,
        )
        entry = await uow.compliance.create_compliance_entry(
            requirement_id=traced.id, status="not_reviewed"
        )
        section = await uow.proposal.create_proposal_section(
            tender_id=tender.id, section_name="A section no template names", content="Text."
        )
        claim = await uow.proposal.create_proposal_claim(
            section_id=section.id,
            claim_text="Our team has metro experience.",
            claim_type="capability",
            is_factual=True,
            grounding_status="grounded",
            content_fingerprint=uuid.uuid4().hex,
            **NOT_LOCATED,
        )
        for i in range(rows):
            email = f"person{i}@example.test"
            text = f"Engineer {i}. {email}. Ten years on metro depots."
            resume, resume_chunk = await chunk_on_new_document(
                {"organization_id": org}, "resume", f"resume-{i}.pdf", text, page_num=1
            )
            item, _employee = await uow.knowledge.create_employee(
                organization_id=org,
                name=f"Engineer {i}",
                content_fingerprint=uuid.uuid4().hex,
                title=f"Engineer {i}",
                email=email,
                resume_document_id=resume.id,
                source_document_id=resume.id,
            )
            link = await uow.compliance.create_evidence_link(
                tender_id=tender.id,
                source_kind="employee",
                content_fingerprint=uuid.uuid4().hex,
                knowledge_item_id=item.id,
                source_chunk_id=resume_chunk.id,
                excerpt=text,
                verified=True,
                validity_status="valid",
            )
            await uow.compliance.link_evidence(entry.id, link.id)
            await uow.proposal.link_claim_evidence(claim.id, link.id)
        await uow.commit()
        return Counted(tender_id=tender.id, compliance_id=entry.id, claim_id=claim.id)


def _counted_get(client: TestClient, path: str, headers: dict) -> tuple[object, int]:
    """(the response's JSON, how many statements were sent) for one GET."""
    body, statements = _statements_of_get(client, path, headers)
    return body, len(statements)


def _statements_of_get(client: TestClient, path: str, headers: dict) -> tuple[object, list[str]]:
    """(the response's JSON, the statements sent) for one GET."""
    statements: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    # The route tests' conftest swaps the app's engine for a NullPool one at
    # run time, so it is read here, not imported.
    app_engine = db_session.engine.sync_engine
    event.listen(app_engine, "before_cursor_execute", _record)
    try:
        response = client.get(path, headers=headers)
    finally:
        event.remove(app_engine, "before_cursor_execute", _record)
    assert response.status_code == 200, response.text
    return response.json(), statements


def _reviewer(register_actor, add_member_with_role) -> tuple[dict, str]:
    """A commercial reviewer's headers and their organization: a role that
    reads resumes masked, so masking's own statement is counted."""
    admin_headers, _, org_id = register_actor()
    email = f"{uuid.uuid4()}@example.com"
    headers, _, _ = register_actor(email=email)
    add_member_with_role(admin_headers, org_id, email, "commercial_reviewer")
    return headers, org_id


@pytest.mark.asyncio
async def test_the_requirements_list_costs_the_same_for_3_as_for_30(
    client: TestClient, register_actor, add_member_with_role
):
    counts = {}
    for rows in (3, 30):
        headers, org_id = _reviewer(register_actor, add_member_with_role)
        seeded = await _bid_with(org_id, rows)
        body, statements = _counted_get(
            client, f"/tenders/{seeded.tender_id}/requirements", headers
        )
        assert len(body) == rows + 1
        # Every requirement has its places: its own two documents for the
        # counted rows, in order, and no text.
        cited = [r for r in body if r["display_code"] != "REQ-TRACE"]
        assert all(len(r["citations"]) == 2 for r in cited)
        assert all(
            [c["document_kind"] for c in r["citations"]] == ["rfp", "annexure"] for r in cited
        )
        assert len({c["document_id"] for r in cited for c in r["citations"]}) == 2 * rows
        counts[rows] = statements
    assert counts[30] == counts[3], counts


@pytest.mark.asyncio
async def test_the_roles_list_costs_the_same_for_3_as_for_30(
    client: TestClient, register_actor, add_member_with_role
):
    counts = {}
    for rows in (3, 30):
        headers, org_id = _reviewer(register_actor, add_member_with_role)
        seeded = await _bid_with(org_id, rows)
        body, statements = _counted_get(client, f"/tenders/{seeded.tender_id}/roles", headers)
        assert len(body) == rows
        assert all(r["source"] is not None and r["source"]["text"] for r in body)
        assert len({r["source"]["document_id"] for r in body}) == rows
        counts[rows] = statements
    assert counts[30] == counts[3], counts


@pytest.mark.asyncio
async def test_the_submission_items_list_costs_the_same_for_3_as_for_30_and_reads_no_text(
    client: TestClient, register_actor, add_member_with_role
):
    counts = {}
    for rows in (3, 30):
        headers, org_id = _reviewer(register_actor, add_member_with_role)
        seeded = await _bid_with(org_id, rows)
        body, statements = _statements_of_get(
            client, f"/tenders/{seeded.tender_id}/submission-items", headers
        )
        assert len(body) == rows
        assert len({item["location"]["document_id"] for item in body}) == rows
        counts[rows] = len(statements)
        # The rows in their order, and their places: two, and neither asks
        # for a chunk's text.
        on_chunks = [sql for sql in statements if "document_chunks" in sql]
        assert len(on_chunks) == 2, on_chunks
        assert not [sql for sql in on_chunks if "_text" in sql], on_chunks
    assert counts[30] == counts[3], counts


def _assert_masked_evidence(evidence: list[dict], rows: int) -> None:
    """Every link is there, each with its own resume and employee, and each
    read masked: so the emails statement ran and found each person's."""
    assert len(evidence) == rows
    assert len({e["document_id"] for e in evidence}) == rows
    assert len({e["knowledge_item_id"] for e in evidence}) == rows
    assert all(e["document_kind"] == "resume" and e["page_num"] == 1 for e in evidence)
    assert all(e["contact_details_masked"] for e in evidence)
    assert all("@example.test" not in e["excerpt"] for e in evidence)
    assert all(e["validity_status"] == "valid" for e in evidence)


@pytest.mark.asyncio
async def test_the_compliance_trace_costs_the_same_for_3_links_as_for_30(
    client: TestClient, register_actor, add_member_with_role
):
    counts = {}
    for rows in (3, 30):
        headers, org_id = _reviewer(register_actor, add_member_with_role)
        seeded = await _bid_with(org_id, rows)
        body, statements = _counted_get(
            client, f"/compliance/{seeded.compliance_id}/trace", headers
        )
        _assert_masked_evidence(body["evidence"], rows)
        _assert_masked_evidence(body["automated_evidence"], rows)
        counts[rows] = statements
    assert counts[30] == counts[3], counts


@pytest.mark.asyncio
async def test_the_claim_trace_costs_the_same_for_3_cited_links_as_for_30(
    client: TestClient, register_actor, add_member_with_role
):
    counts = {}
    for rows in (3, 30):
        headers, org_id = _reviewer(register_actor, add_member_with_role)
        seeded = await _bid_with(org_id, rows)
        body, statements = _counted_get(
            client, f"/proposal/claims/{seeded.claim_id}/trace", headers
        )
        _assert_masked_evidence(body["evidence"], rows)
        assert body["currently_in_scope_evidence"] == []
        assert body["section_is_data_gated"] is False
        counts[rows] = statements
    assert counts[30] == counts[3], counts
