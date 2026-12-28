"""Whether a requirement needs a person's look, and why.

The one place this is decided. The requirement responses, the requirement
review's count and the web app all go by its answer, so a page cannot name a
requirement that a count leaves out.
"""

from typing import Literal

from tenderos_backend.db.models.requirement import Requirement

NeedsLook = Literal[
    # What it was read from has changed (its source mark).
    "source_changed",
    # Mandatory, and no check has been written for its wording.
    "not_checked",
    # Mandatory, and the last check did not match it to its page, with no
    # reason kept: checked before migration 066, or its source moved since.
    "did_not_match",
    # Mandatory, and its page does not say it.
    "not_on_page",
    # Mandatory, its page says it, and not that it is a must.
    "not_mandatory_on_page",
]


def needs_look(requirement: Requirement) -> NeedsLook | None:
    """The first of the reasons above that is true, or None.

    The order matters. A source mark comes first and asks whatever else is
    true, a person's earlier look included: that look was at the older
    source. Every other reason is about a check that did not succeed, so it
    asks only for a mandatory requirement nobody has looked at. One that is
    set aside asks nothing."""
    if requirement.rejected_at is not None:
        return None
    if requirement.source_mark_reason is not None:
        return "source_changed"
    if not requirement.mandatory or requirement.verified or requirement.human_reviewed:
        return None
    if requirement.verification_checked_at is None:
        return "not_checked"
    if requirement.supported_by_source is None:
        return "did_not_match"
    if not requirement.supported_by_source:
        return "not_on_page"
    return "not_mandatory_on_page"
