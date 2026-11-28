"""Plan item 122: domain/import_failures.py, the closed set of codes a
resume's failed import item carries, each with the one sentence the review
screen shows."""

import pytest
from tenderos_backend.agents.llm.client import (
    DailyQuotaExhaustedError,
    LLMError,
    LLMTimeoutError,
    MalformedOutputError,
    ModelNotFoundError,
    ProviderRequestRejectedError,
    RateLimitedError,
    TransientProviderError,
)
from tenderos_backend.domain import import_failures

_TEXT = "provider text CONFIDENTIAL"


@pytest.mark.parametrize(
    ("exc", "code"),
    [
        (TransientProviderError(_TEXT), import_failures.PROVIDER_UNAVAILABLE),
        (LLMTimeoutError(_TEXT), import_failures.PROVIDER_TIMEOUT),
        (RateLimitedError(_TEXT, 3.0), import_failures.RATE_LIMITED),
        (DailyQuotaExhaustedError(_TEXT, None), import_failures.DAILY_QUOTA),
        (MalformedOutputError(_TEXT), import_failures.UNREADABLE_ANSWER),
        (ProviderRequestRejectedError(400, "INVALID_ARGUMENT"), import_failures.PROVIDER_REJECTED),
        (ModelNotFoundError(_TEXT), import_failures.PROVIDER_REJECTED),
        (LLMError(_TEXT), import_failures.JOB_ERROR),
        (RuntimeError(_TEXT), import_failures.JOB_ERROR),
    ],
    ids=lambda value: value if isinstance(value, str) else type(value).__name__,
)
def test_each_exception_maps_to_its_code(exc, code):
    """A per-day quota is a RateLimitedError too, and must not read as a
    minute's wait. A bare LLMError or anything else is JOB_ERROR, which the
    job raises again (is_model_failure is False)."""
    assert import_failures.model_failure_code(exc) == code
    assert import_failures.is_model_failure(exc) == (code != import_failures.JOB_ERROR)


def test_every_code_has_a_fixed_sentence_and_the_transient_ones_are_named():
    codes = {
        value
        for name, value in vars(import_failures).items()
        if name.isupper() and isinstance(value, str)
    }
    assert set(import_failures.MESSAGES) == codes
    assert all(message.endswith(".") for message in import_failures.MESSAGES.values())
    assert import_failures.TRANSIENT_CODES == {
        import_failures.PROVIDER_UNAVAILABLE,
        import_failures.PROVIDER_TIMEOUT,
        import_failures.RATE_LIMITED,
    }
