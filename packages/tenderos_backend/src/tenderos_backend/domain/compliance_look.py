"""Whether a compliance answer needs a person, and whether it blocks the
sign-off.

The one place both are decided. The compliance responses, the compliance
review's counts, confirming many at once and the readiness report all go by
these, so a page cannot leave out an answer the sign-off stops at, and a
count cannot disagree with the list beside it.

They are two questions. A met answer whose certificate has run out needs
nobody's judgement and blocks; an answer that is not met and not approved
needs a person, and on a requirement that is not mandatory blocks nothing.
"""

import uuid
from collections.abc import Iterable, Mapping
from typing import Literal, Protocol

from tenderos_backend.core.evidence_validity import EXPIRED, INVALID, VALID, ItemValidity
from tenderos_backend.db.models.compliance import ComplianceEntry
from tenderos_backend.db.models.requirement import Requirement

# The answer that says the bid does what the requirement asks.
MET = "fully_compliant"
# The answers that say so in whole or in part: they need proof that counts.
COMPLIANT_STATUSES = frozenset({MET, "partially_compliant"})
# The answers that leave the requirement open, whoever gave them.
UNRESOLVED_STATUSES = frozenset({"not_reviewed", "clarification_required", "evidence_unavailable"})
NOT_MET_STATUS = "non_compliant"

ComplianceNeedsLook = Literal[
    # The requirement's words changed after the answer was given.
    "wording_changed",
    # A person's answer, and TenderOS has answered differently since.
    "opened_again",
    # Not met, and nobody has approved it.
    "not_met",
]

# What an answer blocks the sign-off with, by readiness_blockers.py's own
# names (tests/unit/test_compliance_look.py holds the two to each other).
ComplianceBlock = Literal[
    "unresolved_mandatory_requirement",
    "mandatory_requirement_not_met",
    "compliance_decision_predates_edit",
    "reopened_compliance_decision",
    "compliant_decision_without_valid_evidence",
]

# Why TenderOS's answer is lower than the model proposed: its proof does not
# carry it (compliance_service.enforce_evidence_sufficiency). The middle three
# are what the sign-off calls the same thing.
LoweredBecause = Literal[
    # It cites none, or only something it was never offered.
    "none_cited",
    # None of its proof counts, all for this one reason.
    "expired",
    "unverified",
    "withdrawn",
    # None of its proof counts, for more than one reason or for another one.
    "none_valid",
    # Proposed as met, and only part of its proof counts.
    "only_part_valid",
]


class ProofSignals(Protocol):
    """What a piece of proof says of itself, as it was last written down."""

    @property
    def verified(self) -> bool: ...

    @property
    def validity_status(self) -> str: ...


class LinkSignals(ProofSignals, Protocol):
    """The same of a stored link, with the library's item it came from."""

    @property
    def knowledge_item_id(self) -> uuid.UUID | None: ...


def needs_look(requirement: Requirement, entry: ComplianceEntry) -> ComplianceNeedsLook | None:
    """The first of the reasons above that is true, or None.

    The order is the sign-off's own: a change of the words comes before an
    answer of TenderOS's that differs, since the person has to read the new
    words either way. An answer to a requirement that is set aside needs
    nobody."""
    if requirement.rejected_at is not None:
        return None
    if entry.requirement_changed_at is not None:
        return "wording_changed"
    if entry.decided_by == "reviewer" and not entry.human_approved:
        # A person's answer is approved when it is given: one that is not was
        # opened again.
        return "opened_again"
    if entry.status != MET and not entry.human_approved:
        return "not_met"
    return None


def blocks(
    requirement: Requirement, entry: ComplianceEntry | None, *, has_valid_proof: bool
) -> list[ComplianceBlock]:
    """What this requirement's answer, or the lack of one, blocks the
    sign-off with: none, one or several. has_valid_proof is whether anything
    the answer in effect rests on counts now (link_counts).

    A change of the words takes the place of an answer opened again: one
    reason, the one that applies. The others stand beside each other, since
    each is cleared in its own way. A requirement set aside blocks nothing."""
    if requirement.rejected_at is not None:
        return []
    found: list[ComplianceBlock] = []
    if requirement.mandatory:
        if entry is None or entry.status in UNRESOLVED_STATUSES:
            found.append("unresolved_mandatory_requirement")
        elif entry.status == NOT_MET_STATUS:
            found.append("mandatory_requirement_not_met")
    if entry is None:
        return found
    look = needs_look(requirement, entry)
    if look == "wording_changed":
        found.append("compliance_decision_predates_edit")
    elif look == "opened_again":
        found.append("reopened_compliance_decision")
    if entry.status in COMPLIANT_STATUSES and not has_valid_proof:
        found.append("compliant_decision_without_valid_evidence")
    return found


def link_counts(link: LinkSignals, live: Mapping[uuid.UUID, ItemValidity]) -> bool:
    """Whether one evidence link counts now (plan items 89 and 91): a link
    with a knowledge item counts when that item does, judged now; a document
    excerpt (no item) by its stored values."""
    if link.knowledge_item_id is not None:
        return live[link.knowledge_item_id].counts
    return signals_count(link)


def signals_count(proof: ProofSignals) -> bool:
    return proof.verified and proof.validity_status == VALID


def none_counts_because(rejected: Iterable[ProofSignals]) -> LoweredBecause:
    """Why none of these counts: the one reason they share, else
    "none_valid". None of them is given as counting (signals_count)."""
    reasons = {_does_not_count_because(proof) for proof in rejected}
    if not reasons:
        return "none_cited"
    return reasons.pop() if len(reasons) == 1 else "none_valid"


def _does_not_count_because(proof: ProofSignals) -> LoweredBecause:
    # Each label is evidence_validity's for exactly one reason.
    if proof.validity_status == EXPIRED:
        return "expired"
    if proof.validity_status == INVALID:
        return "withdrawn"
    if proof.validity_status == VALID:
        return "unverified"
    return "none_valid"
