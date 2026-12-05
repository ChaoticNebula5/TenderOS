"""Why a knowledge change could not be applied to a bid: a closed set of four
codes, each with the fixed sentence the claims read serves (PR 56). The
pattern is domain/ingestion_failures.py's, for a document's parse.

Only the code is stored (reanalysis_claims.error_code, held to this set by
ck_reanalysis_claim_error_code since migration 058). It is written by the
job at the exit that knows its own case (jobs/reanalysis.py) and by the
reaper (reanalysis_service), never taken from an exception: a class name
names the code's internals, and a message can quote a statement and its
parameters. The class name stays in the worker's log.

Read by the API's claims read, which serves the code and its sentence. No
third-party import here, so the API loads nothing extra to look one up.
"""

from tenderos_backend.db.models.reanalysis_claim import (
    REANALYSIS_EVALUATION_FAILED,
    REANALYSIS_FAILURE_CODES,
    REANALYSIS_GRAPH_STALE,
    REANALYSIS_INTERNAL_ERROR,
    REANALYSIS_WORKER_LOST,
)

MESSAGES: dict[str, str] = {
    REANALYSIS_EVALUATION_FAILED: "Some compliance answers could not be worked out again.",
    REANALYSIS_GRAPH_STALE: "The bid kept changing while the change was being applied.",
    REANALYSIS_INTERNAL_ERROR: "Something went wrong on our side.",
    REANALYSIS_WORKER_LOST: "The background job stopped before finishing.",
}

# The same four the check constraint allows (the model's tuple, which
# migration 058 copies); tests/unit/test_reanalysis_failure_codes.py compares
# all three.
CODES: frozenset[str] = frozenset(REANALYSIS_FAILURE_CODES)


def served_code(code: str | None) -> str | None:
    """The code the API serves for a stored one: itself when it is one of
    the four, None for none. Anything else becomes INTERNAL_ERROR, so a
    value the constraint should never have let in (a class name from before
    it) cannot reach a response. A guard only: the job stores one of the
    four."""
    if code is None:
        return None
    return code if code in CODES else REANALYSIS_INTERNAL_ERROR


def message_for(code: str | None) -> str | None:
    """The sentence for a stored code, None for none; an unknown code gets
    the internal-error sentence, as served_code gives it that code."""
    served = served_code(code)
    return None if served is None else MESSAGES[served]
