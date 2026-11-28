"""orchestration/retry.py::classify_task_failure - B16 Group 4's real
retry-semantics decision (major finding #17), previously a TODO(human)
scaffold with no implementation. Pure function, no LLM cost, no DB -
covers every exception branch plus both ceiling checks (max_attempts,
retry_budget_remaining) independently, since either one must win over
an otherwise-retryable exception type.
"""

import pytest
from tenderos_backend.agents.llm.client import (
    DailyQuotaExhaustedError,
    LLMTimeoutError,
    MalformedOutputError,
    ModelNotFoundError,
    ProviderRequestRejectedError,
    RateLimitedError,
    TransientProviderError,
)
from tenderos_backend.orchestration.retry import (
    MAX_PROVIDER_RETRY_AFTER_SECONDS,
    JobTimedOutError,
    classify_task_failure,
)

# Plan item 123a: migration 049's default, the ceiling for a provider failure.
_TASK_MAX_ATTEMPTS = 4


def test_model_not_found_is_always_terminal():
    decision = classify_task_failure(
        ModelNotFoundError("no such model"),
        attempt_count=0,
        max_attempts=5,
        retry_budget_remaining=10,
    )
    assert decision.should_retry is False


def test_a_request_the_provider_rejected_is_always_terminal():
    # PR 28 review: a 4xx other than 404 and 429. Before, the SDK's own
    # ClientError took the unknown branch and was retried once.
    decision = classify_task_failure(
        ProviderRequestRejectedError(400, "INVALID_ARGUMENT"),
        attempt_count=0,
        max_attempts=5,
        retry_budget_remaining=10,
    )
    assert decision.should_retry is False


def test_an_llm_timeout_is_retried_once_after_the_task_level_backoff_as_for_a_5xx():
    # PR 29 (Q4 a): exactly the 5xx rule. The workflow job classifies after
    # mark_task_failed has counted the failure, so the first failure arrives
    # with attempt_count 1: 30 s x 2^1 = 60 s.
    decision = classify_task_failure(
        LLMTimeoutError("no answer within the 180 s call deadline"),
        attempt_count=1,
        max_attempts=2,
        retry_budget_remaining=10,
    )
    assert decision.should_retry is True
    assert decision.delay_seconds == 60.0
    assert decision.budget_cost == 1


def test_a_second_llm_timeout_is_not_retried():
    decision = classify_task_failure(
        LLMTimeoutError("no answer within the 180 s call deadline"),
        attempt_count=2,
        max_attempts=2,
        retry_budget_remaining=10,
    )
    assert decision.should_retry is False


def test_an_llm_timeout_with_no_budget_left_is_not_retried():
    decision = classify_task_failure(
        LLMTimeoutError("no answer within the 180 s call deadline"),
        attempt_count=1,
        max_attempts=2,
        retry_budget_remaining=0,
    )
    assert decision.should_retry is False


def test_malformed_output_is_terminal_not_retried_a_third_time():
    decision = classify_task_failure(
        MalformedOutputError("bad schema"),
        attempt_count=0,
        max_attempts=5,
        retry_budget_remaining=10,
    )
    assert decision.should_retry is False


def test_rate_limited_honors_the_providers_own_retry_after():
    # Plan item 123a: an ask longer than the task-level backoff (60 s after
    # one failure) is waited as asked. It asked 7.5 s at attempt 0 until the
    # backoff became the floor.
    decision = classify_task_failure(
        RateLimitedError("429", retry_after_seconds=75.0),
        attempt_count=1,
        max_attempts=5,
        retry_budget_remaining=10,
    )
    assert decision.should_retry is True
    assert decision.delay_seconds == 75.0
    assert decision.budget_cost == 1


def test_a_daily_quota_is_terminal_whatever_the_providers_delay():
    """PR 34: a per-day 429 clears only with the provider's day, so no retry,
    even with attempts and budget left and a delay the provider gave."""
    decision = classify_task_failure(
        DailyQuotaExhaustedError("429", retry_after_seconds=60.0),
        attempt_count=0,
        max_attempts=5,
        retry_budget_remaining=10,
    )
    assert decision.should_retry is False


def test_rate_limited_without_a_provider_delay_falls_back_to_task_level_backoff():
    decision = classify_task_failure(
        RateLimitedError("429", retry_after_seconds=None),
        attempt_count=0,
        max_attempts=5,
        retry_budget_remaining=10,
    )
    assert decision.should_retry is True
    assert decision.delay_seconds == 30.0


def test_transient_provider_error_backs_off_exponentially_by_attempt_count():
    first = classify_task_failure(
        TransientProviderError("5xx"), attempt_count=0, max_attempts=5, retry_budget_remaining=10
    )
    second = classify_task_failure(
        TransientProviderError("5xx"), attempt_count=1, max_attempts=5, retry_budget_remaining=10
    )
    assert first.should_retry is True
    assert first.delay_seconds == 30.0
    assert second.delay_seconds == 60.0, "attempt 1 must wait longer than attempt 0, not the same"


def test_transient_provider_error_backoff_is_capped_not_unbounded():
    decision = classify_task_failure(
        TransientProviderError("5xx"), attempt_count=5, max_attempts=10, retry_budget_remaining=10
    )
    # Plan item 123a: the cap is 240 s (it was 120 s).
    assert decision.delay_seconds == 240.0, "5 doublings from 30.0 would exceed the cap uncapped"


def test_unknown_exception_gets_one_conservative_retry_not_zero():
    decision = classify_task_failure(
        ValueError("something unexpected"),
        attempt_count=0,
        max_attempts=5,
        retry_budget_remaining=10,
    )
    assert decision.should_retry is True
    assert decision.delay_seconds == 15.0


def test_max_attempts_ceiling_overrides_an_otherwise_retryable_exception():
    decision = classify_task_failure(
        TransientProviderError("5xx"), attempt_count=2, max_attempts=2, retry_budget_remaining=10
    )
    assert decision.should_retry is False


def test_retry_budget_remaining_ceiling_overrides_an_otherwise_retryable_exception():
    decision = classify_task_failure(
        RateLimitedError("429", retry_after_seconds=1.0),
        attempt_count=0,
        max_attempts=5,
        retry_budget_remaining=0,
    )
    assert decision.should_retry is False


def test_a_providers_retry_after_is_clamped_to_fifteen_minutes():
    """Plan item 19 (decision 5): a provider asking for a day gets 15
    minutes; then, if it is still limiting, the run's retry budget decides.
    Uncapped, the retry would wait past the run reaper's 6-hour cap and the
    run would be failed as lost."""
    decision = classify_task_failure(
        RateLimitedError("429", retry_after_seconds=86_400.0),
        attempt_count=1,
        max_attempts=2,
        retry_budget_remaining=10,
    )
    assert decision.should_retry is True
    assert decision.delay_seconds == MAX_PROVIDER_RETRY_AFTER_SECONDS == 900.0


# --- plan item 123a ---------------------------------------------------------


@pytest.mark.parametrize(
    "error",
    [
        TransientProviderError("5xx"),
        LLMTimeoutError("no answer"),
        JobTimedOutError("RQ's 1800 s job timeout"),
    ],
    ids=lambda e: type(e).__name__,
)
def test_a_provider_failure_gets_four_attempts_waiting_60_120_and_240_s(error):
    """Q4 a: the attempt is counted before the policy runs, so attempts 1 to
    3 retry after 60, 120 and 240 s, and the fourth failure ends the task.
    A task killed by RQ's job timeout (JobTimedOutError) takes the same
    rule (the user's addition, option a)."""
    delays = [
        classify_task_failure(
            error,
            attempt_count=attempt,
            max_attempts=_TASK_MAX_ATTEMPTS,
            retry_budget_remaining=10,
        )
        for attempt in (1, 2, 3, 4)
    ]

    assert [d.should_retry for d in delays] == [True, True, True, False]
    assert [d.delay_seconds for d in delays[:3]] == [60.0, 120.0, 240.0]


def test_an_unknown_exception_keeps_one_retry_under_the_four_attempt_ceiling():
    """The ceiling of 4 is for provider failures; a deterministic bug still
    costs exactly one wasted retry."""
    first = classify_task_failure(
        KeyError("bug"), attempt_count=1, max_attempts=_TASK_MAX_ATTEMPTS, retry_budget_remaining=10
    )
    second = classify_task_failure(
        KeyError("bug"), attempt_count=2, max_attempts=_TASK_MAX_ATTEMPTS, retry_budget_remaining=10
    )

    assert (first.should_retry, first.delay_seconds) == (True, 15.0)
    assert second.should_retry is False


@pytest.mark.parametrize(
    ("asked", "delay"),
    [(0.0, 60.0), (0.5, 60.0), (59.0, 60.0), (600.0, 600.0), (3600.0, 900.0)],
)
def test_a_providers_ask_is_waited_at_least_the_task_backoff(asked, delay):
    """Q2 a: an ask under the backoff (0.5 s retried the task half a second
    later before) waits the backoff, a longer one as asked, up to the
    15-minute cap."""
    decision = classify_task_failure(
        RateLimitedError("429", retry_after_seconds=asked),
        attempt_count=1,
        max_attempts=_TASK_MAX_ATTEMPTS,
        retry_budget_remaining=10,
    )

    assert decision.should_retry is True
    assert decision.delay_seconds == delay
