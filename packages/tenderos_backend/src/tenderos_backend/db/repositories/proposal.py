import uuid

from sqlalchemy import ColumnElement, and_, exists, func, literal, select, update
from sqlalchemy.dialects.postgresql import UUID, aggregate_order_by, distinct_on
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from tenderos_backend.db.models.compliance import EvidenceLink
from tenderos_backend.db.models.proposal import (
    CLAIM_POSITION_LOCATED,
    ProposalClaim,
    ProposalClaimEmployee,
    ProposalClaimEvidence,
    ProposalClaimRequirement,
    ProposalSection,
)
from tenderos_backend.db.models.requirement import Requirement


def claim_is_current() -> ColumnElement[bool]:
    """PR 58 (D7): a claim is current when it is not retired and its section
    row is the latest version of that section on its bid. The proposal is
    the latest version of each section (D7's assumption, recorded in
    KNOWN_LIMITATIONS); an earlier version's claims stop being current by a
    newer version existing, and a retired claim is no longer in its text.

    One clause, for a select that joins ProposalClaim to ProposalSection,
    used by every reader that checks or shows the proposal's claims (the red
    team's three claim checks, the critique, readiness, the graph projector
    and the knowledge reach lookup), so they agree on which claims count.
    The NOT EXISTS is served by uq_proposal_section_version."""
    newer = aliased(ProposalSection)
    newer_version = exists().where(
        newer.tender_id == ProposalSection.tender_id,
        newer.section_name == ProposalSection.section_name,
        newer.version > ProposalSection.version,
    )
    return and_(ProposalClaim.retired_at.is_(None), ~newer_version)


class ProposalRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    # ------------------------------------------------------------------
    # proposal_sections
    # ------------------------------------------------------------------

    async def create_proposal_section(
        self,
        tender_id: uuid.UUID,
        section_name: str,
        content: str = "",
        version: int = 1,
        status: str = "draft",
    ) -> ProposalSection:
        section = ProposalSection(
            tender_id=tender_id,
            section_name=section_name,
            content=content,
            version=version,
            status=status,
        )
        self._session.add(section)
        await self._session.flush()
        return section

    async def get_proposal_section(self, section_id: uuid.UUID) -> ProposalSection | None:
        return await self._session.get(ProposalSection, section_id)

    async def get_proposal_section_for_update(
        self, section_id: uuid.UUID
    ) -> ProposalSection | None:
        """The section, its row locked until this transaction ends, for a
        person's edit that takes its "before" from it (plan item 59, D5).
        FOR NO KEY UPDATE, as get_proposal_claim_for_update below: the
        UPDATE's own lock, which lets a new claim of the section through."""
        return await self._session.get(
            ProposalSection,
            section_id,
            with_for_update={"key_share": True},
            populate_existing=True,
        )

    async def get_latest_proposal_section(
        self, tender_id: uuid.UUID, section_name: str
    ) -> ProposalSection | None:
        # "Latest" here means highest version for this (tender, section_name)
        # pair - the row draft_proposal_for_tender checks to decide whether a
        # re-draft reuses it in place (status still 'draft') or must create a
        # new version instead (status already 'review'/'approved' - see the
        # versioning policy in proposal_service.py's own module docstring).
        result = await self._session.execute(
            select(ProposalSection)
            .where(
                ProposalSection.tender_id == tender_id,
                ProposalSection.section_name == section_name,
            )
            .order_by(ProposalSection.version.desc())
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def list_proposal_sections_for_tender(
        self, tender_id: uuid.UUID
    ) -> list[ProposalSection]:
        result = await self._session.execute(
            select(ProposalSection).where(ProposalSection.tender_id == tender_id)
        )
        return list(result.scalars().all())

    async def latest_sections_for_tender(self, tender_id: uuid.UUID) -> list[ProposalSection]:
        """PR 61: the latest version of each of the bid's sections, by name,
        in one statement (the submission pack's proposal). The highest
        version per name is the one uq_proposal_section_version makes
        unique, so there is no tie."""
        result = await self._session.execute(
            select(ProposalSection)
            .where(ProposalSection.tender_id == tender_id)
            .ext(distinct_on(ProposalSection.section_name))
            .order_by(ProposalSection.section_name, ProposalSection.version.desc())
        )
        return list(result.scalars().all())

    async def rewrite_draft_section(
        self, section_id: uuid.UUID, content: str
    ) -> ProposalSection | None:
        """A re-draft's in-place rewrite of a section that is still a draft
        (plan item 59): one conditional UPDATE, so a person's edit that moved
        the section to review meanwhile is never overwritten. Returns the
        section, or None, writing nothing, when it is no longer a draft."""
        result = await self._session.execute(
            update(ProposalSection)
            .where(ProposalSection.id == section_id, ProposalSection.status == "draft")
            .values(content=content)
            .returning(ProposalSection.id)
            .execution_options(synchronize_session=False)
        )
        if result.scalar_one_or_none() is None:
            return None
        return await self._session.get(ProposalSection, section_id, populate_existing=True)

    async def update_proposal_section(
        self, section_id: uuid.UUID, **fields: object
    ) -> ProposalSection:
        section = await self._session.get(ProposalSection, section_id)
        if section is None:
            raise ValueError(f"ProposalSection {section_id} not found")
        for key, value in fields.items():
            setattr(section, key, value)
        await self._session.flush()
        # Same DetachedInstanceError concern ComplianceRepository.update_
        # compliance_entry and RequirementRepository.update_fields document:
        # updated_at carries an onupdate=func.now() value a plain flush()
        # doesn't pull back into the Python object, and the route serializes
        # this object after the UnitOfWork's session has already closed.
        await self._session.refresh(section)
        return section

    # ------------------------------------------------------------------
    # proposal_claims
    # ------------------------------------------------------------------

    async def create_proposal_claim(
        self,
        section_id: uuid.UUID,
        claim_text: str,
        claim_type: str,
        is_factual: bool,
        grounding_status: str,
        content_fingerprint: str,
        claim_kind: str = "current",
        *,
        position_status: str,
        span_start: int | None,
        span_end: int | None,
    ) -> ProposalClaim:
        """PR 58 (migration 061): the column has no default, and neither has
        this function: every writer names the claim's position (status and
        span) by keyword, so no caller stores a status it did not decide.
        The table's checks hold the three together (a live claim is located
        exactly when it has a span)."""
        claim = ProposalClaim(
            section_id=section_id,
            claim_text=claim_text,
            claim_type=claim_type,
            is_factual=is_factual,
            claim_kind=claim_kind,
            grounding_status=grounding_status,
            content_fingerprint=content_fingerprint,
            position_status=position_status,
            span_start=span_start,
            span_end=span_end,
        )
        self._session.add(claim)
        await self._session.flush()
        return claim

    async def get_proposal_claim(self, claim_id: uuid.UUID) -> ProposalClaim | None:
        return await self._session.get(ProposalClaim, claim_id)

    async def get_proposal_claim_for_update(self, claim_id: uuid.UUID) -> ProposalClaim | None:
        """The claim, its row locked until this transaction ends, for a
        regrounding that takes its "before" from it (plan item 59, D6): a
        second regrounding waits here and reads the first one's status.

        FOR NO KEY UPDATE, the lock update_proposal_claim's UPDATE takes, so
        the write upgrades nothing and a new link to the claim (its foreign
        key check takes KEY SHARE) is not made to wait. populate_existing: a
        row this session already holds is read again."""
        return await self._session.get(
            ProposalClaim,
            claim_id,
            with_for_update={"key_share": True},
            populate_existing=True,
        )

    async def get_proposal_claim_by_fingerprint(
        self, section_id: uuid.UUID, content_fingerprint: str
    ) -> ProposalClaim | None:
        # proposal_claims' own UNIQUE(section_id, content_fingerprint) (Part
        # C) - the lookup that makes re-drafting a section idempotent: a
        # retry that reproduces the exact same claim text reuses this row
        # rather than raising IntegrityError or accumulating duplicates
        # (the stop-gate's own "retry does not duplicate claims" test).
        result = await self._session.execute(
            select(ProposalClaim).where(
                ProposalClaim.section_id == section_id,
                ProposalClaim.content_fingerprint == content_fingerprint,
            )
        )
        return result.scalar_one_or_none()

    async def lock_live_located_claims(self, section_id: uuid.UUID) -> list[ProposalClaim]:
        """PR 58 (D8.6): the section's live located claims, the only ones an
        edit can move or clear, each row locked FOR NO KEY UPDATE (as every
        claim lock, so a new link to one is not made to wait) and taken in
        id order, so two lockers of several claims never cross. The edit
        calls this holding the section's lock, and takes the bid after."""
        result = await self._session.execute(
            select(ProposalClaim)
            .where(
                ProposalClaim.section_id == section_id,
                ProposalClaim.retired_at.is_(None),
                ProposalClaim.position_status == CLAIM_POSITION_LOCATED,
            )
            .order_by(ProposalClaim.id)
            .with_for_update(key_share=True)
            .execution_options(populate_existing=True)
        )
        return list(result.scalars().all())

    async def list_current_claims_for_tender(self, tender_id: uuid.UUID) -> list[ProposalClaim]:
        """PR 58 (D7): the bid's current claims (claim_is_current), in one
        query, by section name, then place in the section (unplaced claims
        last), then id: an order of their own, so a reader that labels them
        (the critique) labels them the same way twice."""
        result = await self._session.execute(
            select(ProposalClaim)
            .join(ProposalSection, ProposalSection.id == ProposalClaim.section_id)
            .where(ProposalSection.tender_id == tender_id, claim_is_current())
            .order_by(
                ProposalSection.section_name,
                ProposalClaim.span_start.asc().nulls_last(),
                ProposalClaim.id,
            )
        )
        return list(result.scalars().all())

    async def current_factual_claim_ids_citing_requirements(
        self, tender_id: uuid.UUID
    ) -> list[uuid.UUID]:
        """PR 63: the claims a compliance answer's change can move, for the
        claim_regrounding job's pass: the bid's current claims
        (claim_is_current, readiness's set) that are factual and cite at least
        one requirement. One query, in id order, so a pass takes them in the
        same order every time."""
        result = await self._session.execute(
            select(ProposalClaim.id)
            .join(ProposalSection, ProposalSection.id == ProposalClaim.section_id)
            .where(
                ProposalSection.tender_id == tender_id,
                claim_is_current(),
                ProposalClaim.is_factual.is_(True),
                exists().where(ProposalClaimRequirement.proposal_claim_id == ProposalClaim.id),
            )
            .order_by(ProposalClaim.id)
        )
        return list(result.scalars().all())

    async def list_proposal_claims_for_section(self, section_id: uuid.UUID) -> list[ProposalClaim]:
        """Every claim of the section row, retired ones included (the list
        route shows each with its position). PR 58: in reading order, by
        span start, then the claims with no span (edited, not located, not
        recorded, retired) by id."""
        result = await self._session.execute(
            select(ProposalClaim)
            .where(ProposalClaim.section_id == section_id)
            .order_by(ProposalClaim.span_start.asc().nulls_last(), ProposalClaim.id)
        )
        return list(result.scalars().all())

    async def list_claim_places(
        self, claim_ids: list[uuid.UUID]
    ) -> list[tuple[ProposalClaim, ProposalSection, bool]]:
        """PR 58 (D11): each of these claims with its section row and whether
        it is current (claim_is_current), in one query. A claim id with no
        row is not returned."""
        if not claim_ids:
            return []
        result = await self._session.execute(
            select(ProposalClaim, ProposalSection, claim_is_current())
            .join(ProposalSection, ProposalSection.id == ProposalClaim.section_id)
            .where(ProposalClaim.id.in_(claim_ids))
        )
        return [(claim, section, bool(current)) for claim, section, current in result.all()]

    async def update_proposal_claim(self, claim_id: uuid.UUID, **fields: object) -> ProposalClaim:
        claim = await self._session.get(ProposalClaim, claim_id)
        if claim is None:
            raise ValueError(f"ProposalClaim {claim_id} not found")
        for key, value in fields.items():
            setattr(claim, key, value)
        await self._session.flush()
        return claim

    async def retire_claims_not_in(self, section_id: uuid.UUID, kept_fingerprints: set[str]) -> int:
        """PR 58 (D6): an in-place redraft retires every live claim of the
        section row that its draft no longer returns: retired_at set, the
        span cleared (the claim is no longer in the text), position_status
        kept as what the claim was when it was retired. Returns how many.

        One UPDATE, whose row locks are FOR NO KEY UPDATE, as every other
        claim lock. Its caller holds the section's row lock (the rewrite's
        UPDATE) and the draft's own claims first, so two redrafts or a
        redraft and an edit never take these rows in two orders; a
        regrounding holds at most one of them and takes nothing after it but
        the bid. synchronize_session=False: the caller reads none of these
        rows again in its transaction."""
        result = await self._session.execute(
            update(ProposalClaim)
            .where(
                ProposalClaim.section_id == section_id,
                ProposalClaim.retired_at.is_(None),
                ProposalClaim.content_fingerprint.not_in(kept_fingerprints),
            )
            .values(retired_at=func.now(), span_start=None, span_end=None)
            .returning(ProposalClaim.id)
            .execution_options(synchronize_session=False)
        )
        return len(result.scalars().all())

    # ------------------------------------------------------------------
    # proposal_claim_evidence / _requirements / _employees (junctions)
    # ------------------------------------------------------------------

    async def link_claim_evidence(
        self, proposal_claim_id: uuid.UUID, evidence_link_id: uuid.UUID
    ) -> bool:
        """True when a new link row was added (False: it already existed). Plan
        item 95: a new link is a new graph edge."""
        stmt = (
            pg_insert(ProposalClaimEvidence)
            .values(proposal_claim_id=proposal_claim_id, evidence_link_id=evidence_link_id)
            .on_conflict_do_nothing(constraint="uq_proposal_claim_evidence")
            .returning(ProposalClaimEvidence.id)
        )
        result = await self._session.execute(stmt)
        await self._session.flush()
        return result.scalar_one_or_none() is not None

    async def list_evidence_for_claim(
        self, proposal_claim_id: uuid.UUID
    ) -> list[ProposalClaimEvidence]:
        result = await self._session.execute(
            select(ProposalClaimEvidence).where(
                ProposalClaimEvidence.proposal_claim_id == proposal_claim_id
            )
        )
        return list(result.scalars().all())

    async def evidence_link_ids_for_claims(
        self, claim_ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, list[uuid.UUID]]:
        """PR 61: each claim's evidence link ids, oldest link first (created_at,
        then id), in one statement for every claim of the submission pack's
        evidence index. Every requested claim is a key, [] with no evidence."""
        found: dict[uuid.UUID, list[uuid.UUID]] = {claim_id: [] for claim_id in claim_ids}
        if not claim_ids:
            return found
        result = await self._session.execute(
            select(ProposalClaimEvidence.proposal_claim_id, EvidenceLink.id)
            .join(EvidenceLink, EvidenceLink.id == ProposalClaimEvidence.evidence_link_id)
            .where(ProposalClaimEvidence.proposal_claim_id.in_(claim_ids))
            .order_by(EvidenceLink.created_at, EvidenceLink.id)
        )
        for claim_id, link_id in result.all():
            found[claim_id].append(link_id)
        return found

    async def link_claim_requirement(
        self, proposal_claim_id: uuid.UUID, requirement_id: uuid.UUID
    ) -> bool:
        """True when a new link row was added (False: it already existed). Plan
        item 95: a new link is a new graph edge."""
        stmt = (
            pg_insert(ProposalClaimRequirement)
            .values(proposal_claim_id=proposal_claim_id, requirement_id=requirement_id)
            .on_conflict_do_nothing(constraint="uq_proposal_claim_requirement")
            .returning(ProposalClaimRequirement.id)
        )
        result = await self._session.execute(stmt)
        await self._session.flush()
        return result.scalar_one_or_none() is not None

    async def copy_claim_links(
        self, from_requirement_ids: list[uuid.UUID], to_requirement_id: uuid.UUID
    ) -> list[uuid.UUID]:
        """Link `to_requirement_id` to every claim linked to these
        requirements that it is not linked to already (plan item 126: a
        merge's survivor, a split's later parts). Returns the claims newly
        linked."""
        if not from_requirement_ids:
            return []
        source = (
            select(
                ProposalClaimRequirement.proposal_claim_id,
                literal(to_requirement_id, UUID(as_uuid=True)),
            )
            .where(ProposalClaimRequirement.requirement_id.in_(from_requirement_ids))
            .distinct()
        )
        result = await self._session.execute(
            pg_insert(ProposalClaimRequirement)
            .from_select(["proposal_claim_id", "requirement_id"], source)
            .on_conflict_do_nothing(constraint="uq_proposal_claim_requirement")
            .returning(ProposalClaimRequirement.proposal_claim_id)
        )
        return sorted(result.scalars().all())

    async def list_requirements_for_claim(
        self, proposal_claim_id: uuid.UUID
    ) -> list[ProposalClaimRequirement]:
        result = await self._session.execute(
            select(ProposalClaimRequirement).where(
                ProposalClaimRequirement.proposal_claim_id == proposal_claim_id
            )
        )
        return list(result.scalars().all())

    async def list_claims_addressing_only_rejected_requirements(
        self, tender_id: uuid.UUID
    ) -> list[tuple[ProposalClaim, list[str]]]:
        """Plan item 97, Q1: the bid's claims that address at least one
        requirement and only rejected ones, each with the rejected
        requirements' display codes, sorted. A claim with no requirement link
        is not listed (it was never tied to one), and neither is a claim with
        one live link. Read at query time from rejected_at.

        PR 58 (D7): current claims only (claim_is_current)."""
        codes = func.array_agg(
            aggregate_order_by(Requirement.display_code, Requirement.display_code)
        )
        result = await self._session.execute(
            select(ProposalClaim, codes)
            .join(ProposalSection, ProposalSection.id == ProposalClaim.section_id)
            .join(
                ProposalClaimRequirement,
                ProposalClaimRequirement.proposal_claim_id == ProposalClaim.id,
            )
            .join(Requirement, Requirement.id == ProposalClaimRequirement.requirement_id)
            .where(ProposalSection.tender_id == tender_id, claim_is_current())
            .group_by(ProposalClaim.id)
            .having(func.bool_and(Requirement.rejected_at.is_not(None)))
            .order_by(ProposalClaim.id)
        )
        return [(claim, list(codes)) for claim, codes in result.all()]

    async def link_claim_employee(
        self, proposal_claim_id: uuid.UUID, employee_knowledge_item_id: uuid.UUID
    ) -> bool:
        """True when a new link row was added (False: it already existed). Plan
        item 95: a new link is a new graph edge."""
        stmt = (
            pg_insert(ProposalClaimEmployee)
            .values(
                proposal_claim_id=proposal_claim_id,
                employee_knowledge_item_id=employee_knowledge_item_id,
            )
            .on_conflict_do_nothing(constraint="uq_proposal_claim_employee")
            .returning(ProposalClaimEmployee.id)
        )
        result = await self._session.execute(stmt)
        await self._session.flush()
        return result.scalar_one_or_none() is not None

    async def list_employees_for_claim(
        self, proposal_claim_id: uuid.UUID
    ) -> list[ProposalClaimEmployee]:
        result = await self._session.execute(
            select(ProposalClaimEmployee).where(
                ProposalClaimEmployee.proposal_claim_id == proposal_claim_id
            )
        )
        return list(result.scalars().all())
