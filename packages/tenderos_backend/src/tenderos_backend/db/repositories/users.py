import uuid
from collections.abc import Collection

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.db.models.user import User


class UserRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create(self, email: str, password_hash: str, display_name: str) -> User:
        user = User(email=email, password_hash=password_hash, display_name=display_name)
        self._session.add(user)
        await self._session.flush()
        return user

    async def get(self, user_id: uuid.UUID) -> User | None:
        return await self._session.get(User, user_id)

    async def get_by_email(self, email: str) -> User | None:
        result = await self._session.execute(select(User).where(User.email == email))
        return result.scalar_one_or_none()

    async def display_names(self, user_ids: Collection[uuid.UUID]) -> dict[uuid.UUID, str]:
        """Each user's display name, by id, in one query (PR 49: a response
        names every person it carries a user id for). From users, never
        from memberships, so a removed member's name still resolves; no
        query for an empty set."""
        if not user_ids:
            return {}
        result = await self._session.execute(
            select(User.id, User.display_name).where(User.id.in_(set(user_ids)))
        )
        return {row.id: row.display_name for row in result}

    async def set_display_name(self, user: User, display_name: str) -> None:
        user.display_name = display_name
        await self._session.flush()
