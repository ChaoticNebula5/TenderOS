"""PR 61: a bid with something in every file of its submission pack.

review_world's bid (a registered admin, one bid, one chunk every
requirement cites), optionally with the six-state bid's documents on it
(tests/six_state_bid.py), plus:

- one requirement, its compliance answer and one piece of evidence;
- one proposal section with one factual claim citing that evidence;
- one role with two people selected, one with a résumé in the library;
- one required document matched to a current document of the bid;
- one pricing workbook (the six-state bid brings its own).

Every file is uploaded through document_service, so its object is in the
test stack's S3.

And what every pack test does with it: build the pack as the worker does
(the request, then jobs.operations.run_operation), sign the bid off as the
gate route would record it, and open what was built.

Not a test module. Every value is fake, the people's names and details
included.
"""

import io
import uuid
import zipfile

import review_world
from botocore.exceptions import ClientError
from document_versions import pdf
from openpyxl import Workbook, load_workbook
from six_state_bid import build_six_state_bid
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.models.submission_pack import SubmissionPack
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    document_service,
    requirement_service,
    submission_pack_service,
)
from tenderos_backend.domain.services.requirement_service import wording_hash
from tenderos_backend.orchestration.gates import build_gate_payload
from tenderos_worker.jobs.operations import run_operation

PDF = "application/pdf"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
REQUIREMENT = "The bidder shall supply railway signals."
SECTION = "We are a fake signalling company.\n\nWe have delivered signals before."
CLAIM = "We have delivered signals before."
WAIVER_REASON = "Fake reason: the client accepted the open item in writing."
# sign_off's default basis: the one the bid gives now, as the route reads it.
NOW = object()


def workbook_bytes(rate: int = 1200) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Pricing"
    sheet["A1"], sheet["B1"] = "Fake engineer day rate", rate
    out = io.BytesIO()
    workbook.save(out)
    return out.getvalue()


async def upload(
    world: dict,
    filename: str,
    content: bytes,
    mime_type: str,
    kind: str | None,
    *,
    library: bool = False,
) -> uuid.UUID:
    document, is_new = await document_service.create_document(
        organization_id=world["org"],
        actor_user_id=world["actor"],
        filename=filename,
        content=content,
        mime_type=mime_type,
        tender_id=None if library else world["tender"],
        side="company" if library else "client",
        doc_type=kind,
        kind_chosen=kind is not None,
    )
    assert is_new
    return document.id


async def pack_world(monkeypatch=None, *, six_state: bool = False) -> dict:  # type: ignore[no-untyped-def]
    world: dict = await review_world.bid()
    if six_state:
        _, _, world["six"] = await build_six_state_bid(monkeypatch, (world["org"], world["tender"]))
    tag = uuid.uuid4().hex
    world["cover"] = await upload(
        world, "signed_cover_letter.pdf", pdf(f"cover {tag}"), PDF, "bidder_document"
    )
    if not six_state:
        world["workbook"] = await upload(
            world, "pricing.xlsx", workbook_bytes(), XLSX, "pricing_workbook"
        )
    resume_bytes = pdf(f"fake resume of Asha {tag}")
    world["resume"] = await upload(world, "asha_cv.pdf", resume_bytes, PDF, "resume", library=True)

    async with UnitOfWork() as uow:
        # The requirement, its answer, its evidence.
        requirement = await uow.requirements.create(
            tender_id=world["tender"],
            display_code="TEC-001",
            requirement_text=REQUIREMENT,
            normalized_text=REQUIREMENT.lower(),
            category="technical",
            mandatory=True,
            source_chunk_id=world["chunk"],
            content_fingerprint=uuid.uuid4().hex,
        )
        entry = await uow.compliance.create_compliance_entry(
            requirement.id,
            "fully_compliant",
            "Signals were supplied on two earlier projects.",
            analysed_text_hash=wording_hash(REQUIREMENT),
        )
        link = await uow.compliance.create_evidence_link(
            world["tender"], "document_excerpt", uuid.uuid4().hex, source_chunk_id=world["chunk"]
        )
        await uow.compliance.link_evidence(entry.id, link.id)

        # The proposal and its claim.
        section = await uow.proposal.create_proposal_section(
            world["tender"], "Company Overview", content=SECTION
        )
        claim = await uow.proposal.create_proposal_claim(
            section.id,
            CLAIM,
            "experience",
            True,
            "grounded",
            uuid.uuid4().hex,
            position_status="located",
            span_start=SECTION.index(CLAIM),
            span_end=SECTION.index(CLAIM) + len(CLAIM),
        )
        await uow.proposal.link_claim_evidence(claim.id, link.id)

        # The team: Asha with a résumé, Ravi without.
        asha, _ = await uow.knowledge.create_employee(
            world["org"],
            "Asha Rao",
            uuid.uuid4().hex,
            "Asha Rao",
            employee_code="E-1",
            email="asha.fake@example.com",
            current_title="Project Manager",
            professional_location="Fake City",
            years_experience=12,
            resume_document_id=world["resume"],
        )
        ravi, _ = await uow.knowledge.create_employee(
            world["org"], "Ravi Iyer", uuid.uuid4().hex, "Ravi Iyer"
        )
        role = await uow.talent.create_role_requirement(
            world["tender"],
            "Project Manager",
            uuid.uuid4().hex,
            min_experience_years=10,
            required_skills=["PMP"],
        )
        for person in (asha, ravi):
            match = await uow.talent.create_role_match(role.id, person.id)
            await uow.talent.update_role_match(match.id, human_selected=True)

        item = await uow.requirements.create_submission_item(
            world["tender"], "Signed cover letter", True, uuid.uuid4().hex
        )
        await uow.commit()

    await requirement_service.patch_submission_item(
        item.id, world["org"], world["actor"], "present", world["cover"]
    )
    world |= {
        "requirement": requirement.id,
        "entry": entry.id,
        "link": link.id,
        "section": section.id,
        "claim": claim.id,
        "asha": asha.id,
        "ravi": ravi.id,
        "role": role.id,
        "item": item.id,
        "resume_bytes": resume_bytes,
    }
    return world


async def build(world: dict) -> AsyncOperation:
    """Ask for the pack as the bid's admin and run the build as the worker
    does. Returns the operation as it ended."""
    requested = await submission_pack_service.request_submission_pack(
        world["tender"], world["org"], world["actor"]
    )
    await run_operation(str(requested.operation.id))
    async with UnitOfWork() as uow:
        ended = await uow.operations.get(requested.operation.id)
    assert ended is not None
    return ended


async def new_run(world: dict) -> uuid.UUID:
    """A new workflow run of the bid, in a transaction of its own (so its
    created_at is later than every earlier run's)."""
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=world["tender"], prompt_bundle_version="test", model_config={}
        )
        await uow.commit()
    return run.id


async def sign_off(
    world: dict,
    *,
    basis: object = NOW,
    waived_blockers: list[dict] | None = None,
    run_id: uuid.UUID | None = None,
) -> uuid.UUID:
    """The bid's sign-off, approved by the world's admin, on a new run (or
    `run_id`'s): a final_readiness gate whose decision payload has the keys
    gate_service writes. `basis`: the pack basis it records (the bid's now
    by default; None leaves the key out, as a sign-off approved before PR 61
    has it). `waived_blockers`: the approval waived these."""
    recorded = basis
    if basis is NOW:
        recorded = await submission_pack_service.pack_basis_now(world["tender"])
    run = run_id or await new_run(world)
    gate_id = uuid.uuid4()
    payload: dict = {
        "decision": "approve",
        "notes": WAIVER_REASON if waived_blockers else None,
        "waived": bool(waived_blockers),
    }
    if waived_blockers:
        payload["waived_blockers"] = waived_blockers
    if recorded is not None:
        payload["pack_basis"] = recorded
    async with UnitOfWork() as uow:
        await uow.gates.create(
            gate_id=gate_id,
            tender_id=world["tender"],
            workflow_run_id=run,
            gate_key="final_readiness:plan-0",
            gate_type="final_readiness",
            request_payload=build_gate_payload(
                gate_id,
                "final_readiness",
                run,
                targets=[],
                summary={"ready": True, "blockers": [], "counts": None, "degraded_stages": []},
            ),
        )
        decided = await uow.gates.record_decision(gate_id, world["actor"], "approved", payload)
        assert decided is not None
        # Approving the sign-off ends its run, so a later run may start.
        await uow.workflow.update_run_status(run, "completed")
        await uow.commit()
    return gate_id


async def pack_row(world: dict) -> SubmissionPack | None:
    async with UnitOfWork() as uow:
        return await uow.submission_packs.get(world["tender"])


async def object_exists(key: str) -> bool:
    """Whether the test stack's S3 holds `key` (False only for "not there")."""
    try:
        await storage.get(key)
    except ClientError as exc:
        assert exc.response.get("Error", {}).get("Code") in ("404", "NoSuchKey"), exc
        return False
    return True


async def pack_zip(world: dict) -> zipfile.ZipFile:
    """The bid's pack, read whole from storage."""
    row = await pack_row(world)
    assert row is not None, "no pack was published"
    return zipfile.ZipFile(io.BytesIO(await storage.get(row.storage_key)))


def sheet_rows(pack: zipfile.ZipFile, name: str, sheet: str) -> list[tuple]:
    """One sheet of one of the pack's workbooks, header row first."""
    workbook = load_workbook(io.BytesIO(pack.read(name)), read_only=True)
    return [tuple(row) for row in workbook[sheet].iter_rows(values_only=True)]


def about_text(pack: zipfile.ZipFile) -> str:
    return pack.read("internal-about-this-pack.txt").decode("utf-8")
