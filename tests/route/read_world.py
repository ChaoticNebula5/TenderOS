"""PR 47: one organization with a member of every role, and one bid holding a
row behind every read route, for the read-access matrix and the personal
details tests.

Rows are made through the repositories, the way the other route tests seed
theirs, except the tender documents, which go through the real upload route
(a requirement needs a real chunk, and a chunk a real document). The graph is
projected and a readiness report generated, so the graph and readiness reads
answer 200 for a permitted role rather than 409 or 404: a read that fails in
its body for every role would hide a missing permission behind its own error.
"""

import hashlib
import io
import uuid
from dataclasses import dataclass

import docx
from claim_rows import NOT_LOCATED
from fastapi.testclient import TestClient
from readiness_facts import project_and_review
from tenderos_backend.core.enums import Role
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    knowledge_service,
    readiness_service,
    submission_pack_service,
)
from tenderos_backend.orchestration.gates import build_gate_payload

# Every role there is, from the enum: which roles exist is not a permission.
# A role added later gets a member here and is called on every read, so the
# matrix fails until someone decides what it may read. Who may read what (the
# matrix's need-to-know sets) is written out by hand and never derived.
ROLES: tuple[str, ...] = tuple(role.value for role in Role)


@dataclass(frozen=True)
class ReadWorld:
    org_id: str
    admin_user_id: str
    # role -> that member's Authorization headers
    headers: dict[str, dict[str, str]]
    tender_id: str
    document_id: str
    requirement_id: str
    compliance_id: str
    role_id: str
    section_id: str
    claim_id: str
    run_id: str
    gate_id: str
    redteam_operation_id: str
    proposal_operation_id: str
    commercial_operation_id: str
    # PR 56: a queued check of the requirement and a queued re-run for the
    # capability. And a queued check of the requirement against its page: the
    # three kinds of operation that have a target.
    compliance_check_operation_id: str
    reanalysis_rerun_operation_id: str
    requirement_check_operation_id: str
    # PR 61: a queued submission pack build. The world's users only read, so
    # the document writes it refuses while queued are never tried here.
    submission_pack_operation_id: str
    employee_id: str
    resume_project_id: str
    capability_id: str
    resume_document_id: str
    # An import of the capability statement, and one of people's resumes.
    batch_id: str
    people_batch_id: str
    # One of the company's money papers in the library, with a file behind it.
    accounts_document_id: str
    # PR 54: a pricing workbook on the bid with a file behind it, and the
    # bid's pricing sheet.
    workbook_document_id: str
    pricing_document_id: str


def _docx_bytes(text: str) -> bytes:
    document = docx.Document()
    document.add_paragraph(text)
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


def _upload_tender_document(client: TestClient, headers: dict, tender_id: str) -> str:
    response = client.post(
        f"/tenders/{tender_id}/documents",
        files={
            "file": (
                "rfp.docx",
                _docx_bytes("Bidders must hold a valid tax clearance certificate."),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
        },
        headers=headers,
    )
    # 202: the upload is stored and its parse queued.
    assert response.status_code == 202, response.text
    return response.json()["id"]


async def _org_document(org_id: uuid.UUID, doc_type: str, filename: str) -> uuid.UUID:
    """An organization-scoped document of `doc_type` (a resume or a
    capability statement), for a knowledge item to name as its source. PR
    54: a small file is stored behind it, so the file route has bytes to
    send for the matrix's resume row."""
    return await _stored_document(doc_type, filename, organization_id=org_id)


_FILE_BYTES = b"%PDF-1.7\nread world file\n%%EOF\n"
# PR 61: an empty zip (its end-of-central-directory record alone).
_PACK_BYTES = b"PK\x05\x06" + bytes(18)


async def _stored_document(
    doc_type: str,
    filename: str,
    *,
    organization_id: uuid.UUID | None = None,
    tender_id: uuid.UUID | None = None,
    parse_status: str | None = None,
) -> uuid.UUID:
    """A document row with a real object behind it, on the bid or in the
    library (exactly one of the two ids)."""
    key = f"test/{uuid.uuid4().hex}/{filename}"
    await storage.put(key, _FILE_BYTES)
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            organization_id=organization_id,
            tender_id=tender_id,
            side="client" if tender_id is not None else "company",
            doc_type=doc_type,
            filename=filename,
            mime_type="application/pdf",
            file_size_bytes=len(_FILE_BYTES),
            storage_key=key,
            sha256=uuid.uuid4().hex,
        )
        if parse_status is not None:
            await uow.documents.update_parse_status(document.id, parse_status)
        await uow.commit()
        return document.id


async def build_read_world(client: TestClient, register_actor, add_member_with_role) -> ReadWorld:
    admin_headers, admin_user_id, org_id = register_actor()
    headers = {"admin": admin_headers}
    for role in ROLES:
        if role == "admin":
            continue
        email = f"{uuid.uuid4()}@example.com"
        member_headers, _, _ = register_actor(email=email)
        add_member_with_role(admin_headers, org_id, email, role)
        headers[role] = member_headers

    tender = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Read Matrix Bid"}, headers=admin_headers
    )
    assert tender.status_code == 201, tender.text
    tender_id = tender.json()["id"]
    document_id = _upload_tender_document(client, admin_headers, tender_id)

    org = uuid.UUID(org_id)
    tender_uuid = uuid.UUID(tender_id)
    resume_document_id = await _org_document(org, "resume", "dana-whitfield.pdf")
    capability_document_id = await _org_document(org, "capability_statement", "capability.pdf")
    accounts_document_id = await _org_document(org, "audited_accounts", "accounts.pdf")
    # PR 54: a pricing workbook's file on the bid, for the matrix's file
    # row. Parsed, so it adds no "not parsed" blocker; extraction never
    # reads its kind, so it adds no "not read" one either.
    workbook_document_id = await _stored_document(
        "pricing_workbook", "rates.xlsx", tender_id=tender_uuid, parse_status="parsed"
    )

    async with UnitOfWork() as uow:
        chunk = await uow.documents.create_chunk(
            document_id=uuid.UUID(document_id),
            chunk_index=0,
            chunk_text="Bidders must hold a valid tax clearance certificate.",
            normalized_text="bidders must hold a valid tax clearance certificate.",
            content_hash=uuid.uuid4().hex,
        )
        requirement = await uow.requirements.create(
            tender_id=tender_uuid,
            display_code="REQ-001",
            requirement_text="Bidders must hold a valid tax clearance certificate.",
            normalized_text="bidders must hold a valid tax clearance certificate.",
            category="eligibility",
            mandatory=True,
            source_chunk_id=chunk.id,
            content_fingerprint=uuid.uuid4().hex,
        )
        entry = await uow.compliance.create_compliance_entry(
            requirement_id=requirement.id, status="not_reviewed"
        )

        employee_item, employee = await uow.knowledge.create_employee(
            organization_id=org,
            name="Dana Whitfield",
            content_fingerprint=uuid.uuid4().hex,
            title="Dana Whitfield",
            email="dana@example.com",
            current_title="Site lead",
            professional_location="Pune",
            resume_document_id=resume_document_id,
            source_document_id=resume_document_id,
        )
        # Verified and bid-eligible, so the employee list returns her too.
        employee.eligible_for_bid = True
        employee.profile_review_status = "verified"
        resume_project, _project = await uow.knowledge.create_past_project(
            organization_id=org,
            title="Metro depot fit-out",
            content_fingerprint=uuid.uuid4().hex,
            client_name="Example Metro",
            description="Read from the resume.",
            source_document_id=resume_document_id,
            source_chunk_id=None,
        )
        capability, _capability = await uow.knowledge.create_capability(
            organization_id=org,
            title="Tunnel ventilation",
            content_fingerprint=uuid.uuid4().hex,
            source_document_id=capability_document_id,
        )

        role = await uow.talent.create_role_requirement(
            tender_id=tender_uuid, role_name="Site lead", content_fingerprint=uuid.uuid4().hex
        )
        await uow.talent.create_role_match(role.id, employee_item.id, score=0.5)

        section = await uow.proposal.create_proposal_section(
            tender_id=tender_uuid, section_name="Approach", content="We will deliver."
        )
        claim = await uow.proposal.create_proposal_claim(
            section_id=section.id,
            claim_text="We will deliver.",
            claim_type="capability",
            is_factual=False,
            grounding_status="not_required",
            content_fingerprint=uuid.uuid4().hex,
            **NOT_LOCATED,
        )

        await uow.redteam.create_finding(
            tender_id=tender_uuid,
            target_type="proposal_claim",
            target_id=claim.id,
            finding_category="unsupported_claim",
            severity="major",
            finding_text="Claim asserts a certification with no cited evidence.",
            violated_condition="claim.grounding_status == 'unsupported'",
            content_fingerprint=uuid.uuid4().hex,
        )
        pricing_document = await uow.commercial.create_pricing_document(
            tender_id=tender_uuid, document_id=uuid.UUID(document_id), sheet_name="Schedule"
        )
        await uow.commercial.create_pricing_finding(
            tender_id=tender_uuid,
            finding_type="wrong_total",
            note="Line total mismatch.",
            content_fingerprint=uuid.uuid4().hex,
            severity="major",
        )

        run = await uow.workflow.create_run(
            tender_id=tender_uuid, prompt_bundle_version="test", model_config={}
        )
        gate_id = uuid.uuid4()
        await uow.gates.create(
            gate_id=gate_id,
            tender_id=tender_uuid,
            workflow_run_id=run.id,
            gate_key="requirement_review:plan-0",
            gate_type="requirement_review",
            request_payload=build_gate_payload(
                gate_id,
                "requirement_review",
                run.id,
                targets=[],
                summary={
                    "requirement_count": 1,
                    "mandatory_count": 1,
                    "unverified_mandatory_count": 1,
                    "submission_item_count": 0,
                    "clarification_count": 0,
                },
            ),
        )

        operations = {}
        for kind in (
            "redteam_run",
            "proposal_generation",
            "commercial_validation",
            "submission_pack",
        ):
            operation = await uow.operations.create_queued(
                org, tender_uuid, kind, uuid.UUID(admin_user_id)
            )
            assert operation is not None
            operations[kind] = str(operation.id)
        for kind, target_id in (
            ("compliance_check", requirement.id),
            ("reanalysis_rerun", capability.id),
            ("requirement_check", requirement.id),
        ):
            operation = await uow.operations.create_queued(
                org, tender_uuid, kind, uuid.UUID(admin_user_id), target_id
            )
            assert operation is not None
            operations[kind] = str(operation.id)

        await uow.knowledge.upsert_selection(
            tender_uuid, capability.id, True, uuid.UUID(admin_user_id)
        )
        await uow.commit()

    batch = await knowledge_service.create_import_batch(
        org, "manual", None, uuid.UUID(admin_user_id)
    )
    people_batch = await knowledge_service.create_import_batch(
        org, "bulk_resumes", None, uuid.UUID(admin_user_id)
    )

    await project_and_review(tender_uuid)
    await readiness_service.evaluate_readiness(tender_uuid)

    # PR 61: a stored pack with a real object behind it, so both pack reads
    # answer 200 for a permitted role. Written as the queued build's row
    # rather than built: the world's files carry made-up hashes, which a
    # real build refuses (PACK_FILE_MISSING).
    pack_operation = uuid.UUID(operations["submission_pack"])
    pack_key = submission_pack_service.pack_storage_key(tender_uuid, pack_operation)
    await storage.put(pack_key, _PACK_BYTES)
    pack_basis = await submission_pack_service.pack_basis_now(tender_uuid)
    async with UnitOfWork() as uow:
        await uow.submission_packs.replace(
            tender_uuid,
            operation_id=pack_operation,
            built_by=uuid.UUID(admin_user_id),
            storage_key=pack_key,
            file_size_bytes=len(_PACK_BYTES),
            sha256=hashlib.sha256(_PACK_BYTES).hexdigest(),
            state="not_signed_off",
            sign_off_gate_id=None,
            basis=pack_basis,
            basis_hash=pack_basis["hash"],
            changed_files=[],
            manifest=[],
        )
        await uow.commit()

    return ReadWorld(
        org_id=org_id,
        admin_user_id=admin_user_id,
        headers=headers,
        tender_id=tender_id,
        document_id=document_id,
        requirement_id=str(requirement.id),
        compliance_id=str(entry.id),
        role_id=str(role.id),
        section_id=str(section.id),
        claim_id=str(claim.id),
        run_id=str(run.id),
        gate_id=str(gate_id),
        redteam_operation_id=operations["redteam_run"],
        proposal_operation_id=operations["proposal_generation"],
        commercial_operation_id=operations["commercial_validation"],
        compliance_check_operation_id=operations["compliance_check"],
        reanalysis_rerun_operation_id=operations["reanalysis_rerun"],
        requirement_check_operation_id=operations["requirement_check"],
        submission_pack_operation_id=operations["submission_pack"],
        employee_id=str(employee_item.id),
        resume_project_id=str(resume_project.id),
        capability_id=str(capability.id),
        resume_document_id=str(resume_document_id),
        batch_id=str(batch.id),
        people_batch_id=str(people_batch.id),
        accounts_document_id=str(accounts_document_id),
        workbook_document_id=str(workbook_document_id),
        pricing_document_id=str(pricing_document.id),
    )
