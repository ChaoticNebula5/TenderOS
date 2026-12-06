"""PR 56: applying a failed knowledge change again (the re-run), and what a
reanalysis that could not evaluate everything now does (D7).

A knowledge selection change is applied to a bid by a reanalysis, recorded
as a claim. A failed claim blocks readiness. A person asks for it to be
applied again (manual_analysis_service.request_reanalysis_rerun); the
operations worker runs the same work under a new attempt's claim
(jobs/operations.py, jobs/reanalysis.rerun_reanalysis).

- The re-run is a new row beside the failed one: the same tender, item and
  state version, the next attempt, the operation's id, the reanalysis lease.
- Readiness blocks on an item whose last ended claim, by (state version,
  attempt), is failed. A completed re-run clears it; a running one does not.
- D7: a reanalysis in which any evaluation or regrounding failed ends its
  claim EVALUATION_FAILED, first delivery or re-run, after finishing every
  other one. A requirement merged away while the job ran is not a failure:
  it is skipped with one info line and not counted.
- The two events a reanalysis writes are insert-if-absent, and a re-run's
  keys carry its attempt.
- The reaper's RQ rule is for attempt 1 only; the lease rule is for all.

Real Postgres, real readiness. The graph and the model are replaced: the
impact preview names the requirements and claims a test wants affected, and
the evaluation and the regrounding are stand-ins that record their calls.
The merged-away tests run the real evaluation instead (only its model call
and its retrieval replaced) against a real merge, so the error the job must
recognise is the one the evaluation raises, not one a stand-in was told to.
"""

import logging
import types
import uuid
from datetime import timedelta

import pytest
from _helpers import register_org_and_tender
from sqlalchemy import func, select, text, update
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.knowledge import KnowledgeItem, TenderKnowledgeSelection
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.models.reanalysis_claim import ReanalysisClaim
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import readiness_blockers
from tenderos_backend.domain.events.outbox_events import (
    EVENT_COMPLIANCE_CHANGED,
    EVENT_PROPOSAL_CHANGED,
)
from tenderos_backend.domain.services import (
    compliance_service,
    graph_service,
    manual_analysis_service,
    operation_service,
    readiness_service,
    reanalysis_service,
    redteam_checks,
    requirement_service,
)
from tenderos_backend.domain.services.proposal_service import RegroundingResult
from tenderos_worker.jobs import reanalysis
from tenderos_worker.jobs.operations import run_operation

pytestmark = pytest.mark.asyncio

_JOB_LOGGER = "tenderos_worker.jobs.reanalysis"
_EVERY_CLAIM = 10_000
FAILED_VERSION = 5


class _ProviderDown(Exception):
    """An evaluation's failure (the provider could not answer)."""


class _Neo4jDown(Exception):
    """A projection's failure: an unexpected error, by class name."""


async def _bid() -> dict:
    tag = uuid.uuid4().hex[:10]
    registered, tender = await register_org_and_tender(
        f"rerun-{tag}@example.com", f"Rerun {tag} Org", "Apply again"
    )
    async with UnitOfWork() as uow:
        item = KnowledgeItem(
            organization_id=registered.organization.id,
            item_type="capability",
            title="ISO 27001 certificate",
            content_fingerprint=uuid.uuid4().hex,
        )
        uow.session.add(item)
        await uow.session.flush()
        uow.session.add(
            TenderKnowledgeSelection(tender_id=tender.id, knowledge_item_id=item.id, selected=True)
        )
        await uow.commit()
        item_id = item.id
    return {
        "org": registered.organization.id,
        "user": registered.user.id,
        "tender": tender.id,
        "item": item_id,
    }


async def _requirements(bid: dict, count: int) -> dict[uuid.UUID, str]:
    """`count` requirements that exist in the bid, each with its wording,
    citing one chunk. For the tests that run the real evaluation."""
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="rfp",
            filename="rfp.docx",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/octet-stream",
            file_size_bytes=10,
            tender_id=bid["tender"],
        )
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text="The bidder shall hold the certificates listed below.",
            normalized_text="the bidder shall hold the certificates listed below.",
            content_hash=uuid.uuid4().hex,
        )
        wording: dict[uuid.UUID, str] = {}
        for number in range(1, count + 1):
            words = f"The bidder shall hold certificate number {number}."
            requirement = await uow.requirements.create(
                tender_id=bid["tender"],
                display_code=f"ELIG-{number:03d}",
                requirement_text=words,
                normalized_text=words,
                category="eligibility",
                mandatory=True,
                source_chunk_id=chunk.id,
                content_fingerprint=uuid.uuid4().hex,
            )
            wording[requirement.id] = words
        await uow.commit()
    return wording


async def _claim_row(
    bid: dict,
    status: str,
    *,
    state_version: int = FAILED_VERSION,
    item: uuid.UUID | None = None,
    code: str = "WORKER_LOST",
) -> uuid.UUID:
    """A first-attempt claim as the job or the reaper leaves it."""
    ended = {
        "running": {},
        "completed": {"completed_at": func.now()},
        "failed": {"failed_at": func.now(), "error_code": code},
    }[status]
    async with UnitOfWork() as uow:
        claim = ReanalysisClaim(
            tender_id=bid["tender"],
            knowledge_item_id=item or bid["item"],
            state_version=state_version,
            status=status,
            claim_token=uuid.uuid4(),
            locked_until=func.now(),
            **ended,
        )
        uow.session.add(claim)
        await uow.session.flush()
        await uow.commit()
        return claim.id


async def _claims(bid: dict, item: uuid.UUID | None = None) -> list[ReanalysisClaim]:
    """The item's claims on the bid, by (state version, attempt)."""
    async with get_session() as session:
        rows = await session.execute(
            select(ReanalysisClaim)
            .where(
                ReanalysisClaim.tender_id == bid["tender"],
                ReanalysisClaim.knowledge_item_id == (item or bid["item"]),
            )
            .order_by(ReanalysisClaim.state_version, ReanalysisClaim.attempt)
        )
        return list(rows.scalars().all())


async def _set_claim(claim_id: uuid.UUID, **values) -> None:
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(ReanalysisClaim).where(ReanalysisClaim.id == claim_id).values(**values)
        )
        await uow.commit()


class _Work:
    """The job's work, replaced. `requirements` and `claims` are what the
    impact preview says the item affects; an id in `failing` raises when it
    is evaluated or regrounded. Records every call.

    `real_evaluation`: the requirements are rows of the bid and the real
    evaluation runs for each (compliance_service's, which reads the
    requirement, asks the model and writes the answer). Only the model's
    answer and the retrieval are replaced, and `during_evaluation` runs
    where the model is asked: after the evaluation read the requirement and
    before it writes."""

    def __init__(self, monkeypatch, requirements=(), claims=(), *, real_evaluation=False) -> None:
        self.requirements = list(requirements)
        self.claims = list(claims)
        self.failing: set[uuid.UUID] = set()
        self.evaluated: list[dict] = []
        self.regrounded: list[uuid.UUID] = []
        self.projections = 0
        self.during_evaluation = None
        # One entry per requirement, as a real requirement has.
        self._entries = {r: uuid.uuid4() for r in self.requirements}

        async def project_tender(_tender_id):
            self.projections += 1

        async def preview_impact(_tender_id, _knowledge_item_id):
            return [
                {"labels": ["Requirement"], "affected": {"id": str(r)}} for r in self.requirements
            ] + [{"labels": ["ProposalClaim"], "affected": {"id": str(c)}} for c in self.claims]

        async def no_contradictions(_tender_id):
            return []

        really_evaluate = compliance_service.evaluate_compliance_for_requirement

        async def model_answers(_client, _model, _words, _candidates, _tender_id, **_owners):
            if self.during_evaluation is not None:
                await self.during_evaluation()
            return ComplianceProposal(
                status="non_compliant",
                evidence_refs=[],
                confidence=0.5,
                reasoning_summary="The reanalysis.",
            )

        async def no_knowledge(*_args, **_kwargs):
            return []

        async def evaluate(client, model, requirement_id, **owners):
            self.evaluated.append({"requirement": requirement_id, **owners})
            if real_evaluation:
                if requirement_id in self.failing:
                    raise _ProviderDown("rate limited")
                return await really_evaluate(client, model, requirement_id, **owners)
            if self.during_evaluation is not None:
                await self.during_evaluation()
            if requirement_id in self.failing:
                raise _ProviderDown("rate limited")
            return types.SimpleNamespace(id=self._entries[requirement_id], status="non_compliant")

        async def reground(_uow, claim_id):
            self.regrounded.append(claim_id)
            if claim_id in self.failing:
                raise _ProviderDown("could not reground")
            return RegroundingResult(
                status="grounded", reason="test", evidence_link_ids_considered=[]
            )

        monkeypatch.setattr(graph_service, "project_tender", project_tender)
        monkeypatch.setattr(graph_service, "preview_impact", preview_impact)
        monkeypatch.setattr(redteam_checks, "check_graph_contradictions", no_contradictions)
        monkeypatch.setattr(reanalysis, "_build_llm_client", lambda _organization_id: object())
        monkeypatch.setattr(reanalysis, "evaluate_compliance_for_requirement", evaluate)
        monkeypatch.setattr(reanalysis, "reground_claim", reground)
        if real_evaluation:
            monkeypatch.setattr(compliance_service, "propose_compliance", model_answers)
            monkeypatch.setattr(compliance_service, "search_company_knowledge", no_knowledge)

    def entry_ids(self) -> list[uuid.UUID]:
        return list(self._entries.values())


async def _rerun(bid: dict, claim_id: uuid.UUID) -> AsyncOperation:
    """The request, then the worker's job. Returns the operation as it ended."""
    requested = await manual_analysis_service.request_reanalysis_rerun(
        claim_id, bid["org"], bid["user"]
    )
    assert requested.created is True
    assert requested.operation.target_id == bid["item"]
    await run_operation(str(requested.operation.id))
    operation = await operation_service.get_operation(requested.operation.id)
    assert operation is not None
    return operation


async def _not_applied(bid: dict) -> list[dict]:
    result = await readiness_service.evaluate_readiness(bid["tender"])
    return [b for b in result.blockers if b["category"] == readiness_service.REANALYSIS_NOT_APPLIED]


def _hashed(blocker: dict) -> dict:
    """The keys of a blocker the report's identity reads."""
    return {key: blocker.get(key) for key in readiness_blockers.HASHED_KEYS}


async def _event_keys(event_type: str, aggregate_ids: list[uuid.UUID]) -> list[str]:
    async with get_session() as session:
        rows = await session.execute(
            select(OutboxEvent.idempotency_key)
            .where(
                OutboxEvent.event_type == event_type,
                OutboxEvent.aggregate_id.in_(aggregate_ids),
            )
            .order_by(OutboxEvent.idempotency_key)
        )
        return list(rows.scalars().all())


# --- the attempt row ---------------------------------------------------------


async def test_a_rerun_is_a_new_attempt_under_its_operation_and_completing_it_clears_readiness(
    monkeypatch,
):
    bid = await _bid()
    requirement_id = uuid.uuid4()
    work = _Work(monkeypatch, requirements=[requirement_id])
    failed_id = await _claim_row(bid, "failed")
    assert [b["target_id"] for b in await _not_applied(bid)] == [str(bid["item"])]

    operation = await _rerun(bid, failed_id)

    assert (operation.kind, operation.status, operation.error_code) == (
        "reanalysis_rerun",
        "succeeded",
        None,
    )
    failed, attempt = await _claims(bid)
    # The failed row is as it was: a failed claim is final.
    assert (failed.id, failed.status, failed.attempt, failed.error_code) == (
        failed_id,
        "failed",
        1,
        "WORKER_LOST",
    )
    assert failed.operation_id is None
    # The new row: the same change, the next attempt, this operation.
    assert (attempt.state_version, attempt.attempt) == (FAILED_VERSION, 2)
    assert attempt.operation_id == operation.id
    assert (attempt.status, attempt.error_code) == ("completed", None)
    assert attempt.completed_at is not None
    # Both times are the database clock's now() in the one insert, so the
    # lease is exact: the workflow queue's 1800 s job timeout + 60 s.
    assert (attempt.locked_until - attempt.created_at).total_seconds() == 1860
    assert reanalysis_service.REANALYSIS_LEASE == timedelta(seconds=1860)
    # Its model calls are recorded under the new attempt's claim, which
    # names the operation.
    assert [(e["requirement"], e["reanalysis_claim_id"]) for e in work.evaluated] == [
        (requirement_id, attempt.id)
    ]
    assert await _not_applied(bid) == []


@pytest.mark.parametrize("moved_on", [False, True], ids=["bid-at-the-failed-version", "bid-moved"])
async def test_the_attempt_keeps_the_failed_changes_version_wherever_the_bid_is_now(
    monkeypatch, moved_on
):
    """The state version is the change's identity, not what is read. A bid
    that has not moved since the failure would give a row at "the current
    version" the failed row's own key; and a completed row at an equal
    version would not clear a rule that compares versions alone."""
    bid = await _bid()
    _Work(monkeypatch)
    async with get_session() as session:
        await session.execute(
            text("UPDATE tenders SET state_version = :v WHERE id = :id"),
            {"v": FAILED_VERSION + (4 if moved_on else 0), "id": bid["tender"]},
        )
        await session.commit()
    failed_id = await _claim_row(bid, "failed")

    operation = await _rerun(bid, failed_id)

    assert operation.status == "succeeded"
    _failed, attempt = await _claims(bid)
    assert (attempt.state_version, attempt.attempt, attempt.status) == (
        FAILED_VERSION,
        2,
        "completed",
    )
    assert await _not_applied(bid) == []


async def test_a_claim_can_be_claimed_for_a_rerun_once(monkeypatch):
    """Two operations for one failed claim cannot both start an attempt:
    the second finds attempt 2's row and gets nothing."""
    bid = await _bid()
    failed_id = await _claim_row(bid, "failed")
    requested = await manual_analysis_service.request_reanalysis_rerun(
        failed_id, bid["org"], bid["user"]
    )
    operation_id = requested.operation.id

    first = await reanalysis_service.claim_rerun(bid["tender"], bid["item"], operation_id)
    second = await reanalysis_service.claim_rerun(bid["tender"], bid["item"], operation_id)

    assert first is not None and (first.state_version, first.attempt) == (FAILED_VERSION, 2)
    assert second is None
    assert [(c.attempt, c.status) for c in await _claims(bid)] == [(1, "failed"), (2, "running")]


async def test_a_change_applied_meanwhile_leaves_the_rerun_nothing_to_do(monkeypatch, caplog):
    bid = await _bid()
    work = _Work(monkeypatch, requirements=[uuid.uuid4()])
    failed_id = await _claim_row(bid, "failed")
    requested = await manual_analysis_service.request_reanalysis_rerun(
        failed_id, bid["org"], bid["user"]
    )
    # A later change of the item was applied before the job started.
    await _claim_row(bid, "completed", state_version=FAILED_VERSION + 2)

    with caplog.at_level(logging.INFO, logger=_JOB_LOGGER):
        await run_operation(str(requested.operation.id))

    operation = await operation_service.get_operation(requested.operation.id)
    assert (operation.status, operation.error_code) == ("succeeded", None)
    assert [(c.state_version, c.attempt) for c in await _claims(bid)] == [
        (FAILED_VERSION, 1),
        (FAILED_VERSION + 2, 1),
    ]
    assert work.evaluated == [] and work.projections == 0
    assert any("no failed change to apply again" in r.getMessage() for r in caplog.records)


# --- readiness across attempts (check 5) --------------------------------------


async def test_the_blocker_is_the_same_before_during_and_after_a_failed_rerun_and_gone_after_one_completes(
    monkeypatch, caplog
):
    """The blocker holds the item and who selected it, and nothing of a
    claim: no claim id, version, attempt, code or time. So a re-run that
    fails leaves the report's identity alone, and a waiver given for it is
    for the same blocker. Only a completed attempt removes it."""
    bid = await _bid()
    requirement_id = uuid.uuid4()
    work = _Work(monkeypatch, requirements=[requirement_id])
    failed_id = await _claim_row(bid, "failed")
    (before,) = await _not_applied(bid)
    during: list[dict] = []

    async def _read_readiness() -> None:
        during.extend(await _not_applied(bid))

    work.during_evaluation = _read_readiness
    work.failing = {requirement_id}

    with caplog.at_level(logging.WARNING, logger=_JOB_LOGGER):
        operation = await _rerun(bid, failed_id)

    # The re-run failed: one evaluation could not be worked out.
    assert (operation.status, operation.error_code) == ("failed", "EVALUATION_FAILED")
    assert operation.error_message == (
        "Some compliance answers could not be worked out again. Try again."
    )
    first, second = await _claims(bid)
    assert (second.attempt, second.status, second.error_code) == (2, "failed", "EVALUATION_FAILED")
    assert second.reaped_rule is None
    (after_failure,) = await _not_applied(bid)
    assert len(during) == 1, "a running re-run does not clear the blocker"
    assert _hashed(before) == _hashed(during[0]) == _hashed(after_failure)
    assert (before["target_id"], before["reason"]) == (str(bid["item"]), "item_selected")
    # Nothing of either attempt is in it.
    for value in (failed_id, second.id, "EVALUATION_FAILED", "WORKER_LOST"):
        assert str(value) not in repr(after_failure)

    # A failed re-run can be re-run: the blocking claim is now attempt 2.
    work.during_evaluation = None
    work.failing = set()
    operation = await _rerun(bid, second.id)

    assert operation.status == "succeeded"
    assert [(c.attempt, c.status) for c in await _claims(bid)] == [
        (1, "failed"),
        (2, "failed"),
        (3, "completed"),
    ]
    assert await _not_applied(bid) == []


async def test_a_later_changes_failure_blocks_again_after_a_completed_rerun(monkeypatch):
    """The order is (state version, attempt): a completed attempt 2 of an
    earlier change does not hide a later change's failure."""
    bid = await _bid()
    _Work(monkeypatch)
    failed_id = await _claim_row(bid, "failed")
    await _rerun(bid, failed_id)
    assert await _not_applied(bid) == []

    await _claim_row(bid, "failed", state_version=FAILED_VERSION + 3, code="GRAPH_STALE")

    assert [b["target_id"] for b in await _not_applied(bid)] == [str(bid["item"])]


# --- D7 ------------------------------------------------------------------------


@pytest.mark.parametrize("what_fails", ["an-evaluation", "a-regrounding"])
async def test_a_first_delivery_in_which_something_failed_ends_evaluation_failed(
    monkeypatch, caplog, what_fails
):
    """Until PR 56 this claim completed: a reanalysis in which every call
    was rate limited left no trace in readiness. The loops still finish
    everything they can; the job returns normally, as for GRAPH_STALE, so RQ
    records it finished and nothing retries it."""
    bid = await _bid()
    requirements = [uuid.uuid4(), uuid.uuid4()]
    claims = [uuid.uuid4(), uuid.uuid4()]
    work = _Work(monkeypatch, requirements=requirements, claims=claims)
    work.failing = {requirements[0]} if what_fails == "an-evaluation" else {claims[0]}

    with caplog.at_level(logging.WARNING, logger=_JOB_LOGGER):
        await reanalysis.reanalyze_knowledge_selection_change(
            str(bid["tender"]), str(bid["item"]), FAILED_VERSION
        )

    (claim,) = await _claims(bid)
    assert (claim.attempt, claim.status, claim.error_code, claim.reaped_rule) == (
        1,
        "failed",
        "EVALUATION_FAILED",
        None,
    )
    assert claim.failed_at is not None and claim.completed_at is None
    # One failure did not stop the others.
    assert sorted(e["requirement"] for e in work.evaluated) == sorted(requirements)
    assert sorted(work.regrounded) == sorted(claims)
    (warning,) = [r for r in caplog.records if "reanalysis failed" in r.getMessage()]
    assert warning.levelno == logging.WARNING
    assert "EVALUATION_FAILED" in warning.getMessage()
    assert "1 evaluation(s) or regrounding(s) failed" in warning.getMessage()
    assert [b["target_id"] for b in await _not_applied(bid)] == [str(bid["item"])]
    # A second delivery of the same event does nothing: failed is final.
    await reanalysis.reanalyze_knowledge_selection_change(
        str(bid["tender"]), str(bid["item"]), FAILED_VERSION
    )
    assert len(work.evaluated) == 2


async def test_a_first_delivery_in_which_everything_worked_completes(monkeypatch):
    bid = await _bid()
    work = _Work(monkeypatch, requirements=[uuid.uuid4()], claims=[uuid.uuid4()])

    await reanalysis.reanalyze_knowledge_selection_change(
        str(bid["tender"]), str(bid["item"]), FAILED_VERSION
    )

    (claim,) = await _claims(bid)
    assert (claim.status, claim.error_code) == ("completed", None)
    assert len(work.evaluated) == 1 and len(work.regrounded) == 1
    assert await _not_applied(bid) == []


# --- a requirement merged away while the job ran -------------------------------

_SKIPPED = "no longer exists (merged into another requirement); evaluation skipped"


def _merge_away_once(bid: dict, work: _Work, wording: dict, when: str, pair=None) -> dict:
    """Sets `work.during_evaluation`: the first time the model is asked
    about one of `pair`, a person merges the pair, and one of the two is
    deleted. `when` says which: the one being evaluated at that moment
    ("during-its-own-evaluation": its answer's write finds no requirement)
    or the other one, whose turn is still to come ("before-its-turn": its
    evaluation's first read finds none). The loop's order is a set's, so
    which requirement is "the one being evaluated" is read from the calls.
    The merged wording is the survivor's own, so its words do not change.
    Returns a dict that holds `gone` and `kept` once the merge has run."""
    pair = list(pair or wording)
    merged: dict = {}

    async def merge() -> None:
        current = work.evaluated[-1]["requirement"]
        if merged or current not in pair:
            return
        (other,) = [r for r in pair if r != current]
        gone, kept = (current, other) if when == "during-its-own-evaluation" else (other, current)
        await requirement_service.merge_requirements(
            [kept, gone], wording[kept], "eligibility", True, bid["org"], uuid.uuid4()
        )
        merged.update(gone=gone, kept=kept)

    work.during_evaluation = merge
    return merged


@pytest.mark.parametrize("when", ["during-its-own-evaluation", "before-its-turn"])
async def test_a_requirement_merged_away_while_the_job_ran_is_skipped_and_the_claim_completes(
    monkeypatch, caplog, when
):
    """PR 56's first commit counted it as a failed evaluation: the claim
    ended EVALUATION_FAILED, readiness blocked until a person applied the
    change again, and the alert pointed at the provider, all for a
    requirement a person had merged into another. It is out of the bid
    (plan item 126's rule, which the run's compliance step and the check's
    REQUIREMENT_GONE follow), so the job skips it and counts nothing. The
    real evaluation against a real merge, both places it can notice."""
    bid = await _bid()
    wording = await _requirements(bid, 2)
    work = _Work(monkeypatch, requirements=list(wording), real_evaluation=True)
    merged = _merge_away_once(bid, work, wording, when)

    with caplog.at_level(logging.INFO, logger=_JOB_LOGGER):
        await reanalysis.reanalyze_knowledge_selection_change(
            str(bid["tender"]), str(bid["item"]), FAILED_VERSION
        )

    assert set(merged) == {"gone", "kept"}, "the merge ran"
    (claim,) = await _claims(bid)
    assert (claim.status, claim.error_code) == ("completed", None)
    assert claim.completed_at is not None and claim.failed_at is None
    assert len(work.evaluated) == 2, "the loop reached the merged-away requirement"
    records = [r for r in caplog.records if r.name == _JOB_LOGGER]
    (skipped,) = [r for r in records if _SKIPPED in r.getMessage()]
    assert skipped.levelno == logging.INFO
    assert f"requirement {merged['gone']} no longer exists" in skipped.getMessage()
    assert not [r for r in records if r.levelno >= logging.WARNING], "not a failure"
    (ran,) = [r for r in records if "reanalysis ran" in r.getMessage()]
    assert "requirements=2" in ran.getMessage() and "failed=0" in ran.getMessage()
    # The survivor has its answer and its event; the other one has no row.
    async with UnitOfWork() as uow:
        assert await uow.requirements.get(merged["gone"]) is None
        assert await uow.compliance.get_compliance_entry_by_requirement(merged["gone"]) is None
        entry = await uow.compliance.get_compliance_entry_by_requirement(merged["kept"])
    assert entry is not None
    assert len(await _event_keys(EVENT_COMPLIANCE_CHANGED, [entry.id])) == 1
    assert await _not_applied(bid) == []


async def test_a_real_failure_beside_a_merged_away_requirement_still_ends_evaluation_failed(
    monkeypatch, caplog
):
    """Only the requirement that is gone is let through. The provider
    failing for another requirement in the same job is counted, once, and
    ends the claim as D7 decided; the one that worked keeps its answer."""
    bid = await _bid()
    wording = await _requirements(bid, 3)
    *pair, provider_fails = list(wording)
    work = _Work(monkeypatch, requirements=list(wording), real_evaluation=True)
    work.failing = {provider_fails}
    merged = _merge_away_once(bid, work, wording, "during-its-own-evaluation", pair=pair)

    with caplog.at_level(logging.INFO, logger=_JOB_LOGGER):
        await reanalysis.reanalyze_knowledge_selection_change(
            str(bid["tender"]), str(bid["item"]), FAILED_VERSION
        )

    assert set(merged) == {"gone", "kept"}, "the merge ran"
    (claim,) = await _claims(bid)
    assert (claim.status, claim.error_code) == ("failed", "EVALUATION_FAILED")
    assert len(work.evaluated) == 3, "neither ending stopped the loop"
    records = [r for r in caplog.records if r.name == _JOB_LOGGER]
    (skipped,) = [r for r in records if _SKIPPED in r.getMessage()]
    assert f"requirement {merged['gone']} no longer exists" in skipped.getMessage()
    (failure,) = [r for r in records if r.levelno == logging.ERROR]
    assert f"compliance evaluation failed for requirement {provider_fails}" in failure.getMessage()
    (warning,) = [r for r in records if "reanalysis failed" in r.getMessage()]
    assert "1 evaluation(s) or regrounding(s) failed" in warning.getMessage()
    async with UnitOfWork() as uow:
        assert await uow.compliance.get_compliance_entry_by_requirement(merged["kept"]) is not None
    assert [b["target_id"] for b in await _not_applied(bid)] == [str(bid["item"])]


# --- the other two endings of a re-run -----------------------------------------


async def test_a_rerun_on_a_bid_that_keeps_moving_ends_bid_kept_changing(monkeypatch):
    bid = await _bid()
    _Work(monkeypatch)
    sleeps: list[float] = []

    async def sleep(seconds: float) -> None:
        sleeps.append(seconds)

    async def always_stale(tender_id, _knowledge_item_id):
        raise graph_service.GraphStaleError(tender_id, 8, 7)

    monkeypatch.setattr(reanalysis, "asyncio", types.SimpleNamespace(sleep=sleep))
    monkeypatch.setattr(graph_service, "preview_impact", always_stale)
    failed_id = await _claim_row(bid, "failed")

    operation = await _rerun(bid, failed_id)

    assert (operation.status, operation.error_code) == ("failed", "BID_KEPT_CHANGING")
    assert operation.error_message == (
        "The bid kept changing while this ran. Try again when the edits have settled."
    )
    assert sleeps == [2.0, 5.0, 10.0, 20.0]
    _failed, attempt = await _claims(bid)
    assert (attempt.attempt, attempt.status, attempt.error_code) == (2, "failed", "GRAPH_STALE")
    assert len(await _not_applied(bid)) == 1


async def test_an_unexpected_error_in_a_rerun_is_stored_as_internal_error_never_a_class_name(
    monkeypatch, caplog
):
    bid = await _bid()
    _Work(monkeypatch)

    async def projection_down(_tender_id):
        raise _Neo4jDown("bolt://graph:7687 refused: secret detail")

    monkeypatch.setattr(graph_service, "project_tender", projection_down)
    failed_id = await _claim_row(bid, "failed")

    with caplog.at_level(logging.WARNING):
        operation = await _rerun(bid, failed_id)

    assert (operation.status, operation.error_code) == ("failed", "INTERNAL_ERROR")
    assert "secret" not in (operation.error_message or "")
    _failed, attempt = await _claims(bid)
    assert (attempt.attempt, attempt.status, attempt.error_code) == (2, "failed", "INTERNAL_ERROR")
    # The class name is in the job's log line, for whoever reads the log.
    (line,) = [
        r for r in caplog.records if r.name == _JOB_LOGGER and "reanalysis failed" in r.getMessage()
    ]
    assert line.levelno == logging.ERROR
    assert "_Neo4jDown" in line.getMessage() and "INTERNAL_ERROR" in line.getMessage()
    assert "secret" not in line.getMessage()


# --- the two events' keys ------------------------------------------------------


async def test_a_reruns_events_carry_its_attempt_beside_the_first_attempts(monkeypatch):
    """The first attempt reported one requirement and one claim before it
    failed on another. The re-run has the same state version; with the same
    keys its two reports would be dropped as repeats."""
    bid = await _bid()
    reported, failing = uuid.uuid4(), uuid.uuid4()
    claim_id = uuid.uuid4()
    work = _Work(monkeypatch, requirements=[reported, failing], claims=[claim_id])
    work.failing = {failing}
    await reanalysis.reanalyze_knowledge_selection_change(
        str(bid["tender"]), str(bid["item"]), FAILED_VERSION
    )
    (first,) = await _claims(bid)
    assert first.error_code == "EVALUATION_FAILED"
    work.failing = set()

    operation = await _rerun(bid, first.id)

    assert operation.status == "succeeded"
    compliance_keys = await _event_keys(EVENT_COMPLIANCE_CHANGED, work.entry_ids())
    assert compliance_keys == sorted(
        [
            f"compliance_changed:{reported}:{FAILED_VERSION}",
            f"compliance_changed:{reported}:{FAILED_VERSION}:attempt2",
            f"compliance_changed:{failing}:{FAILED_VERSION}:attempt2",
        ]
    )
    assert await _event_keys(EVENT_PROPOSAL_CHANGED, [claim_id]) == [
        f"proposal_changed:{claim_id}:{FAILED_VERSION}",
        f"proposal_changed:{claim_id}:{FAILED_VERSION}:attempt2",
    ]


async def test_a_delivery_that_takes_over_a_lapsed_claim_repeats_its_keys_without_failing(
    monkeypatch,
):
    """A first delivery wrote its events and its job died before completing
    the claim. The delivery that takes the claim over evaluates again and
    writes the same keys: a no-op, not an error. With a plain insert each
    repeat was an IntegrityError, which rolled back the regrounding sharing
    its transaction and, since D7, would end the claim EVALUATION_FAILED
    although every evaluation worked."""
    bid = await _bid()
    requirement_id, claim_id = uuid.uuid4(), uuid.uuid4()
    work = _Work(monkeypatch, requirements=[requirement_id], claims=[claim_id])
    await reanalysis.reanalyze_knowledge_selection_change(
        str(bid["tender"]), str(bid["item"]), FAILED_VERSION
    )
    (claim,) = await _claims(bid)
    assert claim.status == "completed"
    # As if that job had died just before completing: running, lease lapsed.
    await _set_claim(
        claim.id,
        status="running",
        completed_at=None,
        locked_until=func.now() - timedelta(seconds=1),
    )

    await reanalysis.reanalyze_knowledge_selection_change(
        str(bid["tender"]), str(bid["item"]), FAILED_VERSION
    )

    (claim,) = await _claims(bid)
    assert (claim.status, claim.error_code, claim.attempt) == ("completed", None, 1)
    assert len(work.evaluated) == 2 and len(work.regrounded) == 2
    assert await _event_keys(EVENT_COMPLIANCE_CHANGED, work.entry_ids()) == [
        f"compliance_changed:{requirement_id}:{FAILED_VERSION}"
    ]
    assert await _event_keys(EVENT_PROPOSAL_CHANGED, [claim_id]) == [
        f"proposal_changed:{claim_id}:{FAILED_VERSION}"
    ]


# --- the reaper ----------------------------------------------------------------


async def test_the_rq_rule_leaves_a_reruns_claim_alone_and_the_lease_rule_ends_it(monkeypatch):
    """reanalysis_job_id names the first delivery's job, which for a claim
    being re-run was filed as failed long ago. Asked about attempt 2, the RQ
    rule would end a re-run the moment it started."""
    bid = await _bid()
    failed_id = await _claim_row(bid, "failed")
    requested = await manual_analysis_service.request_reanalysis_rerun(
        failed_id, bid["org"], bid["user"]
    )
    rerun = await reanalysis_service.claim_rerun(bid["tender"], bid["item"], requested.operation.id)
    assert rerun is not None
    # A first attempt for another item at the same version: the same job id.
    other_item = uuid.uuid4()
    other_id = await _claim_row(bid, "running", item=other_item)
    await _set_claim(other_id, locked_until=func.now() + timedelta(hours=1))
    job_id = reanalysis_service.reanalysis_job_id(bid["tender"], FAILED_VERSION)
    asked: list[str] = []

    async def verdict(asked_job_id: str) -> str | None:
        asked.append(asked_job_id)
        return "failed" if asked_job_id == job_id else None

    reaped = await reanalysis_service.reap_lost_reanalyses(_EVERY_CLAIM, verdict)

    assert [r.claim_id for r in reaped if r.job_id == job_id] == [other_id]
    assert asked.count(job_id) == 1, "asked once, for the first attempt only"
    _failed, attempt = await _claims(bid)
    assert (attempt.id, attempt.status) == (rerun.claim_id, "running")
    (other,) = await _claims(bid, other_item)
    assert (other.status, other.error_code, other.reaped_rule) == (
        "failed",
        "WORKER_LOST",
        "failed",
    )

    # Its lease lapses: the lease rule is for every attempt.
    await _set_claim(rerun.claim_id, locked_until=func.now() - timedelta(seconds=1))
    lapsed = await reanalysis_service.reap_lapsed_reanalyses(_EVERY_CLAIM)

    assert rerun.claim_id in [r.claim_id for r in lapsed]
    _failed, attempt = await _claims(bid)
    assert (attempt.status, attempt.error_code, attempt.reaped_rule) == (
        "failed",
        "WORKER_LOST",
        "lease",
    )
    # And that attempt is now the item's blocking claim, the one a person
    # is offered to apply again. The other claim blocks too, but its item
    # does not exist, so there is nothing to apply again.
    page = await manual_analysis_service.list_reanalysis_claims(bid["tender"], 50)
    assert {row.claim.id: (row.blocks_readiness, row.rerunnable) for row in page.rows} == {
        failed_id: (False, False),
        attempt.id: (True, True),
        other_id: (True, False),
    }


# --- the request's history row ---------------------------------------------------


async def test_the_request_writes_one_history_row_naming_the_item_and_the_claim():
    bid = await _bid()
    failed_id = await _claim_row(bid, "failed")

    first = await manual_analysis_service.request_reanalysis_rerun(
        failed_id, bid["org"], bid["user"]
    )
    again = await manual_analysis_service.request_reanalysis_rerun(
        failed_id, bid["org"], bid["user"]
    )

    assert (first.created, again.created) == (True, False)
    assert again.operation.id == first.operation.id
    assert (first.operation.kind, first.operation.target_id) == ("reanalysis_rerun", bid["item"])
    async with get_session() as session:
        rows = list(
            (
                await session.execute(
                    select(AuditEvent).where(
                        AuditEvent.tender_id == bid["tender"],
                        AuditEvent.action == "reanalysis_rerun_request",
                    )
                )
            )
            .scalars()
            .all()
        )
    (row,) = rows
    assert (row.actor_type, row.actor_id) == ("user", str(bid["user"]))
    assert (row.target_type, row.target_id) == ("knowledge_item", bid["item"])
    assert row.event_metadata == {
        "operation_id": str(first.operation.id),
        "reanalysis_claim_id": str(failed_id),
    }
