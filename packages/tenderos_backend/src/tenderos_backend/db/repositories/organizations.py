import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.db.models.organization import Organization


class OrganizationRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create(self, name: str) -> Organization:
        organization = Organization(name=name)
        self._session.add(organization)
        await self._session.flush()
        return organization

    async def get(self, organization_id: uuid.UUID) -> Organization | None:
        return await self._session.get(Organization, organization_id)

    async def get_for_update(self, organization_id: uuid.UUID) -> Organization | None:
        """The organization, its row locked until this transaction ends (PR
        48): taken before a membership change counts the admins, so two
        admins demoting or removing each other at once queue, and the second
        counts after the first commits. FOR NO KEY UPDATE, as
        TenderRepository.get_for_update: every insert that references the
        organization (an audit row, say) takes a KEY SHARE lock on it, which
        this does not block."""
        return await self._session.get(
            Organization, organization_id, with_for_update={"key_share": True}
        )
