"""PR 57: what is priced is decided by a document's kind, now.

Before PR 57 every .xlsx on a bid was priced, whatever it was. Now:

- commercial validation prices a document whose kind is pricing_workbook
  (and whose file the reader opens), and nothing else;
- a workbook given another kind keeps its stored sheets and findings, but
  they stop counting. The rule is not stored anywhere: the repository's two
  list methods ask the document's kind at every read
  (CommercialRepository.list_pricing_documents_for_tender and
  list_pricing_findings_for_tender), so every reader of a bid's pricing
  changes at once, and changes back when the kind returns;
- a finding counts when every sheet it names counts. A cross-sheet finding
  names two, so it goes when either workbook is re-kinded.

The readers asserted here, each through its own function: the pricing read,
readiness, the commercial gate's counts, the final check, and drafting.
PR 57b adds the commercial gate node itself, which builds its target list
from the same repository method before its graph interrupt (the interrupt
is patched to answer at once, as test_orchestration_nodes.py does).

PR 57b: a replaced workbook stops counting the same way. The two list
methods ask that the sheet's document is current as well as a workbook, so
every reader and the gate drop the old version's sheets and findings, and a
finding on the old version can no longer be resolved.

The two workbooks are data/synthetic/tender_a's: four findings on the first,
three on the second, one across both. Every value is fake.
"""

import io
import uuid
from pathlib import Path

import pytest
import review_world
from openpyxl import Workbook
from sqlalchemy import func, select
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.commercial import FindingExplanation
from tenderos_backend.db.models.commercial import PricingDocument, PricingFinding
from tenderos_backend.db.models.workflow import ApprovalGate
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.readiness_blockers import UNAPPROVED_REQUIRED_COMMERCIAL_ITEM
from tenderos_backend.domain.services import (
    commercial_service,
    document_service,
    gate_summary_service,
    proposal_service,
    readiness_service,
    redteam_checks,
)
from tenderos_backend.orchestration.nodes import commercial

pytestmark = pytest.mark.asyncio

FIXTURES_DIR = Path(__file__).resolve().parent.parent.parent / "data" / "synthetic" / "tender_a"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
FIRST, SECOND = "pricing_schedule_1.xlsx", "pricing_schedule_2.xlsx"
ON_FIRST, ON_SECOND, ACROSS = 4, 3, 1
CROSS = "cross_doc_mismatch"


def _explainer() -> FakeLLMClient:
    client = FakeLLMClient()
    client.script(
        "commercial_explanation",
        FindingExplanation,
        [
            FindingExplanation(severity="major", explanation="A pricing check found this.")
            for _ in range(ON_FIRST + ON_SECOND + ACROSS)
        ],
    )
    return client


async def _upload(world: dict, filename: str, kind: str | None = None) -> uuid.UUID:
    document, _ = await document_service.create_document(
        tender_id=world["tender"],
        organization_id=world["org"],
        actor_user_id=world["actor"],
        filename=filename,
        content=(FIXTURES_DIR / filename).read_bytes(),
        mime_type=XLSX,
        doc_type=kind,
        kind_chosen=kind is not None,
    )
    return document.id


async def _set_kind(world: dict, document_id: uuid.UUID, kind: str) -> None:
    changed = await document_service.set_document_kind(
        document_id, world["org"], world["actor"], kind, may_leave=lambda _kind: True
    )
    assert changed is not None and changed.doc_type == kind


async def _stored(tender_id: uuid.UUID) -> tuple[list[PricingDocument], list[PricingFinding]]:
    """Every sheet and finding row of the bid, straight from the tables:
    what is stored, whatever counts."""
    async with get_session() as session:
        sheets = await session.execute(
            select(PricingDocument).where(PricingDocument.tender_id == tender_id)
        )
        findings = await session.execute(
            select(PricingFinding).where(PricingFinding.tender_id == tender_id)
        )
        return list(sheets.scalars().all()), list(findings.scalars().all())


async def _two_workbooks_validated(world: dict) -> dict[str, uuid.UUID]:
    """Both workbooks uploaded and validated. Returns each document's id and
    its one sheet's id."""
    first = await _upload(world, FIRST)
    second = await _upload(world, SECOND)
    found = await commercial_service.evaluate_commercial_for_tender(
        _explainer(), "fake-model", world["tender"]
    )
    assert len(found) == ON_FIRST + ON_SECOND + ACROSS
    sheets, _ = await _stored(world["tender"])
    by_document = {sheet.document_id: sheet.id for sheet in sheets}
    assert set(by_document) == {first, second}, "one sheet in each workbook"
    return {
        "first": first,
        "second": second,
        "first_sheet": by_document[first],
        "second_sheet": by_document[second],
    }


async def _every_reader(tender_id: uuid.UUID) -> dict[str, object]:
    """What each reader of a bid's pricing says now."""
    sheets = await commercial_service.list_priced_sheets_for_tender(tender_id)
    findings = await commercial_service.list_pricing_findings_for_tender(tender_id)
    readiness = await readiness_service.evaluate_readiness(tender_id)
    async with UnitOfWork() as uow:
        gate = await gate_summary_service.commercial_approval_summary(uow, tender_id)
        final_check = await redteam_checks.check_commercial_findings(uow, tender_id)
        drafting = await proposal_service._facts_from_pricing(uow, tender_id, start_index=1)
    return {
        "pricing read: sheets": {sheet.pricing_document.id for sheet in sheets},
        "pricing read: findings": {finding.id for finding in findings},
        "readiness: open findings": readiness.counts["commercial_findings_open"],
        "readiness: blocked on": {
            blocker["target_id"]
            for blocker in readiness.blockers
            if blocker["category"] == UNAPPROVED_REQUIRED_COMMERCIAL_ITEM
        },
        "gate: findings": gate["finding_count"],
        "gate: pending": gate["pending_count"],
        "final check: findings": {draft.target_id for draft in final_check},
        "drafting: facts": len(drafting),
    }


async def test_a_spreadsheet_is_priced_only_when_its_kind_is_pricing_workbook():
    """The old rule priced every .xlsx. An annexure that happens to be a
    spreadsheet is tender text, not prices."""
    world = await review_world.bid()
    annexure = await _upload(world, FIRST, kind="annexure")
    workbook = await _upload(world, SECOND)
    client = _explainer()

    found = await commercial_service.evaluate_commercial_for_tender(
        client, "fake-model", world["tender"]
    )

    # Only the workbook's own findings: with one sheet there is no cross-sheet
    # comparison, and the annexure's four are never looked for.
    assert len(found) == ON_SECOND
    assert CROSS not in {finding.finding_type for finding in found}
    assert len(client.calls) == ON_SECOND
    sheets, findings = await _stored(world["tender"])
    assert {sheet.document_id for sheet in sheets} == {workbook}, (
        "no sheet row is written for a spreadsheet that is not a workbook"
    )
    assert annexure not in {sheet.document_id for sheet in sheets}
    assert len(findings) == ON_SECOND


async def test_a_workbook_given_another_kind_stops_counting_for_every_reader_and_returns():
    world = await review_world.bid()
    ids = await _two_workbooks_validated(world)
    tender_id = world["tender"]
    _, findings = await _stored(tender_id)
    on_first = [f for f in findings if f.pricing_document_id == ids["first_sheet"]]
    on_second = [f for f in findings if f.pricing_document_id == ids["second_sheet"]]
    across = [f for f in findings if f.finding_type == CROSS]
    assert (len(on_first), len(on_second), len(across)) == (ON_FIRST, ON_SECOND, ACROSS)
    assert across[0].pricing_document_id is None, "a cross-sheet finding has no sheet of its own"
    # One finding on each workbook is resolved, so drafting has one fact from
    # each and the open counts differ from the totals.
    for finding in (on_first[0], on_second[0]):
        await commercial_service.resolve_pricing_finding(finding.id, world["actor"])

    everything = {f.id for f in findings}
    open_ids = everything - {on_first[0].id, on_second[0].id}
    before = await _every_reader(tender_id)
    assert before == {
        "pricing read: sheets": {ids["first_sheet"], ids["second_sheet"]},
        "pricing read: findings": everything,
        "readiness: open findings": 6,
        "readiness: blocked on": before["readiness: blocked on"],
        "gate: findings": 8,
        "gate: pending": 6,
        "final check: findings": open_ids,
        "drafting: facts": 2,
    }
    assert before["readiness: blocked on"] <= {str(i) for i in open_ids}

    # The first workbook is given another kind. Nothing is validated again.
    await _set_kind(world, ids["first"], "annexure")

    second_only = {f.id for f in on_second}
    after = await _every_reader(tender_id)
    assert after == {
        "pricing read: sheets": {ids["second_sheet"]},
        "pricing read: findings": second_only,
        "readiness: open findings": 2,
        "readiness: blocked on": after["readiness: blocked on"],
        "gate: findings": 3,
        "gate: pending": 2,
        "final check: findings": second_only - {on_second[0].id},
        "drafting: facts": 1,
    }
    assert after["readiness: blocked on"] <= {str(i) for i in second_only}
    assert after["readiness: blocked on"] == {
        target for target in before["readiness: blocked on"] if uuid.UUID(target) in second_only
    }

    # Nothing was deleted: both sheets and all eight findings are stored, the
    # resolved one still resolved.
    sheets, kept = await _stored(tender_id)
    assert len(sheets) == 2
    assert {f.id for f in kept} == everything
    assert {f.id for f in kept if f.resolved} == {on_first[0].id, on_second[0].id}

    # The next check prices the one workbook left, finds what it found
    # before, and asks for no explanation: nothing is new.
    client = _explainer()
    again = await commercial_service.evaluate_commercial_for_tender(client, "fake-model", tender_id)
    assert {f.id for f in again} == second_only
    assert client.calls == []

    # The kind comes back, and with it everything that was stored.
    await _set_kind(world, ids["first"], "pricing_workbook")
    assert await _every_reader(tender_id) == before


@pytest.mark.parametrize(
    ("moved", "kept", "left"), [("first", "second", ON_SECOND), ("second", "first", ON_FIRST)]
)
async def test_a_cross_sheet_finding_goes_when_either_of_its_workbooks_is_given_another_kind(
    moved, kept, left
):
    world = await review_world.bid()
    ids = await _two_workbooks_validated(world)

    await _set_kind(world, ids[moved], "bidder_document")

    listed = await commercial_service.list_pricing_findings_for_tender(world["tender"])
    assert CROSS not in {finding.finding_type for finding in listed}
    assert {finding.pricing_document_id for finding in listed} == {ids[f"{kept}_sheet"]}
    assert len(listed) == left


async def test_a_finding_that_names_no_sheet_is_kept():
    """Nothing says its workbook is gone, so it is not hidden. Readers that
    count it must not lose a finding to a rule about documents."""
    world = await review_world.bid()
    async with UnitOfWork() as uow:
        finding = await uow.commercial.create_pricing_finding(
            tender_id=world["tender"],
            finding_type="needs_human_review",
            note="A finding with no sheet.",
            content_fingerprint=uuid.uuid4().hex,
            item_a_ref={"sheet_name": "Sheet1", "cell_ref": "B2"},
        )
        await uow.commit()
        finding_id = finding.id

    listed = await commercial_service.list_pricing_findings_for_tender(world["tender"])

    assert [f.id for f in listed] == [finding_id]


async def test_a_sheet_that_no_longer_counts_is_still_read_by_its_own_id():
    """Recorded in KNOWN_LIMITATIONS: only the two lists follow the
    document's kind. A sheet read by its id is still served; the screens
    reach a sheet only through the list."""
    world = await review_world.bid()
    ids = await _two_workbooks_validated(world)
    await _set_kind(world, ids["first"], "annexure")

    by_id = await commercial_service.get_pricing_document(ids["first_sheet"])

    assert by_id is not None and by_id.document_id == ids["first"]
    async with get_session() as session:
        stored = await session.scalar(
            select(func.count())
            .select_from(PricingFinding)
            .where(PricingFinding.pricing_document_id == ids["first_sheet"])
        )
    assert stored == ON_FIRST


async def _gate_targets(world: dict, monkeypatch) -> set[uuid.UUID]:
    """The commercial gate node's targets, as it persists them on its gate:
    the node runs once on a fresh run of the bid, its interrupt answering
    at once."""
    monkeypatch.setattr(commercial, "interrupt", lambda payload: {"decision": "approve"})
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=world["tender"], prompt_bundle_version="test", model_config={}
        )
        await uow.commit()
    await commercial.commercial_approval_gate_node(
        {
            "tender_id": str(world["tender"]),
            "organization_id": str(world["org"]),
            "workflow_run_id": str(run.id),
            "langgraph_thread_id": run.langgraph_thread_id,
            "status": "awaiting_commercial_approval",
            "plan_version": 0,
        }
    )
    async with get_session() as session:
        (payload,) = (
            await session.execute(
                select(ApprovalGate.request_payload).where(
                    ApprovalGate.workflow_run_id == run.id,
                    ApprovalGate.gate_type == "commercial_approval",
                )
            )
        ).scalars()
    # One active run per bid: this one ends, so the gate can be asked again.
    async with UnitOfWork() as uow:
        await uow.workflow.update_run_status(run.id, "cancelled")
        await uow.commit()
    assert {target["target_type"] for target in payload["targets"]} <= {"pricing_finding"}
    return {uuid.UUID(target["target_id"]) for target in payload["targets"]}


def _workbook(tag: str) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Schedule"
    sheet.append(["Item", "Unit Cost", "Quantity", "Line Total", "Currency"])
    sheet.append([f"Supervision {tag}", 10, 2, "=B2*C2", "INR"])
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


async def test_the_commercial_gate_lists_only_the_findings_that_count(monkeypatch):
    world = await review_world.bid()
    ids = await _two_workbooks_validated(world)
    _, findings = await _stored(world["tender"])
    assert await _gate_targets(world, monkeypatch) == {f.id for f in findings}

    await _set_kind(world, ids["first"], "annexure")

    on_second = {f.id for f in findings if f.pricing_document_id == ids["second_sheet"]}
    assert len(on_second) == ON_SECOND
    assert await _gate_targets(world, monkeypatch) == on_second


async def test_a_replaced_workbook_stops_counting_for_every_reader_and_the_gate(monkeypatch):
    world = await review_world.bid()
    ids = await _two_workbooks_validated(world)
    tender_id = world["tender"]
    _, findings = await _stored(tender_id)
    on_first = [f for f in findings if f.pricing_document_id == ids["first_sheet"]]
    on_second = [f for f in findings if f.pricing_document_id == ids["second_sheet"]]
    await commercial_service.resolve_pricing_finding(on_second[0].id, world["actor"])

    # The corrected workbook, not yet validated: the old version's sheet and
    # findings stop counting, and nothing of the new one counts yet.
    new, is_new = await document_service.replace_document(
        ids["first"],
        world["org"],
        world["actor"],
        filename=FIRST,
        content=_workbook(uuid.uuid4().hex),
        mime_type=XLSX,
        kind=None,
        may_leave=lambda _kind: True,
    )
    assert is_new and new.doc_type == "pricing_workbook"

    second_only = {f.id for f in on_second}
    after = await _every_reader(tender_id)
    assert after == {
        "pricing read: sheets": {ids["second_sheet"]},
        "pricing read: findings": second_only,
        "readiness: open findings": 2,
        "readiness: blocked on": after["readiness: blocked on"],
        "gate: findings": 3,
        "gate: pending": 2,
        "final check: findings": second_only - {on_second[0].id},
        "drafting: facts": 1,
    }
    assert after["readiness: blocked on"] <= {str(i) for i in second_only}
    assert await _gate_targets(world, monkeypatch) == second_only

    # A finding on the old version can no longer be resolved; it is stored,
    # unchanged.
    with pytest.raises(commercial_service.PricingFindingSupersededError):
        await commercial_service.resolve_pricing_finding(on_first[0].id, world["actor"])
    _, kept = await _stored(tender_id)
    assert {f.id for f in kept} == {f.id for f in findings}
    assert not next(f for f in kept if f.id == on_first[0].id).resolved
