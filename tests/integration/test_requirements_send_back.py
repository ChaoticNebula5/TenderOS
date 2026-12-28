"""PR 59 (B10, D9): a Requirements send-back, through the real node.

- It runs as its own task, requirement_extraction:{run}:send-back-{n}, with
  its own frozen document list. It reads only text an earlier extraction
  read: a document added after the first pass, and a reprocessed document's
  new chunk, stay unread and unmarked, and readiness's coverage still counts
  them unread. A chunk the reprocess kept is read again. The first pass's
  task stays completed, with its own list.
- Each batch's user prompt holds the fenced note, the requirements already
  extracted from that batch's chunks, and the chunks as the first pass
  showed them; the system prompt is the extraction prompt, the second-pass
  addendum and the reviewer fragment. The first pass's prompts are unchanged.
- Only the rows the pass creates are verified. A row found again keeps a
  person's edit and their verdict, and is not checked again. New rows are
  settled (source marks), as every extracted row is.
- The pass's submission items and clarifications are dropped.

Real node, FakeLLMClient (which records each call's prompts), real Postgres
and the real ingestion job. Helpers copied from test_extraction_progress.py
(this codebase's convention). Every value is fake.
"""

import io
import uuid
from dataclasses import replace

import docx
import pytest
from reviewer_note_fence import INJECTION, assert_fenced_once
from sqlalchemy import select, update
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.prompts.loader import load_prompt
from tenderos_backend.agents.prompts.untrusted_content import REVIEWER_NOTE_OPEN
from tenderos_backend.agents.schemas.requirements import (
    ExtractedClarification,
    ExtractedRequirement,
    ExtractedSubmissionItem,
    ExtractionOutput,
    VerificationOutput,
)
from tenderos_backend.db.models.document import DocumentChunk
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.requirement import Requirement
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.workflow import ApprovalGate, WorkflowTask
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import document_service, workflow_service
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key
from tenderos_backend.orchestration.nodes import requirement_extraction
from tenderos_backend.orchestration.nodes.requirement_extraction import (
    requirement_extraction_node,
)
from tenderos_worker.jobs import ingestion as ingestion_job
from tenderos_worker.jobs.ingestion import parse_and_embed_document

pytestmark = pytest.mark.asyncio

_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_EXTRACTION = "requirement_extraction"
_VERIFICATION = "requirement_verification"
NOTE = "The performance bond in the second paragraph was missed."
FIRST = "The bidder must hold ISO 27001."
MISSED = "The bidder must provide a performance bond of 10 percent."


async def _bid() -> tuple[uuid.UUID, uuid.UUID]:
    async with get_session() as session:
        org = Organization(name=f"Send-back {uuid.uuid4().hex[:8]}")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="Send-back Tender")
        session.add(tender)
        await session.flush()
        await session.commit()
        return org.id, tender.id


def _docx(*paragraphs: str) -> bytes:
    document = docx.Document()
    for paragraph in paragraphs:
        document.add_paragraph(paragraph)
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


async def _upload(org_id: uuid.UUID, tender_id: uuid.UUID, filename: str, text: str) -> uuid.UUID:
    document, _ = await document_service.create_document(
        tender_id=tender_id,
        organization_id=org_id,
        actor_user_id=uuid.uuid4(),
        filename=filename,
        content=_docx(text),
        mime_type=_DOCX,
    )
    await parse_and_embed_document(str(document.id))
    return document.id


async def _run_row(tender_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=tender_id, prompt_bundle_version="test", model_config={}
        )
        await uow.commit()
        return run.id


async def _sent_back_gate(tender_id: uuid.UUID, run_id: uuid.UUID, note: str) -> uuid.UUID:
    """The first requirement review, decided Request changes with `note`, as
    record_decision leaves it."""
    gate_id = uuid.uuid4()
    async with UnitOfWork() as uow:
        await uow.gates.create(
            gate_id,
            tender_id,
            run_id,
            derive_gate_key("requirement_review", 0),
            "requirement_review",
            build_gate_payload(gate_id, "requirement_review", run_id, targets=[], summary={}),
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
                    "send_back_step": "extracting_requirements",
                },
            )
        )
        await uow.commit()
    return gate_id


def _state(tender_id: uuid.UUID, run_id: uuid.UUID, gate_id: uuid.UUID | None = None) -> dict:
    state: dict = {
        "tender_id": str(tender_id),
        "organization_id": str(uuid.uuid4()),
        "workflow_run_id": str(run_id),
        "langgraph_thread_id": str(run_id),
        "status": "extracting_requirements",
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
    if gate_id is not None:
        state["send_back"] = {
            "gate_type": "requirement_review",
            "gate_id": str(gate_id),
            "number": 1,
        }
    return state


def _requirement(text: str, ref: str = "chunk_1", mandatory: bool = True) -> ExtractedRequirement:
    return ExtractedRequirement(
        requirement_text=text,
        category="technical",
        mandatory=mandatory,
        source_chunk_ref=ref,
        confidence=0.9,
    )


def _supported() -> VerificationOutput:
    return VerificationOutput(
        mandatory_language_supported=True,
        reasoning_summary="The source states it.",
        supported_by_source=True,
        verification_confidence=0.9,
    )


def _client(*outputs: ExtractionOutput, verdicts: int) -> FakeLLMClient:
    client = FakeLLMClient()
    client.script(_EXTRACTION, ExtractionOutput, list(outputs))
    client.set_fallback(_EXTRACTION, ExtractionOutput, ExtractionOutput())
    client.script(_VERIFICATION, VerificationOutput, [_supported() for _ in range(verdicts)])
    return client


async def _node(monkeypatch, state: dict, client: FakeLLMClient) -> dict:
    monkeypatch.setattr(
        requirement_extraction, "_build_llm_client", lambda _organization_id: client
    )
    return await requirement_extraction_node(state)


async def _task(run_id: uuid.UUID, key: str) -> WorkflowTask:
    async with UnitOfWork() as uow:
        task = await uow.workflow.get_task_by_key(run_id, key)
    assert task is not None, key
    return task


async def _requirements(tender_id: uuid.UUID) -> dict[str, Requirement]:
    async with get_session() as session:
        rows = (
            (await session.execute(select(Requirement).where(Requirement.tender_id == tender_id)))
            .scalars()
            .all()
        )
    return {row.requirement_text: row for row in rows}


async def _state_version(tender_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
        assert tender is not None
        return tender.state_version


def _calls(client: FakeLLMClient, agent: str) -> list[dict]:
    return [call for call in client.calls if call["agent_name"] == agent]


async def _chunk_marks(document_id: uuid.UUID) -> dict[str, uuid.UUID | None]:
    """Each live parsed chunk's text and the extraction task that read it."""
    async with get_session() as session:
        rows = (
            await session.execute(
                select(DocumentChunk.chunk_text, DocumentChunk.extracted_by_task_id).where(
                    DocumentChunk.document_id == document_id,
                    DocumentChunk.origin == "parsed",
                    DocumentChunk.retired_at.is_(None),
                )
            )
        ).all()
    return {text: task_id for text, task_id in rows}


async def _coverage(tender_id: uuid.UUID) -> dict[uuid.UUID, tuple[int, int]]:
    async with UnitOfWork() as uow:
        return await uow.documents.extraction_coverage_for_tender(tender_id)


async def _reprocess_with_one_more_part(
    monkeypatch, org_id: uuid.UUID, document_id: uuid.UUID, added: str
) -> None:
    """Processes the document again through the real ingestion job, with a
    parser that finds one more passage (`added`). The chunks it kept keep
    their extraction mark; the new one has none. Copied from
    tests/six_state_bid.py (this codebase's convention)."""
    real_build_chunks = ingestion_job.build_chunks

    def one_more_chunk(blocks):
        drafts = real_build_chunks(blocks)
        return [
            *drafts,
            replace(
                drafts[-1],
                chunk_text=added,
                normalized_text=added.lower(),
                content_hash=uuid.uuid4().hex,
            ),
        ]

    monkeypatch.setattr(ingestion_job, "build_chunks", one_more_chunk)
    await document_service.reprocess_document(document_id, org_id, uuid.uuid4())
    await parse_and_embed_document(str(document_id))
    monkeypatch.setattr(ingestion_job, "build_chunks", real_build_chunks)


async def test_a_send_back_is_its_own_task_and_leaves_a_document_added_since_unread(
    monkeypatch,
):
    org_id, tender_id = await _bid()
    first_doc = await _upload(org_id, tender_id, "rfp.docx", FIRST)
    run_id = await _run_row(tender_id)
    await _node(monkeypatch, _state(tender_id, run_id), _client(verdicts=0))
    first_key = f"requirement_extraction:{run_id}"
    late_doc = await _upload(org_id, tender_id, "amendment.docx", MISSED)
    gate_id = await _sent_back_gate(tender_id, run_id, NOTE)

    client = _client(verdicts=0)
    result = await _node(monkeypatch, _state(tender_id, run_id, gate_id), client)

    assert result == {"status": "awaiting_requirement_review"}
    first = await _task(run_id, first_key)
    second = await _task(run_id, f"requirement_extraction:{run_id}:send-back-1")
    assert first.id != second.id
    assert first.status == second.status == "completed"
    assert first.input_refs["document_ids"] == [str(first_doc)]
    # D9: only text an earlier extraction read. The late document is not on
    # the send-back's frozen list, and one batch is read.
    assert second.input_refs["document_ids"] == [str(first_doc)]
    assert (second.progress_done, second.progress_total) == (1, 1)
    [call] = _calls(client, _EXTRACTION)
    assert MISSED not in call["user_prompt"]
    # The late document stays unread and unmarked, and readiness's coverage
    # still counts every chunk of it unread (document_not_extracted).
    late_marks = await _chunk_marks(late_doc)
    assert late_marks and set(late_marks.values()) == {None}
    assert (await _coverage(tender_id))[late_doc] == (len(late_marks), len(late_marks))


async def test_a_send_back_reads_a_reprocessed_documents_kept_chunks_and_not_its_new_one(
    monkeypatch,
):
    added = "The bidder must keep a local support office."
    org_id, tender_id = await _bid()
    doc = await _upload(org_id, tender_id, "rfp.docx", FIRST)
    run_id = await _run_row(tender_id)
    await _node(monkeypatch, _state(tender_id, run_id), _client(verdicts=0))
    first = await _task(run_id, f"requirement_extraction:{run_id}")
    await _reprocess_with_one_more_part(monkeypatch, org_id, doc, added)
    before = await _chunk_marks(doc)
    # The reprocess kept the first chunk, read by the first pass, and added
    # one no extraction has read.
    assert before[added] is None
    assert {task_id for text, task_id in before.items() if text != added} == {first.id}
    gate_id = await _sent_back_gate(tender_id, run_id, NOTE)

    client = _client(verdicts=0)
    await _node(monkeypatch, _state(tender_id, run_id, gate_id), client)

    second = await _task(run_id, f"requirement_extraction:{run_id}:send-back-1")
    assert second.input_refs["document_ids"] == [str(doc)]
    [call] = _calls(client, _EXTRACTION)
    assert FIRST in call["user_prompt"]
    assert added not in call["user_prompt"]
    after = await _chunk_marks(doc)
    # The kept chunk is read again, and marked by the send-back's task; the
    # new one stays unmarked and is counted unread.
    assert {task_id for text, task_id in after.items() if text != added} == {second.id}
    assert after[added] is None
    assert (await _coverage(tender_id))[doc] == (len(after), 1)


@pytest.mark.parametrize("note", (NOTE, INJECTION), ids=("plain", "injection"))
async def test_the_prompts_carry_the_note_and_what_was_already_extracted(monkeypatch, note):
    """Also test_reviewer_note_fence's Requirements step (section 3): the
    injection note is fenced once, and nothing of it reaches the system
    prompt."""
    org_id, tender_id = await _bid()
    await _upload(org_id, tender_id, "rfp.docx", f"{FIRST} {MISSED}")
    run_id = await _run_row(tender_id)
    first_client = _client(ExtractionOutput(requirements=[_requirement(FIRST)]), verdicts=1)
    await _node(monkeypatch, _state(tender_id, run_id), first_client)
    gate_id = await _sent_back_gate(tender_id, run_id, note)

    client = _client(ExtractionOutput(requirements=[_requirement(MISSED)]), verdicts=1)
    await _node(monkeypatch, _state(tender_id, run_id, gate_id), client)

    [first_call] = _calls(first_client, _EXTRACTION)
    [call] = _calls(client, _EXTRACTION)
    base = load_prompt("requirement_extraction")
    # The first pass: the extraction prompt alone, the chunks alone.
    assert first_call["system_prompt"] == base
    assert REVIEWER_NOTE_OPEN not in first_call["user_prompt"]
    # The send-back: base, addendum, fragment, never the note; the user
    # prompt opens with the fenced note, then the list, then the chunks.
    assert_fenced_once(call, note, f"{base}\n\n{load_prompt('requirement_extraction_missed')}")
    prompt = call["user_prompt"]
    assert "<<<BEGIN_UNTRUSTED_CONTENT:already_extracted>>>" in prompt
    assert f"[chunk_1] {FIRST}" in prompt
    assert prompt.endswith(first_call["user_prompt"])


async def test_only_new_rows_are_verified_and_found_rows_keep_peoples_work(monkeypatch):
    org_id, tender_id = await _bid()
    await _upload(org_id, tender_id, "rfp.docx", f"{FIRST} {MISSED}")
    run_id = await _run_row(tender_id)
    first_output = ExtractionOutput(requirements=[_requirement(FIRST)])
    await _node(monkeypatch, _state(tender_id, run_id), _client(first_output, verdicts=1))
    found = (await _requirements(tender_id))[FIRST]
    # A person's verdict on it: not verified, reviewed.
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(Requirement)
            .where(Requirement.id == found.id)
            .values(verified=False, mandatory_language_supported=False, human_reviewed=True)
        )
        await uow.commit()
    before = (await _requirements(tender_id))[FIRST]
    gate_id = await _sent_back_gate(tender_id, run_id, NOTE)
    at_send_back = await _state_version(tender_id)

    # The pass returns the first requirement again and the missed one.
    again = ExtractionOutput(requirements=[_requirement(FIRST), _requirement(MISSED)])
    client = _client(again, verdicts=1)
    await _node(monkeypatch, _state(tender_id, run_id, gate_id), client)

    rows = await _requirements(tender_id)
    assert set(rows) == {FIRST, MISSED}
    kept = rows[FIRST]
    assert kept.id == found.id
    assert (kept.verified, kept.human_reviewed) == (False, True)
    assert kept.verification_checked_at == before.verification_checked_at
    assert (
        kept.supported_by_source,
        kept.mandatory_language_supported,
        kept.verification_reasoning,
    ) == (
        before.supported_by_source,
        before.mandatory_language_supported,
        before.verification_reasoning,
    )
    # One verification, of the new row only.
    [verification] = _calls(client, _VERIFICATION)
    # The requirement under check is the prompt's first fenced block; the
    # source chunk, which holds both sentences, is the second.
    judged = verification["user_prompt"].split("<<<END_UNTRUSTED_CONTENT>>>", 1)[0]
    assert MISSED in judged
    assert FIRST not in judged
    assert rows[MISSED].verified is True
    # Section 6: the pass's writes move the bid's version past the send-back.
    assert await _state_version(tender_id) > at_send_back


async def test_cancel_during_send_back_rerun(monkeypatch):
    """Section 10's race, run in its real order: the send-back's extraction
    is working (its task running, its frozen list served as being read),
    the run is cancelled between its batches by the real cancel, and then:
    the task is skipped in the cancel's own transaction, the "in use" check
    (documents_being_read, which a document writer refuses on) stops seeing
    it, and the step stops before its next batch, ending the graph."""
    org_id, tender_id = await _bid()
    first_doc = await _upload(org_id, tender_id, "rfp.docx", FIRST)
    late_doc = await _upload(org_id, tender_id, "amendment.docx", MISSED)
    run_id = await _run_row(tender_id)
    await _node(monkeypatch, _state(tender_id, run_id), _client(verdicts=0))
    gate_id = await _sent_back_gate(tender_id, run_id, NOTE)
    key = f"requirement_extraction:{run_id}:send-back-1"
    seen: list[tuple[set[uuid.UUID], str]] = []
    real_check = workflow_service.raise_if_run_ended

    async def in_use() -> tuple[set[uuid.UUID], str]:
        async with UnitOfWork() as uow:
            task = await uow.workflow.get_task_by_key(run_id, key)
            assert task is not None
            return await uow.workflow.documents_being_read(tender_id), task.status

    async def check(checked_run_id: uuid.UUID) -> None:
        seen.append(await in_use())
        if len(seen) == 2:  # between the two batches
            await workflow_service.cancel_workflow_run(run_id, org_id, uuid.uuid4())
            seen.append(await in_use())
        await real_check(checked_run_id)

    monkeypatch.setattr(requirement_extraction, "raise_if_run_ended", check)
    client = _client(verdicts=0)
    result = await _node(monkeypatch, _state(tender_id, run_id, gate_id), client)

    assert result == {"run_ended": True}
    assert len(_calls(client, _EXTRACTION)) == 1, "the second batch was never paid for"
    both = {first_doc, late_doc}
    assert seen == [(both, "running"), (both, "running"), (set(), "skipped")]
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
        gates = await uow.gates.list_for_run(run_id)
    assert run is not None and run.status == "cancelled"
    assert [g.id for g in gates] == [gate_id], "no reopened review"


async def test_the_pass_drops_submission_items_and_clarifications(monkeypatch):
    org_id, tender_id = await _bid()
    await _upload(org_id, tender_id, "rfp.docx", f"{FIRST} {MISSED}")
    run_id = await _run_row(tender_id)
    await _node(monkeypatch, _state(tender_id, run_id), _client(verdicts=0))
    gate_id = await _sent_back_gate(tender_id, run_id, NOTE)
    output = ExtractionOutput(
        requirements=[_requirement(MISSED, mandatory=False)],
        submission_items=[
            ExtractedSubmissionItem(
                name="A signed cover letter", mandatory=True, source_chunk_ref="chunk_1"
            )
        ],
        clarifications=[
            ExtractedClarification(
                question="Which annex?", reason="Unclear.", source_chunk_ref="chunk_1"
            )
        ],
    )

    await _node(monkeypatch, _state(tender_id, run_id, gate_id), _client(output, verdicts=0))

    async with UnitOfWork() as uow:
        items = await uow.requirements.list_submission_items_for_tender(tender_id)
        clarifications = await uow.requirements.list_clarification_items_for_tender(tender_id)
    assert items == [] and clarifications == []
    task = await _task(run_id, f"requirement_extraction:{run_id}:send-back-1")
    assert task.output_refs == {
        "requirement_count": 1,
        "submission_item_count": 0,
        "clarification_count": 0,
    }
