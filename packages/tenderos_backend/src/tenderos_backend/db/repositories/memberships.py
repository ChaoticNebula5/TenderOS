import uuid

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.membership import OrganizationMembership
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.user import User


class MembershipRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create(
        self, organization_id: uuid.UUID, user_id: uuid.UUID, role: Role
    ) -> OrganizationMembership:
        membership = OrganizationMembership(
            organization_id=organization_id, user_id=user_id, role=role.value
        )
        self._session.add(membership)
        await self._session.flush()
        return membership

    async def get(
        self, organization_id: uuid.UUID, user_id: uuid.UUID
    ) -> OrganizationMembership | None:
        result = await self._session.execute(
            select(OrganizationMembership).where(
                OrganizationMembership.organization_id == organization_id,
                OrganizationMembership.user_id == user_id,
            )
        )
        return result.scalar_one_or_none()

    async def get_for_share(
        self, organization_id: uuid.UUID, user_id: uuid.UUID
    ) -> OrganizationMembership | None:
        """The membership, its row locked FOR SHARE until the transaction
        ends (PR 49: a gate decision stores the decider's role read this
        way). A role change or a removal (membership_service, which updates
        or deletes this row) waits for the decision, or the decision waits
        for it, so the role stored is the role at the moment of the write."""
        result = await self._session.execute(
            select(OrganizationMembership)
            .where(
                OrganizationMembership.organization_id == organization_id,
                OrganizationMembership.user_id == user_id,
            )
            .with_for_update(read=True)
            .execution_options(populate_existing=True)
        )
        return result.scalar_one_or_none()

    async def list_for_user(self, user_id: uuid.UUID) -> list[OrganizationMembership]:
        # PR 48: in the order the person joined (then by organization id, so
        # two joined in one transaction still have one order). Before, no
        # ORDER BY: "the first membership" the web app picked was whatever
        # order Postgres returned.
        result = await self._session.execute(
            select(OrganizationMembership)
            .where(OrganizationMembership.user_id == user_id)
            .order_by(OrganizationMembership.created_at, OrganizationMembership.organization_id)
        )
        return list(result.scalars().all())

    async def list_for_user_with_names(
        self, user_id: uuid.UUID
    ) -> list[tuple[OrganizationMembership, str]]:
        """Each membership with its organization's name, in list_for_user's
        order (PR 48: the web app's organization switcher labels them)."""
        result = await self._session.execute(
            select(OrganizationMembership, Organization.name)
            .join(Organization, Organization.id == OrganizationMembership.organization_id)
            .where(OrganizationMembership.user_id == user_id)
            .order_by(OrganizationMembership.created_at, OrganizationMembership.organization_id)
        )
        return [(row[0], row[1]) for row in result.all()]

    async def list_for_organization(
        self, organization_id: uuid.UUID
    ) -> list[tuple[OrganizationMembership, User]]:
        """Every member with their user row, by display name then user id
        (PR 48, the members read)."""
        result = await self._session.execute(
            select(OrganizationMembership, User)
            .join(User, User.id == OrganizationMembership.user_id)
            .where(OrganizationMembership.organization_id == organization_id)
            .order_by(User.display_name, User.id)
        )
        return [(row[0], row[1]) for row in result.all()]

    async def count_admins(self, organization_id: uuid.UUID) -> int:
        result = await self._session.execute(
            select(func.count())
            .select_from(OrganizationMembership)
            .where(
                OrganizationMembership.organization_id == organization_id,
                OrganizationMembership.role == Role.ADMIN.value,
            )
        )
        return int(result.scalar_one())

    async def set_role(self, membership: OrganizationMembership, role: Role) -> None:
        membership.role = role.value
        await self._session.flush()

    async def delete(self, membership: OrganizationMembership) -> None:
        await self._session.delete(membership)
        await self._session.flush()

    async def active_member(self, organization_id: uuid.UUID, user_id: uuid.UUID) -> bool:
        """Whether the user is still an active member of the organization:
        one indexed lookup (uq_org_user) joined to the user's is_active (PR
        48: an open event stream asks this on every poll)."""
        result = await self._session.execute(
            select(OrganizationMembership.id)
            .join(User, User.id == OrganizationMembership.user_id)
            .where(
                OrganizationMembership.organization_id == organization_id,
                OrganizationMembership.user_id == user_id,
                User.is_active.is_(True),
            )
        )
        return result.first() is not None
