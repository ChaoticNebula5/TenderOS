import uuid

from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.membership import OrganizationMembership
from tenderos_backend.db.models.user import User
from tenderos_backend.db.unit_of_work import UnitOfWork


class UserNotFoundError(Exception):
    pass


class AlreadyMemberError(Exception):
    pass


class MemberNotFoundError(Exception):
    """The user is not a member of the organization (PR 48)."""


class LastAdminError(Exception):
    """The change would leave the organization with no admin (PR 48,
    decision 3): removing its only admin, or demoting them, whoever asks,
    the admin themself included."""


async def add_membership(
    organization_id: uuid.UUID, email: str, role: Role, actor_user_id: uuid.UUID
) -> OrganizationMembership:
    async with UnitOfWork() as uow:
        user = await uow.users.get_by_email(email)
        if user is None:
            raise UserNotFoundError(email)

        existing = await uow.memberships.get(organization_id, user.id)
        if existing is not None:
            raise AlreadyMemberError(email)

        membership = await uow.memberships.create(organization_id, user.id, role)
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action="add_membership",
            target_type="user",
            target_id=user.id,
            after={"role": role.value},
        )
        await uow.commit()
        return membership


async def list_members(
    organization_id: uuid.UUID,
) -> list[tuple[OrganizationMembership, User]]:
    """Every member with their user row, by display name (PR 48)."""
    async with UnitOfWork() as uow:
        return await uow.memberships.list_for_organization(organization_id)


async def change_role(
    organization_id: uuid.UUID, user_id: uuid.UUID, role: Role, actor_user_id: uuid.UUID
) -> tuple[OrganizationMembership, User]:
    """Sets a member's role, audited (PR 48); returns the membership and the
    member's user row. The same role again changes
    nothing and writes nothing. Demoting the organization's only admin is
    refused (LastAdminError); the organization's row is locked first, so two
    admins demoting each other at once cannot both pass the count."""
    async with UnitOfWork() as uow:
        await uow.organizations.get_for_update(organization_id)
        membership = await uow.memberships.get(organization_id, user_id)
        if membership is None:
            raise MemberNotFoundError(user_id)
        user = await uow.users.get(user_id)
        if user is None:
            raise MemberNotFoundError(user_id)
        before = Role(membership.role)
        if before == role:
            return membership, user
        if before == Role.ADMIN and await uow.memberships.count_admins(organization_id) <= 1:
            raise LastAdminError(user_id)
        await uow.memberships.set_role(membership, role)
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action="change_member_role",
            target_type="user",
            target_id=user_id,
            before={"role": before.value},
            after={"role": role.value},
        )
        await uow.commit()
        return membership, user


async def remove_member(
    organization_id: uuid.UUID, user_id: uuid.UUID, actor_user_id: uuid.UUID
) -> None:
    """Removes a member, audited with the role they had (PR 48). Only the
    membership row goes: the user, and every user id their past actions
    recorded, stay, so their name still resolves. Removing the
    organization's only admin is refused (LastAdminError), under the same
    lock as change_role. Their next request is refused by the per-request
    membership check, and an event stream they hold open ends at its next
    poll (tenderos_api/outbox_stream.py)."""
    async with UnitOfWork() as uow:
        await uow.organizations.get_for_update(organization_id)
        membership = await uow.memberships.get(organization_id, user_id)
        if membership is None:
            raise MemberNotFoundError(user_id)
        before = Role(membership.role)
        if before == Role.ADMIN and await uow.memberships.count_admins(organization_id) <= 1:
            raise LastAdminError(user_id)
        await uow.memberships.delete(membership)
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action="remove_membership",
            target_type="user",
            target_id=user_id,
            before={"role": before.value},
        )
        await uow.commit()
