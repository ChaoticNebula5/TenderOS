"""A bid's history, read (PR 52, decision 0148): two statements per page.

1. groups(): the bid's audit rows on the history allowlist, grouped into
   entries in SQL, newest first, for one page. Selects no before, after or
   metadata: decision 6 is held by the SELECT list.
2. labels(): every target a page names, from each target's own table, in
   one UNION ALL statement whatever the page holds.

The grouping rule and why a page never splits an entry are in
domain/history.py.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.domain.history import Cursor, Shown

# Rows numbered into entries (gid 1 is the newest entry). The allowlist
# arrives as four parallel arrays, so an action off it is never read; the
# pricing filter runs before the window, so a row the caller may not see
# neither shows nor splits an entry. Each break compares a row only with its
# newer neighbour, below the cursor.
_GROUPS = text(
    """
    WITH shown AS (
        SELECT *
          FROM unnest(
                CAST(:actions AS text[]),
                CAST(:keys AS text[]),
                CAST(:families AS text[]),
                CAST(:pricing AS boolean[])
               ) AS s(action, key, family, pricing)
    ),
    visible AS (
        SELECT a.id, a.created_at, a.actor_type, a.actor_id, a.action,
               a.target_type, a.target_id, a.workflow_run_id, s.key, s.family,
               CASE WHEN a.actor_type = 'user' THEN 'user:' || a.actor_id
                    ELSE 'tenderos' END AS actor
          FROM audit_events a
          JOIN shown s ON s.action = a.action
         WHERE a.tender_id = :tender_id
           AND a.organization_id = :organization_id
           AND (CAST(:with_pricing AS boolean) OR NOT s.pricing)
           AND (CAST(:cursor_at AS timestamptz) IS NULL
                OR (a.created_at, a.id)
                   < (CAST(:cursor_at AS timestamptz), CAST(:cursor_id AS uuid)))
    ),
    marked AS (
        SELECT v.*,
               CASE WHEN lag(v.id) OVER w IS NULL
                      OR lag(v.actor) OVER w <> v.actor
                      OR lag(v.family) OVER w <> v.family
                      OR (v.actor = 'tenderos'
                          AND lag(v.workflow_run_id) OVER w IS DISTINCT FROM v.workflow_run_id)
                      OR lag(v.created_at) OVER w - v.created_at > CAST(:gap AS interval)
                    THEN 1 ELSE 0 END AS starts
          FROM visible v
        WINDOW w AS (ORDER BY v.created_at DESC, v.id DESC)
    ),
    numbered AS (
        SELECT m.*, sum(m.starts) OVER (ORDER BY m.created_at DESC, m.id DESC) AS gid
          FROM marked m
    )
    SELECT gid, id, created_at, actor_type, actor_id, key, family, target_type, target_id
      FROM numbered
     WHERE gid <= CAST(:entries AS bigint)
     ORDER BY created_at DESC, id DESC
    """
)

# One label per target, from the target's own table. Every column a screen
# shows is one every member already reads on that target's own route,
# except a pricing finding's, whose rows only reach pricing roles. A target
# that no longer exists has no row here.
_LABELS = text(
    """
    SELECT 'document' AS target_type, d.id, d.filename AS name,
           NULL AS code, NULL AS detail
      FROM documents d WHERE d.id = ANY(CAST(:ids AS uuid[]))
    UNION ALL
    SELECT 'requirement', r.id, left(r.requirement_text, CAST(:chars AS integer)),
           r.display_code, NULL
      FROM requirements r WHERE r.id = ANY(CAST(:ids AS uuid[]))
    UNION ALL
    SELECT 'compliance_entry', c.id, left(r.requirement_text, CAST(:chars AS integer)),
           r.display_code, NULL
      FROM compliance_entries c JOIN requirements r ON r.id = c.requirement_id
     WHERE c.id = ANY(CAST(:ids AS uuid[]))
    UNION ALL
    SELECT 'proposal_section', p.id, p.section_name, NULL, NULL
      FROM proposal_sections p WHERE p.id = ANY(CAST(:ids AS uuid[]))
    UNION ALL
    SELECT 'approval_gate', g.id, g.gate_type, NULL, g.status
      FROM approval_gates g WHERE g.id = ANY(CAST(:ids AS uuid[]))
    UNION ALL
    SELECT 'role_match', m.id, rr.role_name, NULL, e.name
      FROM role_matches m
      JOIN role_requirements rr ON rr.id = m.role_requirement_id
      JOIN employees e ON e.knowledge_item_id = m.employee_knowledge_item_id
     WHERE m.id = ANY(CAST(:ids AS uuid[]))
    UNION ALL
    SELECT 'redteam_finding', f.id, f.finding_category, NULL, NULL
      FROM redteam_findings f WHERE f.id = ANY(CAST(:ids AS uuid[]))
    UNION ALL
    SELECT 'submission_item', s.id, s.name, NULL, NULL
      FROM submission_items s WHERE s.id = ANY(CAST(:ids AS uuid[]))
    UNION ALL
    SELECT 'pricing_finding', pf.id, pf.finding_type, NULL, pd.sheet_name
      FROM pricing_findings pf
      LEFT JOIN pricing_documents pd ON pd.id = pf.pricing_document_id
     WHERE pf.id = ANY(CAST(:ids AS uuid[]))
    UNION ALL
    SELECT 'knowledge_item', k.id, k.title, NULL, k.item_type
      FROM knowledge_items k WHERE k.id = ANY(CAST(:ids AS uuid[]))
    UNION ALL
    SELECT 'workflow_task', t.id, t.task_type, NULL, NULL
      FROM workflow_tasks t WHERE t.id = ANY(CAST(:ids AS uuid[]))
    """
)


@dataclass(frozen=True)
class HistoryRow:
    """One audit row of a page, with the entry it belongs to (gid)."""

    gid: int
    id: uuid.UUID
    created_at: datetime
    actor_type: str
    actor_id: str
    key: str
    family: str
    target_type: str | None
    target_id: uuid.UUID | None


@dataclass(frozen=True)
class TargetLabel:
    target_type: str
    id: uuid.UUID
    name: str | None
    code: str | None
    detail: str | None


class HistoryRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def groups(
        self,
        *,
        tender_id: uuid.UUID,
        organization_id: uuid.UUID,
        shown: dict[str, Shown],
        with_pricing: bool,
        cursor: Cursor | None,
        gap: timedelta,
        entries: int,
    ) -> list[HistoryRow]:
        """The rows of the first `entries` entries below the cursor, newest
        first, each with its entry number."""
        actions = list(shown)
        result = await self._session.execute(
            _GROUPS,
            {
                "actions": actions,
                "keys": [shown[a].key for a in actions],
                "families": [shown[a].family for a in actions],
                "pricing": [shown[a].pricing for a in actions],
                "tender_id": tender_id,
                "organization_id": organization_id,
                "with_pricing": with_pricing,
                "cursor_at": cursor.created_at if cursor else None,
                "cursor_id": cursor.id if cursor else None,
                "gap": gap,
                "entries": entries,
            },
        )
        return [HistoryRow(**row._mapping) for row in result]

    async def labels(self, ids: list[uuid.UUID], chars: int) -> dict[uuid.UUID, TargetLabel]:
        """Each listed target's label, by id; none when the list is empty."""
        if not ids:
            return {}
        result = await self._session.execute(_LABELS, {"ids": ids, "chars": chars})
        return {row.id: TargetLabel(**row._mapping) for row in result}
