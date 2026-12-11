"""PR 51 (decision 0147): a bid's phase and how its last run ended
(domain/bid_progress.py), the two answers the bid list and the bid read
share. Pure functions, so no database: every case is spelled out here.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

import pytest
from rq.timeouts import JobTimeoutException
from tenderos_backend.agents.llm.client import LLMError
from tenderos_backend.core.enums import RUN_STEPS
from tenderos_backend.domain import bid_progress
from tenderos_backend.domain.bid_progress import (
    JOB_TIMEOUT_TASK_ERROR,
    PHASE_LABELS,
    FailureReason,
    RunOutcome,
    bid_phase,
    failure_reason,
    run_outcome,
)
from tenderos_backend.orchestration.gates import GATE_TYPES

ALICE = uuid.uuid4()
BOB = uuid.uuid4()
MONDAY = datetime(2027, 1, 4, 10, 0, tzinfo=UTC)
TUESDAY = datetime(2027, 1, 5, 10, 0, tzinfo=UTC)


@dataclass(frozen=True)
class Gate:
    gate_type: str
    status: str
    decided_by: uuid.UUID | None = None
    decided_at: datetime | None = None


def _outcome(run_status: str, gates=(), **kwargs) -> RunOutcome | None:
    return run_outcome(
        run_status=run_status,
        step=kwargs.get("step"),
        revision_count=kwargs.get("revision_count", 0),
        run_error_code=kwargs.get("run_error_code"),
        gates=list(gates),
        failed_task_error_code=kwargs.get("failed_task_error_code"),
    )


# ------------------------------------------------------------------- phase


def test_every_step_and_gate_type_has_a_phase_and_a_phrase():
    # A step or gate type added without one would raise KeyError on Home.
    assert set(bid_progress._STEP_PHASES) == set(RUN_STEPS)
    assert set(bid_progress._DOING) == set(RUN_STEPS)
    assert set(bid_progress._GATE_PHASES) == set(GATE_TYPES)
    assert bid_progress._REVISION_STEPS <= set(RUN_STEPS)
    assert set(PHASE_LABELS) == {1, 2, 3}


@pytest.mark.parametrize(
    ("step", "phase"),
    [
        ("planning", 1),
        ("extracting_requirements", 1),
        ("awaiting_requirement_review", 1),
        ("awaiting_cost_budget_review", 2),
        ("running_specialists", 2),
        ("awaiting_commercial_approval", 2),
        ("projecting_graph", 2),
        ("red_teaming", 3),
        ("awaiting_finding_resolution", 3),
        ("awaiting_final_approval", 3),
    ],
)
def test_a_first_pass_step_decides_the_phase(step, phase):
    assert bid_phase(step, 0, None, None) == phase


@pytest.mark.parametrize(
    "step",
    ["awaiting_cost_budget_review", "running_specialists", "drafting", "projecting_graph"],
)
def test_a_revision_pass_stays_in_the_final_check(step):
    # The bid already reached its final check; a revision goes back through
    # these steps without moving the bid back to "Our response".
    assert bid_phase(step, 1, None, None) == 3
    assert bid_phase(step, 0, None, None) == 2


def test_the_requirement_steps_stay_in_phase_one_in_a_revision():
    # A revision never extracts requirements again; were one to, the step
    # still says where the bid is.
    assert bid_phase("extracting_requirements", 2, None, None) == 1


def test_signed_off_is_phase_three_whatever_the_step():
    assert bid_phase(None, 0, None, "signed_off") == 3
    assert bid_phase("planning", 0, None, "signed_off") == 3


def test_an_ended_run_stays_in_the_phase_it_ended_in():
    assert bid_phase("extracting_requirements", 0, None, "failed") == 1
    assert bid_phase("awaiting_compliance_review", 0, "compliance_review", "stopped") == 2


def test_a_run_with_no_step_falls_back_to_its_latest_gate():
    # A run from before migration 055.
    assert bid_phase(None, 0, "requirement_review", None) == 1
    assert bid_phase(None, 0, "commercial_approval", "cancelled") == 2
    assert bid_phase(None, 0, "finding_resolution", "failed") == 3


def test_no_run_or_a_queued_run_is_phase_one():
    assert bid_phase(None, 0, None, None) == 1


@pytest.mark.parametrize(
    ("step", "phase"),
    [
        ("extracting_requirements", 1),
        ("awaiting_cost_budget_review", 2),
        ("running_specialists", 2),
        ("drafting", 2),
        ("projecting_graph", 2),
        ("red_teaming", 3),
        ("awaiting_final_approval", 3),
    ],
)
def test_bid_phase_during_a_redo(step, phase):
    """PR 60 (D19), mutation 18: in a sign-off redo the step alone decides,
    even after a red-team revision earlier in the run (revision_count 1),
    which would otherwise hold the revision steps at 3."""
    assert bid_phase(step, 1, "final_readiness", None, in_sign_off_redo=True) == phase
    # Without the redo, the revision rule still applies as before.
    if step in ("awaiting_cost_budget_review", "running_specialists", "drafting"):
        assert bid_phase(step, 1, "final_readiness", None) == 3


# ----------------------------------------------------------------- outcome


def test_an_active_run_has_no_outcome():
    for status in ("queued", "running", "waiting_for_human"):
        assert _outcome(status, [Gate("requirement_review", "pending")]) is None


def test_signed_off_names_the_final_approval_and_who_gave_it():
    gates = [
        Gate("requirement_review", "approved", ALICE, MONDAY),
        Gate("final_readiness", "approved", BOB, TUESDAY),
        # A later approval of another type is not the sign-off.
        Gate("compliance_review", "approved", ALICE, TUESDAY),
    ]
    assert _outcome("completed", gates) == RunOutcome(
        "signed_off", gate_type="final_readiness", decided_by=BOB, decided_at=TUESDAY
    )


def test_changes_requested_names_the_review_that_asked():
    gates = [
        Gate("requirement_review", "approved", ALICE, MONDAY),
        Gate("commercial_approval", "changes_requested", BOB, TUESDAY),
    ]
    assert _outcome("changes_requested", gates) == RunOutcome(
        "changes_requested", gate_type="commercial_approval", decided_by=BOB, decided_at=TUESDAY
    )


def test_cancelled_names_no_one():
    assert _outcome("cancelled", [Gate("requirement_review", "cancelled")]) == RunOutcome(
        "cancelled"
    )


def test_a_reviewers_stop_is_stopped_not_failed():
    gates = [
        Gate("requirement_review", "approved", ALICE, MONDAY),
        Gate("compliance_review", "rejected", BOB, TUESDAY),
    ]
    assert _outcome("failed", gates, run_error_code="WORKER_LOST") == RunOutcome(
        "stopped", gate_type="compliance_review", decided_by=BOB, decided_at=TUESDAY
    )


def test_a_failure_carries_a_fixed_code_and_a_plain_message():
    outcome = _outcome("failed", step="extracting_requirements", run_error_code="JOB_TIMEOUT")
    assert outcome == RunOutcome(
        "failed", reason=FailureReason("TIMED_OUT", "Timed out taking requirements")
    )


@pytest.mark.parametrize(
    ("run_error_code", "task_error_code", "code"),
    [
        ("JOB_TIMEOUT", None, "TIMED_OUT"),
        ("WORKER_LOST", None, "WORKER_LOST"),
        ("DISPATCH_FAILED", None, "NEXT_STEP_NOT_STARTED"),
        # The run's own code wins over its task's.
        ("WORKER_LOST", "MalformedOutputError", "WORKER_LOST"),
        (None, "JobTimeoutException", "TIMED_OUT"),
        (None, "LLMTimeoutError", "TIMED_OUT"),
        (None, "RateLimitedError", "AI_PROVIDER_FAILED"),
        (None, "DailyQuotaExhaustedError", "AI_PROVIDER_FAILED"),
        (None, "MalformedOutputError", "AI_ANSWER_UNREADABLE"),
        (None, "KeyError", "UNEXPECTED_ERROR"),
        (None, None, "UNEXPECTED_ERROR"),
    ],
)
def test_each_failure_maps_to_one_code(run_error_code, task_error_code, code):
    assert failure_reason(run_error_code, task_error_code, "drafting", 0).code == code


def test_the_message_never_carries_the_exceptions_name():
    reason = failure_reason(None, "IntegrityError", "red_teaming", 0)
    assert reason == FailureReason(
        "UNEXPECTED_ERROR", "Stopped by an unexpected error while checking the proposal"
    )


def test_a_failure_with_no_step_has_a_message_without_one():
    assert failure_reason("WORKER_LOST", None, None, 0) == FailureReason(
        "WORKER_LOST", "The background job was lost"
    )


def test_a_failure_in_a_revision_says_so():
    assert failure_reason(None, "LLMTimeoutError", "drafting", 1).message == (
        "Timed out revising the proposal"
    )
    assert failure_reason(None, "LLMTimeoutError", "drafting", 0).message == (
        "Timed out drafting the proposal"
    )


@pytest.mark.parametrize(
    ("step", "doing"),
    [
        ("running_specialists", "checking compliance, team and pricing"),
        ("drafting", "drafting the proposal"),
    ],
)
def test_a_failure_in_a_redo_names_its_step(step, doing):
    """PR 60 (D19): a run that fails during a sign-off redo, after a red-team
    revision earlier in the run, names the step it was redoing, not the
    revision. run_outcome reads the redo from the run's gates (any sent-back
    sign-off), so the bid list and the bid read agree."""
    gates = [
        Gate("final_readiness", "changes_requested", ALICE, MONDAY),
        Gate("compliance_review", "pending"),
    ]
    outcome = _outcome(
        "failed", gates, step=step, revision_count=1, failed_task_error_code="LLMTimeoutError"
    )
    assert outcome == RunOutcome("failed", reason=FailureReason("TIMED_OUT", f"Timed out {doing}"))
    # Without the sent-back sign-off, the same run reads as a revision.
    revision = _outcome(
        "failed", step=step, revision_count=1, failed_task_error_code="LLMTimeoutError"
    )
    assert revision is not None and revision.reason is not None
    assert revision.reason.message.startswith("Timed out revising")


def test_every_provider_error_has_a_code_of_its_own():
    # A new LLMError subclass added without a code would read "unexpected
    # error" on Home.
    def subclasses(cls: type) -> set[type]:
        found = set(cls.__subclasses__())
        for sub in list(found):
            found |= subclasses(sub)
        return found

    for error in subclasses(LLMError):
        assert bid_progress._TASK_REASONS.get(error.__name__) not in (None, "UNEXPECTED_ERROR"), (
            error.__name__
        )


def test_the_job_timeout_name_is_rqs():
    # Written out in bid_progress (the package does not import rq); a task
    # killed inside a node is marked failed with the exception's class name.
    assert JOB_TIMEOUT_TASK_ERROR == JobTimeoutException.__name__
