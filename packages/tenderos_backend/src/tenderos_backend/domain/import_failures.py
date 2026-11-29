"""Why a resume's import item failed: a closed set of codes, each with the
fixed sentence the review screen shows (plan item 122). Plan item 128: the
same codes say why its projects were not linked, with their own sentences
(PROJECT_LINK_REASONS).

The message is never the exception's own text: a provider's error can quote
the request (TransientProviderError carries the SDK's message). The class
name stays in the job's log line and, for a model call, on its agent trace
row (agents/knowledge/extract.py).

Read by the import job (jobs/knowledge_import.py, which maps its exception),
by the reaper (domain/services/import_item_reaper.py: WORKER_LOST and
DISPATCH_FAILED) and by the capability statement's failed batch
(knowledge_service.record_batch_failure). TRANSIENT_CODES is the seam for
plan item 123a: the codes whose cause can clear on its own, which an
automatic retry would wait out before the failure is written.
"""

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

PROVIDER_UNAVAILABLE = "PROVIDER_UNAVAILABLE"
PROVIDER_TIMEOUT = "PROVIDER_TIMEOUT"
RATE_LIMITED = "RATE_LIMITED"
DAILY_QUOTA = "DAILY_QUOTA"
UNREADABLE_ANSWER = "UNREADABLE_ANSWER"
PROVIDER_REJECTED = "PROVIDER_REJECTED"
DOCUMENT_UNREADABLE = "DOCUMENT_UNREADABLE"
WORKER_LOST = "WORKER_LOST"
DISPATCH_FAILED = "DISPATCH_FAILED"
JOB_ERROR = "JOB_ERROR"

MESSAGES: dict[str, str] = {
    PROVIDER_UNAVAILABLE: (
        "The model provider was unavailable on every attempt. Retry this resume later."
    ),
    PROVIDER_TIMEOUT: (
        "The model did not answer in time. Retry this resume; if the provider is busy, "
        "wait a few minutes first."
    ),
    RATE_LIMITED: "The model provider's rate limit was reached. Retry this resume in a minute.",
    DAILY_QUOTA: (
        "The model provider's daily quota is used up. Retry this resume after it resets."
    ),
    UNREADABLE_ANSWER: "The model's answer could not be read as a profile. Retry this resume.",
    PROVIDER_REJECTED: (
        "The model provider refused the request. Retrying will not help until an "
        "administrator fixes the configuration."
    ),
    DOCUMENT_UNREADABLE: (
        "The file's text could not be read. Upload a different copy of this resume."
    ),
    WORKER_LOST: "The import stopped without finishing. Retry this resume.",
    DISPATCH_FAILED: "The import could not be started. Retry this resume.",
    JOB_ERROR: (
        "The import failed with an internal error. Retry this resume; if it fails again, "
        "an administrator can find the cause in the worker's log."
    ),
}

# Item 123a's seam: a cause that can clear on its own.
TRANSIENT_CODES = frozenset({PROVIDER_UNAVAILABLE, PROVIDER_TIMEOUT, RATE_LIMITED})

# Plan item 128: why an imported resume's projects were not linked to its
# employee (the WORKED_ON call, knowledge_import_items.project_links_*). A
# reason only, with no advice: MESSAGES above end "Retry this resume", which
# means importing it again, while the screens offer "Retry linking projects"
# beside these, which makes the WORKED_ON call alone. The codes are the ones
# that call can end on: the six model codes, and the job's and the reaper's
# own. Only the code is stored; the API looks the sentence up.
PROJECT_LINK_REASONS: dict[str, str] = {
    PROVIDER_UNAVAILABLE: "The model provider was unavailable on every attempt.",
    PROVIDER_TIMEOUT: "The model did not answer in time.",
    RATE_LIMITED: "The model provider's rate limit was reached.",
    DAILY_QUOTA: "The model provider's daily quota is used up.",
    UNREADABLE_ANSWER: "The model's answer could not be read as project links.",
    PROVIDER_REJECTED: (
        "The model provider refused the request; retrying will not help until an "
        "administrator fixes the configuration."
    ),
    WORKER_LOST: "The linking stopped without finishing.",
    DISPATCH_FAILED: "The linking could not be started.",
    JOB_ERROR: (
        "The linking failed with an internal error; an administrator can find the cause in "
        "the worker's log."
    ),
}


def project_link_reason(code: str | None) -> str | None:
    """The sentence for a stored links code, None for none. A code this
    map does not know (none is written today) gets the internal-error
    sentence rather than nothing, so a failure never shows without a
    reason."""
    if code is None:
        return None
    return PROJECT_LINK_REASONS.get(code, PROJECT_LINK_REASONS[JOB_ERROR])


def model_failure_code(exc: BaseException) -> str:
    """The code for an exception out of the model call, or JOB_ERROR for
    anything that is not one of the LLM adapter's errors.

    DailyQuotaExhaustedError is a RateLimitedError, so it is checked first:
    a per-day quota does not clear in a minute."""
    if isinstance(exc, DailyQuotaExhaustedError):
        return DAILY_QUOTA
    if isinstance(exc, RateLimitedError):
        return RATE_LIMITED
    if isinstance(exc, TransientProviderError):
        return PROVIDER_UNAVAILABLE
    if isinstance(exc, LLMTimeoutError):
        return PROVIDER_TIMEOUT
    if isinstance(exc, MalformedOutputError):
        return UNREADABLE_ANSWER
    if isinstance(exc, ProviderRequestRejectedError | ModelNotFoundError):
        return PROVIDER_REJECTED
    return JOB_ERROR


def is_model_failure(exc: BaseException) -> bool:
    """Whether the model call failed in a way the adapter names: the job
    then ends the item and returns normally. Anything else is JOB_ERROR and
    is raised again, so RQ files its traceback (Q3 a, PR 40's split)."""
    return isinstance(exc, LLMError) and model_failure_code(exc) != JOB_ERROR
