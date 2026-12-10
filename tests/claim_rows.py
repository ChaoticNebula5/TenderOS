"""PR 58: the position a hand-made test claim is stored with.

From PR 58, create_proposal_claim has no default position: every writer
names the status and the span by keyword, as persist does. A test that makes
a claim row by hand, to exercise something other than positions (the red
team, the graph, a trace, a merge), passes **NOT_LOCATED: a claim no draft
gave a span, the status D4 gives it. Tests of positions name their own.
Not a test module.
"""

from typing import TypedDict

from tenderos_backend.db.models.proposal import CLAIM_POSITION_NOT_LOCATED


class ClaimPosition(TypedDict):
    position_status: str
    span_start: int | None
    span_end: int | None


NOT_LOCATED: ClaimPosition = {
    "position_status": CLAIM_POSITION_NOT_LOCATED,
    "span_start": None,
    "span_end": None,
}
