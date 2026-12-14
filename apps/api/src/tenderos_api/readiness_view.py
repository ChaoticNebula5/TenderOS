"""A stored readiness blocker as the API serves it (PR 55, decision 0151).

A report stores a blocker's facts (tenderos_backend.domain.
readiness_blockers); the title and sentence are rendered here on every
answer (domain.readiness_wording), and so are the two "who and when" lines,
which need the person's name as it is now. The name is read here, at
answer time, and never stored in a report: a name can change and an account
can be deleted, and neither may change a report.

Used wherever blockers leave the API: the two readiness routes, a final
gate's summary, and the copy of the waived blockers a final gate's decision
records (routes/gates.py), so all of them say the same words.
"""

from collections.abc import Sequence
from typing import Any
from uuid import UUID

from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import readiness_blockers, readiness_wording

from tenderos_api.schemas.readiness import ReadinessBlocker
from tenderos_api.user_names import display_names


def _user_id(value: Any) -> UUID | None:
    """A stored user id, or None for none or for anything that is not one
    (a blocker written before PR 55 has neither key)."""
    if not value:
        return None
    try:
        return UUID(str(value))
    except ValueError:
        return None


def people_in(blockers: Sequence[dict[str, Any]]) -> set[UUID]:
    """Every user a list of stored blockers names, for one names query."""
    found = set()
    for stored in blockers:
        for key in ("decided_by", "added_by"):
            user_id = _user_id(stored.get(key))
            if user_id is not None:
                found.add(user_id)
    return found


def blocker_view(stored: dict[str, Any], names: dict[UUID, str]) -> ReadinessBlocker:
    """One stored blocker with its words and its people's names."""
    wording = readiness_wording.render(stored)
    decided_by = _user_id(stored.get("decided_by"))
    added_by = _user_id(stored.get("added_by"))
    decided_by_name = names.get(decided_by) if decided_by else None
    added_by_name = names.get(added_by) if added_by else None
    return ReadinessBlocker(
        category=stored["category"],
        reason=stored.get("reason"),
        target_type=stored["target_type"],
        target_id=stored.get("target_id"),
        title=wording.title,
        message=wording.message,
        facts=stored.get("facts") or {},
        labels=stored.get("labels") or {},
        decision_kind=stored.get("decision_kind"),
        decided_by=decided_by,
        decided_by_name=decided_by_name,
        # TenderOS's own answer has no decided_at (nobody decided); its
        # time is analysed_at, which the report's hash does not read.
        decided_at=stored.get("decided_at") or stored.get("analysed_at"),
        decided_line=readiness_wording.decision_line(stored, decided_by_name),
        added_by=added_by,
        added_by_name=added_by_name,
        added_at=stored.get("added_at"),
        added_line=readiness_wording.added_line(stored, added_by_name),
        stored_wording=readiness_blockers.is_stored_wording(stored),
        waivable=stored["category"] not in readiness_blockers.NOT_WAIVABLE,
    )


async def blocker_views(
    blockers: Sequence[dict[str, Any]], uow: UnitOfWork | None = None
) -> list[ReadinessBlocker]:
    """The blockers as served, in the report's order: one names query for
    the whole list, none when it names nobody. In the caller's unit of work
    when it has one."""
    names = await display_names(people_in(blockers), uow)
    return [blocker_view(stored, names) for stored in blockers]
