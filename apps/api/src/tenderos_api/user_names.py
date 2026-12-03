"""Names beside user ids in responses (PR 49, item 66's B2b, decision 0145).

Every response that carries a person's user id also carries their display
name (tests/route/test_response_user_names.py holds every response schema to
it). Names come from users, never from memberships, so a removed member's
name still resolves, and they are loaded in one query per response, never
one per row (tests/route/test_user_names_query_count.py pins it).
"""

from collections.abc import AsyncIterator, Iterable, Mapping, Sequence
from contextlib import asynccontextmanager
from uuid import UUID

from pydantic import BaseModel
from tenderos_backend.db.unit_of_work import UnitOfWork


@asynccontextmanager
async def unit_of_work(uow: UnitOfWork | None) -> AsyncIterator[UnitOfWork]:
    """The caller's unit of work when it has one (a response built inside
    the work's own transaction, as an idempotent answer is), else a new one
    for this read."""
    if uow is not None:
        yield uow
        return
    async with UnitOfWork() as new_uow:
        yield new_uow


async def display_names(
    user_ids: Iterable[UUID | None], uow: UnitOfWork | None = None
) -> dict[UUID, str]:
    """Every listed user's display name, by id: one query, none when the
    list holds no id."""
    wanted = {user_id for user_id in user_ids if user_id is not None}
    if not wanted:
        return {}
    async with unit_of_work(uow) as session_uow:
        return await session_uow.users.display_names(wanted)


async def add_names[Model: BaseModel](
    items: Sequence[Model], pairs: Mapping[str, str], uow: UnitOfWork | None = None
) -> list[Model]:
    """Copies of the responses with each name field filled from its id
    field, as `pairs` maps them ({"created_by": "created_by_name"}), from
    one query over every id the items hold. A null id, or an id with no
    user, gives a null name."""
    names = await display_names(
        (getattr(item, id_field) for item in items for id_field in pairs), uow
    )
    return [
        item.model_copy(
            update={
                name_field: names.get(getattr(item, id_field))
                for id_field, name_field in pairs.items()
            }
        )
        for item in items
    ]
