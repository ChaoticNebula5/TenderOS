"""PR 59 (B10, D13): a Final check send-back's redraft.

- A section whose latest version is still a draft is redrafted in place
  (same row, same version, new content), with the fenced note and the
  reviewer fragment; the first pass's drafting prompt holds neither.
- A section a person edited ('review') or approved ('approved') is kept as
  it is: no drafting call, same version, same content, same claims.
  kept_sections_in_uow names each with its reason, for the reopened Final
  check.
- An edit that lands while the send-back's drafting call runs is kept too:
  the send-back never makes version + 1.
- The node returns nothing about revisions: revision_count does not move.

- The reopened Final check is a new row keyed ":sb-n" whose payload names
  the gate it reopens and lists kept_sections; approving it clears
  send_back.

The red team's route back to the Final check (critical findings left) or on
to readiness (none left) is tested in tests/unit/test_send_back_topology.py.
Real proposal and Final check nodes, FakeLLMClient, real Postgres. Every
value is fake.
"""

import asyncio
import uuid

import pytest
import review_world
from drafting_answers import narrative_answer, narrative_draft
from reviewer_note_fence import INJECTION, assert_fenced_once
from sqlalchemy import select, text, update
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.prompts.loader import load_prompt
from tenderos_backend.agents.prompts.untrusted_content import (
    REVIEWER_NOTE_CLOSE,
    REVIEWER_NOTE_OPEN,
)
from tenderos_backend.agents.schemas.proposal import ProposalSectionAnswer, ProposalSentenceDraft
from tenderos_backend.db.models.proposal import ProposalSection
from tenderos_backend.db.models.workflow import ApprovalGate
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import proposal_service
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key
from tenderos_backend.orchestration.nodes import proposal, redteam
from tenderos_backend.orchestration.nodes.proposal import proposal_drafting_node

pytestmark = pytest.mark.asyncio

NOTE = "The overview should name the delivery centre."
FENCE = f"{REVIEWER_NOTE_OPEN}\n{NOTE}\n{REVIEWER_NOTE_CLOSE}\n\n"
OVERVIEW = "Company Overview"

_SECTION_UPDATE_WAITING = text(
    "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' "
    "AND query ILIKE 'UPDATE proposal_sections%'"
)


def _state(world: dict, run_id: uuid.UUID) -> dict:
    return {
        "tender_id": str(world["tender"]),
        "organization_id": str(world["org"]),
        "workflow_run_id": str(run_id),
        "langgraph_thread_id": str(run_id),
        "status": "drafting",
        "plan_version": 0,
        "active_gate_id": None,
        "revision_count": 0,
        "max_revisions": 2,
        "retry_budget_remaining": 10,
        "dispatch_task_ids": [],
        "completed_task_ids": [],
        "failed_task_ids": [],
        "unverified_requirement_ids": [],
        "open_critical_finding_ids": [],
        "changed_knowledge_item_ids": [],
        "readiness_report_id": None,
        "graph_projection_version": None,
        "degraded_stages": [],
    }


async def _run(tender_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=tender_id, prompt_bundle_version="test", model_config={}
        )
        await uow.commit()
        return run.id


async def _sent_back_gate(tender_id: uuid.UUID, run_id: uuid.UUID, note: str = NOTE) -> uuid.UUID:
    gate_id = uuid.uuid4()
    async with UnitOfWork() as uow:
        await uow.gates.create(
            gate_id,
            tender_id,
            run_id,
            derive_gate_key("finding_resolution", 0),
            "finding_resolution",
            build_gate_payload(gate_id, "finding_resolution", run_id, targets=[], summary={}),
        )
        await uow.session.execute(
            update(ApprovalGate)
            .where(ApprovalGate.id == gate_id)
            .values(
                status="changes_requested",
                decision_payload={
                    "decision": "request_changes",
                    "notes": note,
                    "waived": False,
                    "send_back_number": 1,
                    "send_back_step": "drafting",
                },
            )
        )
        await uow.commit()
    return gate_id


def _client(sentence: str) -> FakeLLMClient:
    client = FakeLLMClient()
    client.set_fallback("proposal_drafting", ProposalSectionAnswer, narrative_answer(sentence))
    return client


def _calls(client: FakeLLMClient) -> list[dict]:
    return [call for call in client.calls if call["agent_name"] == "proposal_drafting"]


async def _first_pass(world: dict, monkeypatch) -> tuple[uuid.UUID, FakeLLMClient]:
    run_id = await _run(world["tender"])
    first_client = _client("First pass overview.")
    monkeypatch.setattr(proposal, "_build_llm_client", lambda _org: first_client)
    assert await proposal_drafting_node(_state(world, run_id)) == {}
    return run_id, first_client


async def _send_back_state(world: dict, run_id: uuid.UUID, note: str = NOTE) -> dict:
    gate_id = await _sent_back_gate(world["tender"], run_id, note)
    return {
        **_state(world, run_id),
        "send_back": {"gate_type": "finding_resolution", "gate_id": str(gate_id), "number": 1},
    }


async def _sections(tender_id: uuid.UUID) -> list[tuple[str, int, str, str]]:
    async with get_session() as session:
        rows = await session.execute(
            select(
                ProposalSection.section_name,
                ProposalSection.version,
                ProposalSection.status,
                ProposalSection.content,
            )
            .where(ProposalSection.tender_id == tender_id)
            .order_by(ProposalSection.section_name, ProposalSection.version)
        )
        return [(r[0], r[1], r[2], r[3]) for r in rows.all()]


async def _overview(tender_id: uuid.UUID) -> ProposalSection:
    async with UnitOfWork() as uow:
        section = await uow.proposal.get_latest_proposal_section(tender_id, OVERVIEW)
    assert section is not None
    return section


async def _state_version(tender_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
        assert tender is not None
        return tender.state_version


async def _claims(section_id: uuid.UUID) -> list[tuple[uuid.UUID, str, object, object, object]]:
    async with UnitOfWork() as uow:
        rows = await uow.proposal.list_proposal_claims_for_section(section_id)
    return [(c.id, c.claim_text, c.retired_at, c.span_start, c.span_end) for c in rows]


async def test_a_draft_section_is_redrafted_in_place_with_the_note(monkeypatch):
    world = await review_world.bid()
    run_id, first_client = await _first_pass(world, monkeypatch)
    first = await _overview(world["tender"])
    state = await _send_back_state(world, run_id)
    at_send_back = await _state_version(world["tender"])

    client = _client("Send-back overview.")
    monkeypatch.setattr(proposal, "_build_llm_client", lambda _org: client)
    result = await proposal_drafting_node(state)

    # Nothing about revisions: revision_count stays where it was (decision 7).
    assert result == {}
    after = await _overview(world["tender"])
    assert (after.id, after.version, after.status) == (first.id, 1, "draft")
    assert after.content == "Send-back overview."
    assert await _sections(world["tender"]) == [(OVERVIEW, 1, "draft", "Send-back overview.")]
    # The in-place rewrite retires the claim it no longer returns (PR 58, D6).
    claims = {claim[1]: claim for claim in await _claims(after.id)}
    assert claims["First pass overview."][2] is not None
    assert claims["Send-back overview."][2] is None
    # The prompts: the note fenced and the fragment, on the send-back only.
    base = load_prompt("proposal_drafting")
    [first_call] = _calls(first_client)
    [call] = _calls(client)
    assert first_call["system_prompt"] == base and NOTE not in first_call["user_prompt"]
    assert call["system_prompt"] == f"{base}\n\n{load_prompt('reviewer_note')}"
    assert call["user_prompt"] == f"{FENCE}{first_call['user_prompt']}"
    # Section 6: the redraft in place moves the bid's version past the send-back.
    assert await _state_version(world["tender"]) > at_send_back


@pytest.mark.parametrize("note", (NOTE, INJECTION), ids=("plain", "injection"))
async def test_the_note_is_fenced_and_grounding_still_flags_an_unsupported_claim(monkeypatch, note):
    """test_reviewer_note_fence's Final check step (section 3): with the
    injection note the drafting call is fenced the same, and a factual
    sentence citing nothing is still unsupported."""
    world = await review_world.bid()
    run_id, _ = await _first_pass(world, monkeypatch)
    state = await _send_back_state(world, run_id, note)
    unsupported = "We have delivered forty comparable programmes."
    client = FakeLLMClient()
    client.set_fallback(
        "proposal_drafting",
        ProposalSectionAnswer,
        ProposalSectionAnswer(
            sentences=[
                ProposalSentenceDraft(
                    text=unsupported,
                    claim_type="experience",
                    is_factual=True,
                    claim_kind="current",
                    requirement_refs=[],
                    evidence_refs=[],
                    employee_refs=[],
                )
            ]
        ),
    )
    monkeypatch.setattr(proposal, "_build_llm_client", lambda _org: client)

    assert await proposal_drafting_node(state) == {}

    [call] = _calls(client)
    assert_fenced_once(call, note, load_prompt("proposal_drafting"))
    after = await _overview(world["tender"])
    async with UnitOfWork() as uow:
        claims = await uow.proposal.list_proposal_claims_for_section(after.id)
    [claim] = [c for c in claims if c.retired_at is None]
    assert (claim.claim_text, claim.grounding_status) == (unsupported, "unsupported")


async def test_sections_a_person_edited_or_approved_are_kept(monkeypatch):
    world = await review_world.bid()
    run_id, _ = await _first_pass(world, monkeypatch)
    overview = await _overview(world["tender"])
    await proposal_service.update_section_content(
        overview.id, "The person's overview.", world["actor"]
    )
    async with UnitOfWork() as uow:
        commercial = await uow.proposal.create_proposal_section(
            tender_id=world["tender"],
            section_name="Commercial Summary",
            content="An approved summary.",
            version=1,
        )
        await uow.proposal.update_proposal_section(commercial.id, status="approved")
        await uow.commit()
    sections_before = await _sections(world["tender"])
    claims_before = await _claims(overview.id)
    state = await _send_back_state(world, run_id)

    client = _client("Send-back overview.")
    monkeypatch.setattr(proposal, "_build_llm_client", lambda _org: client)
    assert await proposal_drafting_node(state) == {}

    assert _calls(client) == []
    assert await _sections(world["tender"]) == sections_before
    assert sections_before == [
        ("Commercial Summary", 1, "approved", "An approved summary."),
        (OVERVIEW, 1, "review", "The person's overview."),
    ]
    assert await _claims(overview.id) == claims_before
    async with UnitOfWork() as uow:
        kept = await proposal_service.kept_sections_in_uow(uow, world["tender"])
    # In the templates' order: Company Overview is the first template.
    assert kept == [
        {"section_id": str(overview.id), "title": OVERVIEW, "reason": "edited"},
        {"section_id": str(commercial.id), "title": "Commercial Summary", "reason": "approved"},
    ]


async def test_the_reopened_final_check_lists_the_kept_sections(monkeypatch):
    """The Final check reopened by send-back 1 (the red team found critical
    findings left; routing tested in tests/unit/test_send_back_topology.py)
    is a new row keyed ":sb-1" whose payload names the gate it reopens, the
    number, and the sections the redraft kept, with why. Approving it clears
    send_back and returns nothing else: revision_count does not move."""
    world = await review_world.bid()
    run_id, _ = await _first_pass(world, monkeypatch)
    overview = await _overview(world["tender"])
    await proposal_service.update_section_content(
        overview.id, "The person's overview.", world["actor"]
    )
    state = await _send_back_state(world, run_id)
    monkeypatch.setattr(redteam, "interrupt", lambda _payload: {"decision": "approve"})

    result = await redteam.finding_gate_node(state)

    assert result == {"send_back": None}
    async with UnitOfWork() as uow:
        gates = await uow.gates.list_for_run(run_id)
    first, reopened = gates
    assert reopened.gate_key == f"{first.gate_key}:sb-1"
    payload = reopened.request_payload
    assert payload["reopened_from"] == str(first.id)
    assert payload["send_back_number"] == 1
    assert payload["kept_sections"] == [
        {"section_id": str(overview.id), "title": OVERVIEW, "reason": "edited"}
    ]
    assert "kept_sections" not in first.request_payload


async def test_an_edit_during_the_send_back_call_is_kept_not_versioned():
    world = await review_world.bid()
    async with UnitOfWork() as uow:
        section = await uow.proposal.create_proposal_section(
            tender_id=world["tender"], section_name=OVERVIEW, content="First draft.", version=1
        )
        await uow.commit()

    async with UnitOfWork() as person:
        # What update_section_content writes, held open.
        await person.proposal.update_proposal_section(
            section.id, content="The person's edit.", status="review"
        )
        task = asyncio.create_task(
            proposal_service.persist_section_and_claims(
                world["tender"],
                OVERVIEW,
                narrative_draft("Send-back draft."),
                [],
                {},
                in_place_only=True,
            )
        )
        for _ in range(200):
            if task.done():
                break
            async with get_session() as session:
                if (await session.execute(_SECTION_UPDATE_WAITING)).scalar_one() > 0:
                    break
            await asyncio.sleep(0.05)
        else:
            raise AssertionError("the send-back's write never waited on the section")
        assert not task.done(), "the send-back's write finished before the edit committed"
        await person.commit()

    kept = await asyncio.wait_for(task, timeout=10)
    assert (kept.id, kept.status) == (section.id, "review")
    assert await _sections(world["tender"]) == [(OVERVIEW, 1, "review", "The person's edit.")]
    assert await _claims(section.id) == []
