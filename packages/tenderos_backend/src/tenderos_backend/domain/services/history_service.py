"""A bid's history, one page at a time (PR 52, decision 0148).

Reads the page's grouped rows and their targets' labels
(db/repositories/history.py) and builds the entries: per entry, its family,
its actor, its newest and oldest times, its row count, the count per action
key, and up to MAX_LABELS_PER_KEY distinct targets per key, newest first.
Names are the API's to add (tenderos_api.user_names), from the actor ids
this returns.

Pricing rows reach only roles holding view_pricing, decided from the role
the route's own permission check returned (no extra query) and applied in
SQL before grouping.
"""

import uuid
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime

from tenderos_backend.core.enums import Role
from tenderos_backend.db.repositories.history import HistoryRow, TargetLabel
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.history import (
    GROUP_GAP,
    HISTORY_ACTIONS,
    LABEL_TEXT_CHARS,
    MAX_LABELS_PER_KEY,
    Cursor,
    is_tenderos,
)
from tenderos_backend.domain.policies.rbac import ACTION_ROLES

# The targets a label is read for. A row about the bid itself (tender) or a
# run names nothing beyond its action.
LABELLED_TARGETS = frozenset(
    {
        "document",
        "requirement",
        "compliance_entry",
        "proposal_section",
        "approval_gate",
        "role_match",
        "redteam_finding",
        "submission_item",
        "pricing_finding",
        "knowledge_item",
        "workflow_task",
    }
)


@dataclass(frozen=True)
class HistoryEntry:
    id: uuid.UUID
    family: str
    # TenderOS (an agent or the system), or a person by user id.
    by_tenderos: bool
    actor_user_id: uuid.UUID | None
    at: datetime
    first_at: datetime
    count: int
    counts: dict[str, int]
    labels: dict[str, list[TargetLabel]] = field(default_factory=dict)


@dataclass(frozen=True)
class HistoryPage:
    entries: list[HistoryEntry]
    next_cursor: Cursor | None


def sees_pricing(role: Role) -> bool:
    return role in ACTION_ROLES["view_pricing"]


async def bid_history(
    tender_id: uuid.UUID,
    organization_id: uuid.UUID,
    role: Role,
    cursor: Cursor | None,
    limit: int,
) -> HistoryPage:
    """The `limit` entries below the cursor (from the newest without one),
    and the cursor of the next page when there is one."""
    async with UnitOfWork() as uow:
        rows = await uow.history.groups(
            tender_id=tender_id,
            organization_id=organization_id,
            shown=HISTORY_ACTIONS,
            with_pricing=sees_pricing(role),
            cursor=cursor,
            gap=GROUP_GAP,
            # One more than served: its presence says a next page exists.
            entries=limit + 1,
        )
        served = [row for row in rows if row.gid <= limit]
        groups = _by_entry(served)
        targets = {key: _targets(group) for key, group in groups.items()}
        wanted = sorted({t.id for picked in targets.values() for t in _flat(picked)})
        found = await uow.history.labels(wanted, LABEL_TEXT_CHARS)

    entries = [_entry(group, targets[gid], found) for gid, group in groups.items()]
    more = any(row.gid > limit for row in rows)
    next_cursor = Cursor(served[-1].created_at, served[-1].id) if more and served else None
    return HistoryPage(entries=entries, next_cursor=next_cursor)


def _by_entry(rows: list[HistoryRow]) -> dict[int, list[HistoryRow]]:
    """Rows by entry, entries and rows newest first (rows arrive so)."""
    groups: dict[int, list[HistoryRow]] = {}
    for row in rows:
        groups.setdefault(row.gid, []).append(row)
    return groups


@dataclass(frozen=True)
class _Target:
    target_type: str
    id: uuid.UUID


def _targets(rows: list[HistoryRow]) -> dict[str, list[_Target]]:
    """Per action key, its distinct labelled targets, newest first, at
    most MAX_LABELS_PER_KEY."""
    picked: dict[str, list[_Target]] = {}
    for row in rows:
        if row.target_id is None or row.target_type not in LABELLED_TARGETS:
            continue
        chosen = picked.setdefault(row.key, [])
        target = _Target(row.target_type, row.target_id)
        if target not in chosen and len(chosen) < MAX_LABELS_PER_KEY:
            chosen.append(target)
    return picked


def _flat(picked: dict[str, list[_Target]]) -> list[_Target]:
    return [target for targets in picked.values() for target in targets]


def _entry(
    rows: list[HistoryRow],
    picked: dict[str, list[_Target]],
    found: dict[uuid.UUID, TargetLabel],
) -> HistoryEntry:
    newest, oldest = rows[0], rows[-1]
    return HistoryEntry(
        id=newest.id,
        family=newest.family,
        by_tenderos=is_tenderos(newest.actor_type),
        actor_user_id=None if is_tenderos(newest.actor_type) else _user_id(newest.actor_id),
        at=newest.created_at,
        first_at=oldest.created_at,
        count=len(rows),
        counts=dict(Counter(row.key for row in rows)),
        labels={
            key: [
                # A target since removed (a requirement merged away) has no
                # label row: served with its kind and id only.
                found.get(t.id) or TargetLabel(t.target_type, t.id, None, None, None)
                for t in targets
            ]
            for key, targets in picked.items()
        },
    )


def _user_id(actor_id: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(actor_id)
    except ValueError:
        return None
