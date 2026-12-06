import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import func, select, tuple_, update
from sqlalchemy.dialects.postgresql import distinct_on, insert
from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.db.models.reanalysis_claim import ReanalysisClaim

# Plan item 18 (decision 0036). Every time written or compared here comes
# from the database clock (func.now(), decision 0030), like
# IdempotencyRepository. Nothing here commits: reanalysis_service owns the
# transactions, and a claim must commit on its own before the job does any
# work, so the unique key's lock is held only for that short insert.
#
# PR 56 (migration 058): one selection change can have several rows, one per
# attempt. Attempt 1 is the outbox's own delivery; the reads a delivery makes
# by (tender, item, state version) name attempt 1, so each still matches one
# row. A re-run is attempt 2 and up (claim_next_attempt).

FIRST_ATTEMPT = 1
_ENDED = ("completed", "failed")


@dataclass(frozen=True)
class RunningClaim:
    """A running claim as the reaper reads it (plan item 124)."""

    claim_id: uuid.UUID
    tender_id: uuid.UUID
    state_version: int
    claim_token: uuid.UUID
    lease_lapsed: bool
    # PR 56: the RQ rule applies to attempt 1 only (reanalysis_service).
    attempt: int = FIRST_ATTEMPT


class ReanalysisClaimRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get(self, claim_id: uuid.UUID) -> ReanalysisClaim | None:
        return await self._session.get(ReanalysisClaim, claim_id)

    async def id_for(
        self, tender_id: uuid.UUID, knowledge_item_id: uuid.UUID, state_version: int
    ) -> uuid.UUID | None:
        """The first delivery's claim row's id by its unique key
        (uq_reanalysis_claim, attempt 1); PR 29 records the reanalysis job's
        LLM calls under it."""
        result = await self._session.execute(
            select(ReanalysisClaim.id).where(
                ReanalysisClaim.tender_id == tender_id,
                ReanalysisClaim.knowledge_item_id == knowledge_item_id,
                ReanalysisClaim.state_version == state_version,
                ReanalysisClaim.attempt == FIRST_ATTEMPT,
            )
        )
        return result.scalar_one_or_none()

    async def claim(
        self,
        tender_id: uuid.UUID,
        knowledge_item_id: uuid.UUID,
        state_version: int,
        lease: timedelta,
    ) -> uuid.UUID | None:
        """Insert the claim for this selection change and return its fresh
        claim_token, or None if the change is already claimed.

        One INSERT ... ON CONFLICT DO NOTHING on uq_reanalysis_claim. When
        two deliveries insert at once, Postgres makes the second wait on the
        first's uncommitted index entry, then finds the conflict and inserts
        nothing, so exactly one gets a token back. The row is attempt 1 (the
        column's default)."""
        token = uuid.uuid4()
        result = await self._session.execute(
            insert(ReanalysisClaim)
            .values(
                tender_id=tender_id,
                knowledge_item_id=knowledge_item_id,
                state_version=state_version,
                status="running",
                claim_token=token,
                locked_until=func.now() + lease,
            )
            .on_conflict_do_nothing(constraint="uq_reanalysis_claim")
            .returning(ReanalysisClaim.claim_token)
        )
        return result.scalar_one_or_none()

    async def claim_next_attempt(
        self,
        failed: ReanalysisClaim,
        operation_id: uuid.UUID,
        lease: timedelta,
    ) -> tuple[uuid.UUID, uuid.UUID] | None:
        """PR 56: insert the re-run of a failed claim, as a running row with
        the failed row's tender, item and state version, the next attempt
        and the operation that runs it. Returns (the new row's id, its claim
        token), or None when that attempt already exists (another re-run of
        the same failed claim got there first: uq_reanalysis_claim, the same
        ON CONFLICT DO NOTHING as claim)."""
        token = uuid.uuid4()
        result = await self._session.execute(
            insert(ReanalysisClaim)
            .values(
                tender_id=failed.tender_id,
                knowledge_item_id=failed.knowledge_item_id,
                state_version=failed.state_version,
                attempt=failed.attempt + 1,
                operation_id=operation_id,
                status="running",
                claim_token=token,
                locked_until=func.now() + lease,
            )
            .on_conflict_do_nothing(constraint="uq_reanalysis_claim")
            .returning(ReanalysisClaim.id, ReanalysisClaim.claim_token)
        )
        row = result.one_or_none()
        return None if row is None else (row.id, row.claim_token)

    async def take_over_expired(
        self,
        tender_id: uuid.UUID,
        knowledge_item_id: uuid.UUID,
        state_version: int,
        lease: timedelta,
    ) -> uuid.UUID | None:
        """Give the caller a running claim whose lease has lapsed (its job
        died or was killed): a fresh claim_token and a new lease. Returns the
        token, or None if nothing matched (completed, or a live lease).
        Attempt 1 only: a second delivery of the outbox event may take over
        the first delivery's claim, never a person's re-run.

        The lease check sits inside this one UPDATE, as in
        IdempotencyRepository.take_over_expired: of two takers, the second
        waits on the row lock, re-checks its WHERE against the row the first
        wrote, finds a live lease and matches nothing."""
        token = uuid.uuid4()
        result = await self._session.execute(
            update(ReanalysisClaim)
            .where(
                ReanalysisClaim.tender_id == tender_id,
                ReanalysisClaim.knowledge_item_id == knowledge_item_id,
                ReanalysisClaim.state_version == state_version,
                ReanalysisClaim.attempt == FIRST_ATTEMPT,
                ReanalysisClaim.status == "running",
                ReanalysisClaim.locked_until < func.now(),
            )
            .values(claim_token=token, locked_until=func.now() + lease)
            .returning(ReanalysisClaim.claim_token)
            .execution_options(synchronize_session=False)
        )
        return result.scalar_one_or_none()

    async def get_with_lease(
        self, tender_id: uuid.UUID, knowledge_item_id: uuid.UUID, state_version: int
    ) -> tuple[ReanalysisClaim, bool] | None:
        """The first delivery's claim for this selection change (attempt 1),
        if any, and whether its lease is still live on the database clock
        (plan item 20: the re-drive tool reports what the job's own claim
        would do, without claiming)."""
        result = await self._session.execute(
            select(ReanalysisClaim, ReanalysisClaim.locked_until >= func.now()).where(
                ReanalysisClaim.tender_id == tender_id,
                ReanalysisClaim.knowledge_item_id == knowledge_item_id,
                ReanalysisClaim.state_version == state_version,
                ReanalysisClaim.attempt == FIRST_ATTEMPT,
            )
        )
        row = result.one_or_none()
        if row is None:
            return None
        claim, lease_live = row
        return claim, bool(lease_live)

    async def complete(self, claim_token: uuid.UUID) -> bool:
        """Mark the claim completed, only while the caller's token is still
        the current one (its lease may have lapsed and been taken over).
        Returns whether it was marked."""
        result = await self._session.execute(
            update(ReanalysisClaim)
            .where(
                ReanalysisClaim.claim_token == claim_token,
                ReanalysisClaim.status == "running",
            )
            .values(status="completed", completed_at=func.now())
            .returning(ReanalysisClaim.id)
            .execution_options(synchronize_session=False)
        )
        return result.scalar_one_or_none() is not None

    async def fail(self, claim_token: uuid.UUID, error_code: str) -> bool:
        """Plan item 124: the job ends its own claim failed, only while its
        token is still the current one and the claim is running (a claim
        another delivery took over, or the reaper already ended, is left
        alone). reaped_rule stays null. Returns whether it was marked.
        error_code is one of REANALYSIS_FAILURE_CODES; the table's check
        refuses anything else (PR 56)."""
        result = await self._session.execute(
            update(ReanalysisClaim)
            .where(
                ReanalysisClaim.claim_token == claim_token,
                ReanalysisClaim.status == "running",
            )
            .values(status="failed", failed_at=func.now(), error_code=error_code)
            .returning(ReanalysisClaim.id)
            .execution_options(synchronize_session=False)
        )
        return result.scalar_one_or_none() is not None

    async def list_running(self, batch_size: int) -> list[RunningClaim]:
        """Plan item 124: running claims for the reaper, oldest first, at
        most batch_size, each with the token read now, whether its lease
        lapsed on the database clock, and its attempt."""
        result = await self._session.execute(
            select(
                ReanalysisClaim.id,
                ReanalysisClaim.tender_id,
                ReanalysisClaim.state_version,
                ReanalysisClaim.claim_token,
                ReanalysisClaim.locked_until < func.now(),
                ReanalysisClaim.attempt,
            )
            .where(ReanalysisClaim.status == "running")
            .order_by(ReanalysisClaim.created_at, ReanalysisClaim.id)
            .limit(batch_size)
        )
        return [
            RunningClaim(claim_id, tender_id, state_version, token, bool(lapsed), attempt)
            for claim_id, tender_id, state_version, token, lapsed, attempt in result.all()
        ]

    async def reap(
        self, claim_id: uuid.UUID, token_seen: uuid.UUID, error_code: str, rule: str
    ) -> bool:
        """Plan item 124: the reaper ends a running claim failed, only while
        it is still running with the token the reaper read: a job that
        completed or failed it meanwhile, or a takeover with a new token, is
        never touched. Returns whether it was marked."""
        result = await self._session.execute(
            update(ReanalysisClaim)
            .where(
                ReanalysisClaim.id == claim_id,
                ReanalysisClaim.claim_token == token_seen,
                ReanalysisClaim.status == "running",
            )
            .values(status="failed", failed_at=func.now(), error_code=error_code, reaped_rule=rule)
            .returning(ReanalysisClaim.id)
            .execution_options(synchronize_session=False)
        )
        return result.scalar_one_or_none() is not None

    async def _last_ended_per_item(
        self, tender_id: uuid.UUID, knowledge_item_id: uuid.UUID | None = None
    ) -> list[ReanalysisClaim]:
        """Each knowledge item's last ended claim on this tender (or one
        item's): the completed or failed row with the highest
        (state_version, attempt). One statement. A running row is not ended,
        so a re-run in progress changes nothing here until it ends."""
        stmt = (
            select(ReanalysisClaim)
            .where(ReanalysisClaim.tender_id == tender_id, ReanalysisClaim.status.in_(_ENDED))
            .ext(distinct_on(ReanalysisClaim.knowledge_item_id))
            .order_by(
                ReanalysisClaim.knowledge_item_id,
                ReanalysisClaim.state_version.desc(),
                ReanalysisClaim.attempt.desc(),
            )
        )
        if knowledge_item_id is not None:
            stmt = stmt.where(ReanalysisClaim.knowledge_item_id == knowledge_item_id)
        result = await self._session.execute(stmt)
        return list(result.scalars().all())

    async def last_ended(
        self, tender_id: uuid.UUID, knowledge_item_id: uuid.UUID
    ) -> ReanalysisClaim | None:
        """PR 56: this item's last ended claim on the tender, or None when
        none has ended. It is the item's blocking claim when it is failed."""
        rows = await self._last_ended_per_item(tender_id, knowledge_item_id)
        return rows[0] if rows else None

    async def blocking_claims(self, tender_id: uuid.UUID) -> list[ReanalysisClaim]:
        """PR 56: the claims readiness blocks on, one per knowledge item at
        most, sorted by item: each item's last ended claim, by
        (state_version, attempt), when that claim is failed.

        For rows from before attempts existed (one attempt each, distinct
        versions) this is plan item 124's rule exactly: a failed claim with
        no completed claim at a later version. With attempts, a completed
        attempt 2 at the failed claim's own version clears the item, which a
        comparison of versions alone could not say."""
        return [
            claim
            for claim in await self._last_ended_per_item(tender_id)
            if claim.status == "failed"
        ]

    async def items_not_applied(self, tender_id: uuid.UUID) -> list[uuid.UUID]:
        """Plan item 124, readiness's reanalysis_not_applied: the knowledge
        items of this tender whose last ended claim is a failed one
        (blocking_claims), sorted. A running claim after the failure does
        not clear it; only a completed one does."""
        return [claim.knowledge_item_id for claim in await self.blocking_claims(tender_id)]

    async def running_reruns(self, tender_id: uuid.UUID) -> set[tuple[uuid.UUID, int, int]]:
        """PR 56: the tender's re-runs that have not ended, each as
        (knowledge item, state version, attempt). A failed claim whose next
        attempt is in this set is being re-run, as far as the rows say."""
        result = await self._session.execute(
            select(
                ReanalysisClaim.knowledge_item_id,
                ReanalysisClaim.state_version,
                ReanalysisClaim.attempt,
            ).where(
                ReanalysisClaim.tender_id == tender_id,
                ReanalysisClaim.status == "running",
                ReanalysisClaim.attempt > FIRST_ATTEMPT,
            )
        )
        return {(item_id, version, attempt) for item_id, version, attempt in result.all()}

    async def list_for_tender(
        self,
        tender_id: uuid.UUID,
        limit: int,
        before: tuple[datetime, uuid.UUID] | None = None,
    ) -> list[ReanalysisClaim]:
        """PR 56, the claims read: the tender's claims, one row per attempt,
        newest first by (created_at, id), at most `limit`, strictly older
        than `before` when a page continues."""
        stmt = select(ReanalysisClaim).where(ReanalysisClaim.tender_id == tender_id)
        if before is not None:
            stmt = stmt.where(
                tuple_(ReanalysisClaim.created_at, ReanalysisClaim.id) < tuple_(*before)
            )
        result = await self._session.execute(
            stmt.order_by(ReanalysisClaim.created_at.desc(), ReanalysisClaim.id.desc()).limit(limit)
        )
        return list(result.scalars().all())
