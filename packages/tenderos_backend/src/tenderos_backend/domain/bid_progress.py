"""Where a bid is, and how its last run ended: the phase and the outcome
(PR 51, item 66's B3, decision 0147).

Pure functions over what the Home read and the bid read have already
loaded, so both reads give one answer and no screen works either out for
itself. Nothing here touches the database.

- bid_phase: 1 "The tender", 2 "Our response", 3 "Submission".
- run_outcome: signed off, changes requested, cancelled, stopped by a
  reviewer, or failed with a fixed reason code and a plain message. The
  message is built from the code and the step the run ended at ("Timed out
  taking requirements"); an exception's class name or text never reaches it.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Protocol

from tenderos_backend.agents.llm.client import (
    DailyQuotaExhaustedError,
    LLMTimeoutError,
    MalformedOutputError,
    ModelNotFoundError,
    ProviderRequestRejectedError,
    RateLimitedError,
    TransientProviderError,
)
from tenderos_backend.db.models.workflow import (
    RUN_DISPATCH_FAILED,
    RUN_JOB_TIMEOUT,
    RUN_WORKER_LOST,
)

Phase = Literal[1, 2, 3]
# "Submission", not "Signed off": a bid is in phase 3 from its final check
# on, before anybody has signed it off, and the name has to be true then too.
PHASE_LABELS: dict[int, str] = {1: "The tender", 2: "Our response", 3: "Submission"}

# The phase of each step (core/enums.py RUN_STEPS). The four steps a
# revision pass goes through again read 3 when revision_count > 0: the bid
# was already in its final check and stays there.
_STEP_PHASES: dict[str, Phase] = {
    "planning": 1,
    "extracting_requirements": 1,
    "awaiting_requirement_review": 1,
    "awaiting_cost_budget_review": 2,
    "running_specialists": 2,
    "awaiting_compliance_review": 2,
    "awaiting_resource_selection": 2,
    "awaiting_commercial_approval": 2,
    "drafting": 2,
    "projecting_graph": 2,
    "red_teaming": 3,
    "awaiting_finding_resolution": 3,
    "generating_readiness": 3,
    "awaiting_final_approval": 3,
}
_REVISION_STEPS = frozenset(
    {"awaiting_cost_budget_review", "running_specialists", "drafting", "projecting_graph"}
)
# For a run with no step (one from before migration 055): its latest gate.
_GATE_PHASES: dict[str, Phase] = {
    "requirement_review": 1,
    "cost_budget": 2,
    "compliance_review": 2,
    "resource_selection": 2,
    "commercial_approval": 2,
    "finding_resolution": 3,
    "final_readiness": 3,
}

OutcomeKind = Literal["signed_off", "changes_requested", "cancelled", "stopped", "failed"]


def bid_phase(
    step: str | None,
    revision_count: int,
    latest_gate_type: str | None,
    outcome_kind: str | None,
    in_sign_off_redo: bool = False,
) -> Phase:
    """The bid's phase, from its latest run (all None and 0 with no run).
    Signed off is 3; otherwise the step decides; a run with no step falls
    back to its latest gate; anything else (no run, a queued run) is 1. An
    ended run stays in the phase it ended in.

    PR 60 (D19): in a sign-off redo the step decides alone. The revision
    rule (a revision's steps read 3) is for a red-team revision, which never
    leaves the final check; a redo goes back to the step it was sent to,
    and a revision earlier in the run must not hold it at 3."""
    if outcome_kind == "signed_off":
        return 3
    if step is not None:
        if revision_count > 0 and step in _REVISION_STEPS and not in_sign_off_redo:
            return 3
        return _STEP_PHASES[step]
    if latest_gate_type is not None:
        return _GATE_PHASES[latest_gate_type]
    return 1


# ------------------------------------------------------------------ outcome

ReasonCode = Literal[
    "TIMED_OUT",
    "WORKER_LOST",
    "NEXT_STEP_NOT_STARTED",
    "AI_PROVIDER_FAILED",
    "AI_ANSWER_UNREADABLE",
    "UNEXPECTED_ERROR",
]

# A run's own error_code (db/models/workflow.py RUN_ERROR_CODES) wins over
# its tasks'.
_RUN_REASONS: dict[str, ReasonCode] = {
    RUN_JOB_TIMEOUT: "TIMED_OUT",
    RUN_WORKER_LOST: "WORKER_LOST",
    RUN_DISPATCH_FAILED: "NEXT_STEP_NOT_STARTED",
}
# The worker's JOB_TIMEOUT_TASK_ERROR: RQ's JobTimeoutException's class
# name, which a task killed by RQ is marked failed with. Written out because
# this package does not import rq; tests/unit/test_bid_progress.py checks it.
JOB_TIMEOUT_TASK_ERROR = "JobTimeoutException"
# A failed task's error_code is the exception's class name (each node's own
# except block). Anything not listed is UNEXPECTED_ERROR.
_TASK_REASONS: dict[str, ReasonCode] = {
    JOB_TIMEOUT_TASK_ERROR: "TIMED_OUT",
    LLMTimeoutError.__name__: "TIMED_OUT",
    RateLimitedError.__name__: "AI_PROVIDER_FAILED",
    DailyQuotaExhaustedError.__name__: "AI_PROVIDER_FAILED",
    TransientProviderError.__name__: "AI_PROVIDER_FAILED",
    ModelNotFoundError.__name__: "AI_PROVIDER_FAILED",
    ProviderRequestRejectedError.__name__: "AI_PROVIDER_FAILED",
    MalformedOutputError.__name__: "AI_ANSWER_UNREADABLE",
}
# "{doing}" is where the run was, from its step.
_REASON_TEMPLATES: dict[ReasonCode, tuple[str, str]] = {
    # (with a step, without one)
    "TIMED_OUT": ("Timed out {doing}", "Timed out"),
    "WORKER_LOST": (
        "The background job was lost while {doing}",
        "The background job was lost",
    ),
    "NEXT_STEP_NOT_STARTED": (
        "The next step never started after {doing}",
        "The next step never started",
    ),
    "AI_PROVIDER_FAILED": (
        "The AI provider kept failing while {doing}",
        "The AI provider kept failing",
    ),
    "AI_ANSWER_UNREADABLE": (
        "The AI's answer could not be read while {doing}",
        "The AI's answer could not be read",
    ),
    "UNEXPECTED_ERROR": (
        "Stopped by an unexpected error while {doing}",
        "Stopped by an unexpected error",
    ),
}
_DOING: dict[str, str] = {
    "planning": "starting the run",
    "extracting_requirements": "taking requirements",
    "running_specialists": "checking compliance, team and pricing",
    "drafting": "drafting the proposal",
    "projecting_graph": "updating the bid's graph",
    "red_teaming": "checking the proposal",
    "generating_readiness": "checking readiness",
    "awaiting_requirement_review": "waiting at the requirements review",
    "awaiting_cost_budget_review": "waiting at the cost check",
    "awaiting_compliance_review": "waiting at the compliance review",
    "awaiting_resource_selection": "waiting at the team review",
    "awaiting_commercial_approval": "waiting at the pricing review",
    "awaiting_finding_resolution": "waiting at the final check",
    "awaiting_final_approval": "waiting at sign-off",
}
_DOING_IN_A_REVISION: dict[str, str] = {
    "running_specialists": "revising compliance",
    "drafting": "revising the proposal",
}


@dataclass(frozen=True)
class FailureReason:
    code: ReasonCode
    message: str


def failure_reason(
    run_error_code: str | None,
    failed_task_error_code: str | None,
    step: str | None,
    revision_count: int,
    in_sign_off_redo: bool = False,
) -> FailureReason:
    """Why a failed run failed, as a fixed code and its plain message. The
    run's own code first, then its latest failed task's, else
    UNEXPECTED_ERROR (a failure outside any task records nothing).

    PR 60 (D19): the revision wording is for a red-team revision only, as
    in bid_phase. A run that fails during a sign-off redo names its step
    ("drafting the proposal"), even after a revision earlier in the run."""
    code: ReasonCode
    if run_error_code is not None and run_error_code in _RUN_REASONS:
        code = _RUN_REASONS[run_error_code]
    elif failed_task_error_code is not None:
        code = _TASK_REASONS.get(failed_task_error_code, "UNEXPECTED_ERROR")
    else:
        code = "UNEXPECTED_ERROR"
    with_step, without_step = _REASON_TEMPLATES[code]
    if step is None:
        return FailureReason(code, without_step)
    in_a_revision = revision_count > 0 and not in_sign_off_redo
    doing = (_DOING_IN_A_REVISION if in_a_revision else {}).get(step) or _DOING[step]
    return FailureReason(code, with_step.format(doing=doing))


class GateLike(Protocol):
    """What run_outcome reads of a gate (the repository's GateBrief)."""

    @property
    def gate_type(self) -> str: ...

    @property
    def status(self) -> str: ...

    @property
    def decided_by(self) -> uuid.UUID | None: ...

    @property
    def decided_at(self) -> datetime | None: ...


@dataclass(frozen=True)
class RunOutcome:
    kind: OutcomeKind
    # The gate whose decision ended the run: final_readiness when signed
    # off, the one that asked for changes, or the one a reviewer stopped
    # the bid at. None for cancelled and failed.
    gate_type: str | None = None
    decided_by: uuid.UUID | None = None
    decided_at: datetime | None = None
    reason: FailureReason | None = None


def sign_off_sent_back(gates: Sequence[GateLike]) -> bool:
    """PR 60 (D19): whether any of the run's sign-offs was sent back. On a
    run with no outcome yet, or one that failed, this means a sign-off redo
    has started: the run is in it, or at its reopened sign-off. Any, not the
    latest: the order the gates opened in does not matter here."""
    return any(g.gate_type == "final_readiness" and g.status == "changes_requested" for g in gates)


def _deciding_gate(
    gates: Sequence[GateLike], status: str, gate_type: str | None = None
) -> GateLike | None:
    """The latest of the run's gates with this status (and type)."""
    deciding = [
        gate
        for gate in gates
        if gate.status == status and (gate_type is None or gate.gate_type == gate_type)
    ]
    return deciding[-1] if deciding else None


def run_outcome(
    *,
    run_status: str,
    step: str | None,
    revision_count: int,
    run_error_code: str | None,
    gates: Sequence[GateLike],
    failed_task_error_code: str | None,
) -> RunOutcome | None:
    """How the run ended; None while it is still active. `gates` are the
    run's own, oldest first; `failed_task_error_code` is its latest failed
    task's."""
    if run_status == "completed":
        gate = _deciding_gate(gates, "approved", "final_readiness")
        return RunOutcome(
            "signed_off",
            gate_type=gate.gate_type if gate else None,
            decided_by=gate.decided_by if gate else None,
            decided_at=gate.decided_at if gate else None,
        )
    if run_status == "changes_requested":
        gate = _deciding_gate(gates, "changes_requested")
        return RunOutcome(
            "changes_requested",
            gate_type=gate.gate_type if gate else None,
            decided_by=gate.decided_by if gate else None,
            decided_at=gate.decided_at if gate else None,
        )
    if run_status == "cancelled":
        return RunOutcome("cancelled")
    if run_status == "failed":
        stopped_at = _deciding_gate(gates, "rejected")
        if stopped_at is not None:
            return RunOutcome(
                "stopped",
                gate_type=stopped_at.gate_type,
                decided_by=stopped_at.decided_by,
                decided_at=stopped_at.decided_at,
            )
        return RunOutcome(
            "failed",
            reason=failure_reason(
                run_error_code,
                failed_task_error_code,
                step,
                revision_count,
                in_sign_off_redo=sign_off_sent_back(gates),
            ),
        )
    return None
