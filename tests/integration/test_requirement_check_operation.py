"""Checking one requirement against its page again, as an operation.

A person asks (manual_analysis_service.request_requirement_check), the worker
runs it (jobs/operations.run_operation, kind requirement_check) through the
same function the run's extraction uses (agents/requirements/verify.py).

- What it stores: both answers, the verdict (both together), the check time
  and the model's sentence, trimmed, null when empty.
- One model call per operation, recorded under it; a second delivery of the
  same operation makes none.
- Three endings by name, each writing nothing: the wording changed while the
  model judged, the next extraction moved the requirement to a newer
  version's page meanwhile, and (test_requirement_merge.py) the requirement
  is gone.
- The answers and the sentence are cleared wherever the verdict is reset (an
  edit, a merge, a split) and when the source moves, which keeps the verdict.
- The sentence may quote the page: it is in no other table, no log line, not
  in the graph and not in what the submission pack reads.

The request's locks are test_requirement_check_races.py; who may ask, and
the refusals, are tests/route/test_requirement_check_routes.py. Real Postgres
and Neo4j; the model is a scripted fake. Every value is fake.
"""

import json
import logging
import traceback
import uuid
from collections.abc import Awaitable, Callable

import pytest
import pytest_asyncio
import review_world
from document_versions import TEXT as PARTS
from document_versions import chunks, install_parser, parse, parsed_document, replace
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.requirements import verify as verify_module
from tenderos_backend.agents.schemas.requirements import VerificationOutput
from tenderos_backend.db.models.agent_trace import AgentTrace
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.models.requirement import Requirement
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.requirement_look import needs_look
from tenderos_backend.domain.services import (
    graph_service,
    manual_analysis_service,
    operation_service,
    requirement_service,
)
from tenderos_backend.domain.services.requirement_service import RequirementDraft
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session
from tenderos_backend.ingestion.chunk import normalize_text
from tenderos_backend.submission_pack.reader import read_inputs
from tenderos_worker.jobs import operations as operation_jobs
from tenderos_worker.jobs.operations import run_operation

pytestmark = pytest.mark.asyncio

MARKER = "zebra-quartz"
SENTENCE = f"The page says '{MARKER}' and not that it is a must."
EDITED = "The bidder shall have five years of experience."


@pytest_asyncio.fixture(autouse=True)
async def _clean_neo4j():
    yield
    async with get_neo4j_session() as session:
        await session.run("MATCH (n) DETACH DELETE n")


def _answer(on_page: bool, a_must: bool, sentence: str = SENTENCE) -> VerificationOutput:
    return VerificationOutput(
        supported_by_source=on_page,
        mandatory_language_supported=a_must,
        verification_confidence=0.9,
        reasoning_summary=sentence,
    )


def _model(
    monkeypatch: pytest.MonkeyPatch,
    *answers: VerificationOutput,
    during: Callable[[], Awaitable[object]] | None = None,
) -> FakeLLMClient:
    """The worker's model gives these answers in order. `during` runs once,
    after the model has judged and before its answer is written."""
    fake = FakeLLMClient()
    fake.script("requirement_verification", VerificationOutput, list(answers))
    monkeypatch.setattr(operation_jobs, "_build_llm_client", lambda _organization_id: fake)
    if during is not None:
        judge, left = verify_module.verify_requirement, [during]

        async def judged(*args, **kwargs):
            output = await judge(*args, **kwargs)
            if left:
                await left.pop()()
            return output

        monkeypatch.setattr(verify_module, "verify_requirement", judged)
    return fake


async def _check(world: dict, requirement_id: uuid.UUID) -> AsyncOperation:
    """The request, then the worker's job for it: the operation as it ended."""
    asked = await manual_analysis_service.request_requirement_check(
        requirement_id, world["org"], world["actor"]
    )
    assert (asked.created, asked.operation.target_id) == (True, requirement_id)
    await run_operation(str(asked.operation.id))
    operation = await operation_service.get_operation(asked.operation.id)
    assert operation is not None
    return operation


def _why(requirement: Requirement) -> tuple[bool | None, bool | None, str | None]:
    return (
        requirement.supported_by_source,
        requirement.mandatory_language_supported,
        requirement.verification_reasoning,
    )


NOTHING = (None, None, None)


# --- what it stores ------------------------------------------------------------


@pytest.mark.parametrize(
    ("on_page", "a_must", "look"),
    [
        (True, True, None),
        (True, False, "not_mandatory_on_page"),
        (False, True, "not_on_page"),
        (False, False, "not_on_page"),
    ],
)
async def test_a_check_keeps_both_answers_with_the_verdict(
    monkeypatch, on_page: bool, a_must: bool, look: str | None
):
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)
    assert needs_look(await review_world.stored(requirement_id)) == "not_checked"
    _model(monkeypatch, _answer(on_page, a_must))

    operation = await _check(world, requirement_id)

    assert (operation.status, operation.error_code) == ("succeeded", None)
    stored = await review_world.stored(requirement_id)
    assert stored.verified is (on_page and a_must)
    assert stored.verification_checked_at is not None
    assert _why(stored) == (on_page, a_must, SENTENCE)
    assert needs_look(stored) == look


@pytest.mark.parametrize(
    ("said", "kept"),
    [
        (f"  \n{SENTENCE}\t ", SENTENCE),
        ("", None),
        (" \n\t ", None),
        # A model's JSON can carry a NUL and Postgres text cannot hold one.
        ("The page\x00 does not say it.", "The page does not say it."),
        ("\x00", None),
    ],
    ids=["trimmed", "empty", "only-spaces", "a-nul", "only-a-nul"],
)
async def test_the_sentence_is_trimmed_and_null_when_empty(
    monkeypatch, said: str, kept: str | None
):
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)
    _model(monkeypatch, _answer(False, False, said))

    operation = await _check(world, requirement_id)

    assert operation.status == "succeeded", operation.error_code
    assert _why(await review_world.stored(requirement_id)) == (False, False, kept)


async def test_a_later_check_replaces_all_of_the_earlier_one(monkeypatch):
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)
    _model(monkeypatch, _answer(False, False), _answer(True, True, ""))
    await _check(world, requirement_id)
    first = await review_world.stored(requirement_id)

    await _check(world, requirement_id)

    second = await review_world.stored(requirement_id)
    assert _why(second) == (True, True, None)
    assert (first.verified, second.verified) == (False, True)
    assert second.verification_checked_at > first.verification_checked_at


# --- one call, recorded under its operation -------------------------------------


async def test_a_second_delivery_of_the_same_operation_makes_no_second_call(monkeypatch):
    """The outbox delivers at least once. The operation is claimed once, so
    a second delivery finds it ended; asking again is another operation, and
    that one runs."""
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)
    fake = _model(monkeypatch, _answer(False, True), _answer(True, True))
    operation = await _check(world, requirement_id)
    assert len(fake.calls) == 1

    await run_operation(str(operation.id))

    assert len(fake.calls) == 1
    assert (await review_world.stored(requirement_id)).verified is False
    again = await _check(world, requirement_id)
    assert again.id != operation.id
    assert len(fake.calls) == 2
    assert (await review_world.stored(requirement_id)).verified is True


async def test_the_call_is_recorded_under_the_operation_and_without_the_sentence(monkeypatch):
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)
    _model(monkeypatch, _answer(False, True))

    operation = await _check(world, requirement_id)

    async with get_session() as session:
        (trace,) = (
            (
                await session.execute(
                    select(AgentTrace).where(AgentTrace.tender_id == world["tender"])
                )
            )
            .scalars()
            .all()
        )
    assert (trace.agent_name, trace.status) == ("requirement_verification", "completed")
    assert (trace.operation_id, trace.workflow_run_id) == (operation.id, None)
    assert trace.input_refs == {"requirement_id": str(requirement_id)}


async def test_the_request_writes_one_history_row_naming_its_operation(monkeypatch):
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)
    _model(monkeypatch, _answer(True, True))

    operation = await _check(world, requirement_id)

    (row,) = await review_world.audit_rows(requirement_id)
    assert row.action == "requirement_check_request"
    assert (row.actor_type, row.actor_id) == ("user", str(world["actor"]))
    assert row.event_metadata == {"operation_id": str(operation.id)}
    assert (row.before, row.after) == (None, None)


# --- endings that write nothing -------------------------------------------------


async def test_a_wording_changed_while_the_model_judged_fails_by_name(monkeypatch, caplog):
    caplog.set_level(logging.INFO)  # what the worker logs at
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)

    async def edit() -> None:
        await requirement_service.patch_requirement(
            requirement_id, world["org"], world["actor"], requirement_text=EDITED
        )

    _model(monkeypatch, _answer(True, True), during=edit)

    operation = await _check(world, requirement_id)

    assert (operation.status, operation.error_code) == ("failed", "REQUIREMENT_TEXT_CHANGED")
    assert operation.error_message == "The wording changed while this ran. Check it again."
    stored = await review_world.stored(requirement_id)
    assert (stored.requirement_text, stored.verified) == (EDITED, False)
    assert stored.verification_checked_at is None
    assert _why(stored) == NOTHING
    # The answer was given and not stored: a line says so, and not what it said.
    assert "not written: its text changed" in caplog.text
    assert MARKER not in caplog.text


async def test_a_failed_call_leaves_the_last_answer_as_it_was(monkeypatch):
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)
    fake = _model(monkeypatch, _answer(False, True))
    await _check(world, requirement_id)
    before = await review_world.stored(requirement_id)
    fake.script_malformed("requirement_verification", VerificationOutput)

    operation = await _check(world, requirement_id)

    assert operation.status == "failed"
    after = await review_world.stored(requirement_id)
    assert _why(after) == (False, True, SENTENCE)
    assert after.verification_checked_at == before.verification_checked_at


# --- the source moves -----------------------------------------------------------


async def _on_a_page(monkeypatch) -> dict:
    """A bid whose RFP was really parsed, and a requirement read from its
    part B, with the draft the next extraction would find it by."""
    install_parser(monkeypatch)
    world = await review_world.bid()
    rfp = await parsed_document(world, "v1")
    async with UnitOfWork() as uow:
        created = await uow.requirements.create(
            tender_id=world["tender"],
            display_code="ELIG-001",
            requirement_text=PARTS["B"],
            normalized_text=normalize_text(PARTS["B"]),
            category="eligibility",
            mandatory=True,
            source_chunk_id=(await chunks(rfp))["B"].id,
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
    return {**world, "rfp": rfp, "requirement": created.id}


async def _next_extraction_finds_it_in_a_newer_version(world: dict) -> uuid.UUID:
    """The RFP is replaced, parsed and extracted again, by the real
    services: the requirement moves to the new version's part B. Returns
    that chunk."""
    replacement, _ = await replace(world, world["rfp"], "v2")
    await parse(replacement.id)
    new = (await chunks(replacement.id))["B"]
    persisted = await requirement_service.persist_extraction_results(
        world["tender"],
        [
            RequirementDraft(
                requirement_text=PARTS["B"],
                category="eligibility",
                mandatory=True,
                source_chunk_id=new.id,
                document_id=replacement.id,
            )
        ],
    )
    assert [r.id for r in persisted] == [world["requirement"]], "the premise: it was adopted"
    return new.id


async def test_a_source_moved_while_the_model_judged_fails_by_its_own_name(monkeypatch, caplog):
    """The wording is the same, so it is not "the wording changed"."""
    caplog.set_level(logging.INFO)  # what the worker logs at
    world = await _on_a_page(monkeypatch)
    moved: list[uuid.UUID] = []

    async def move() -> None:
        moved.append(await _next_extraction_finds_it_in_a_newer_version(world))

    _model(monkeypatch, _answer(True, True), during=move)

    operation = await _check(world, world["requirement"])

    assert (operation.status, operation.error_code) == ("failed", "REQUIREMENT_SOURCE_CHANGED")
    assert operation.error_message == (
        "What this requirement was read from changed while this ran. Check it again."
    )
    stored = await review_world.stored(world["requirement"])
    assert [stored.source_chunk_id] == moved
    assert (stored.requirement_text, stored.verified) == (PARTS["B"], False)
    assert stored.verification_checked_at is None
    assert _why(stored) == NOTHING
    assert "not written: its source changed" in caplog.text
    assert MARKER not in caplog.text


async def test_a_moved_source_takes_the_answers_and_leaves_the_verdict(monkeypatch):
    world = await _on_a_page(monkeypatch)
    _model(monkeypatch, _answer(False, True))
    await _check(world, world["requirement"])
    before = await review_world.stored(world["requirement"])
    assert _why(before) == (False, True, SENTENCE), "the premise"

    chunk_id = await _next_extraction_finds_it_in_a_newer_version(world)

    after = await review_world.stored(world["requirement"])
    assert after.source_chunk_id == chunk_id != before.source_chunk_id
    assert _why(after) == NOTHING
    assert after.verified is before.verified is False
    assert after.verification_checked_at == before.verification_checked_at
    assert needs_look(after) == "did_not_match"


async def test_a_matched_requirement_stays_matched_when_its_source_moves(monkeypatch):
    world = await _on_a_page(monkeypatch)
    _model(monkeypatch, _answer(True, True))
    await _check(world, world["requirement"])

    await _next_extraction_finds_it_in_a_newer_version(world)

    after = await review_world.stored(world["requirement"])
    assert (after.verified, _why(after)) == (True, NOTHING)
    assert needs_look(after) is None


# --- cleared with the verdict ---------------------------------------------------


async def _checked(monkeypatch, *, count: int = 1) -> tuple[dict, list[uuid.UUID]]:
    world = await review_world.bid()
    ids = [
        await review_world.requirement(world, f"The bidder shall hold licence {n}.")
        for n in range(count)
    ]
    _model(monkeypatch, *[_answer(False, True)] * count)
    for requirement_id in ids:
        await _check(world, requirement_id)
        assert _why(await review_world.stored(requirement_id)) == (False, True, SENTENCE)
    return world, ids


async def test_an_edit_of_the_wording_clears_the_answers(monkeypatch):
    world, (requirement_id,) = await _checked(monkeypatch)

    await requirement_service.patch_requirement(
        requirement_id, world["org"], world["actor"], requirement_text=EDITED
    )

    stored = await review_world.stored(requirement_id)
    assert (stored.verification_checked_at, _why(stored)) == (None, NOTHING)


async def test_a_review_that_keeps_the_wording_keeps_the_answers(monkeypatch):
    """A confirm, another category, a set aside, a restore, and wording that
    differs only in spacing: the check was of these words."""
    world, (requirement_id,) = await _checked(monkeypatch)
    for changes in (
        {"action": "confirm"},
        {"category": "legal"},
        {"action": "reject"},
        {"action": "restore"},
        {"requirement_text": "The bidder shall  hold licence 0."},
    ):
        await requirement_service.patch_requirement(
            requirement_id, world["org"], world["actor"], **changes
        )
        stored = await review_world.stored(requirement_id)
        assert _why(stored) == (False, True, SENTENCE), changes
        assert stored.verification_checked_at is not None, changes


@pytest.mark.parametrize("wording", ["The bidder shall hold both licences.", None])
async def test_a_merge_clears_the_answers_when_the_words_change(monkeypatch, wording: str | None):
    """The first one survives in place. With its own words kept (None), its
    check still stands."""
    world, (kept, merged_away) = await _checked(monkeypatch, count=2)
    own = (await review_world.stored(kept)).requirement_text

    await requirement_service.merge_requirements(
        [kept, merged_away], wording or own, "experience", True, world["org"], world["actor"]
    )

    stored = await review_world.stored(kept)
    assert _why(stored) == (NOTHING if wording else (False, True, SENTENCE))
    assert (stored.verification_checked_at is None) == bool(wording)


async def test_a_split_clears_the_first_parts_answers_and_gives_the_later_part_none(monkeypatch):
    world, (requirement_id,) = await _checked(monkeypatch)
    own = (await review_world.stored(requirement_id)).requirement_text

    first, later = await requirement_service.split_requirement(
        requirement_id,
        [{"requirement_text": "Part one."}, {"requirement_text": "Part two."}],
        world["org"],
        world["actor"],
        expected_text=own,
    )

    assert first.id == requirement_id
    for part in (first, later):
        stored = await review_world.stored(part.id)
        assert (stored.verification_checked_at, _why(stored)) == (None, NOTHING)


# --- the sentence is nowhere else -----------------------------------------------


async def _tables_holding(needle: str) -> set[str]:
    """Every table with a row whose text, in any column, holds `needle`."""
    async with get_session() as session:
        tables = (
            (
                await session.execute(
                    text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
                )
            )
            .scalars()
            .all()
        )
        holding = set()
        for table in tables:
            found = await session.scalar(
                text(f'SELECT EXISTS (SELECT 1 FROM "{table}" t WHERE t::text LIKE :needle)'),
                {"needle": f"%{needle}%"},
            )
            if found:
                holding.add(table)
        return holding


async def test_the_sentence_is_in_no_other_table_no_log_no_graph_and_no_pack(monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    world, (requirement_id, other) = await _checked(monkeypatch, count=2)
    # Every review, each of which writes the requirement's before and after.
    for changes in (
        {"action": "confirm"},
        {"category": "legal"},
        {"action": "reject", "notes": "Not ours."},
        {"action": "restore"},
        {"requirement_text": EDITED},
    ):
        await requirement_service.patch_requirement(
            requirement_id, world["org"], world["actor"], **changes
        )
    # One still has its sentence while the graph and the pack are read.
    assert MARKER in (await review_world.stored(other)).verification_reasoning
    await graph_service.project_tender(world["tender"])
    async with get_neo4j_session() as session:
        result = await session.run("MATCH (n) RETURN properties(n) AS p")
        nodes = [record["p"] async for record in result]
    assert any(p.get("display_code") for p in nodes), "the premise: requirements are projected"
    async with UnitOfWork() as uow:
        pack = await read_inputs(uow, world["tender"])
    assert str(other) in repr(pack), "the premise: the pack reads this requirement"

    assert await _tables_holding(MARKER) == {"requirements"}
    assert MARKER not in json.dumps(nodes, default=str)
    assert MARKER not in repr(pack)
    # Then a merge and a split of the ones with a sentence, and a check that
    # could not be written.
    third = await review_world.requirement(world, "The bidder shall hold licence 3.")
    _model(monkeypatch, _answer(False, True), _answer(False, True))
    await _check(world, third)
    await requirement_service.merge_requirements(
        [other, third], "Both licences.", "experience", True, world["org"], world["actor"]
    )
    await _check(world, other)
    await requirement_service.split_requirement(
        other,
        [{"requirement_text": "Part one."}, {"requirement_text": "Part two."}],
        world["org"],
        world["actor"],
        expected_text="Both licences.",
    )
    assert await _tables_holding(MARKER) == set()
    assert caplog.records, "the premise: something was logged"
    assert MARKER not in caplog.text


async def test_a_write_the_database_refuses_prints_no_sentence():
    """SQLAlchemy prints a failed statement's values in its error, and the
    worker logs that with its traceback. The trigger is this transaction's
    own and goes when it is not committed."""
    world = await review_world.bid()
    requirement_id = await review_world.requirement(world)
    async with UnitOfWork() as uow:
        await uow.session.execute(
            text(
                "CREATE FUNCTION refuse_a_verdict() RETURNS trigger LANGUAGE plpgsql AS "
                "$$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$"
            )
        )
        await uow.session.execute(
            text(
                "CREATE TRIGGER refuse_a_verdict BEFORE UPDATE ON requirements "
                "FOR EACH ROW EXECUTE FUNCTION refuse_a_verdict()"
            )
        )
        with pytest.raises(DBAPIError, match="refused by the test") as refused:
            await uow.requirements.set_verdict_for_text(
                requirement_id,
                judged_text=review_world.TEXT,
                judged_chunk_id=world["chunk"],
                supported_by_source=False,
                mandatory_language_supported=False,
                reasoning=SENTENCE,
            )
    printed = "".join(traceback.format_exception(refused.value))
    assert "UPDATE requirements" in printed, "the premise: the statement is printed"
    assert MARKER not in printed
