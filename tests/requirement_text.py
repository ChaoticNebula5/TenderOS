"""A requirement's stored wording, for tests that split one (PR 55).

A split names the wording the person saw (`expected_text`) and is refused
when the stored wording is no longer that. A test that splits and is not
about that rule reads the wording here first, as a person reads the
requirement before splitting it, in place of repeating each fixture's text
at every call site. Tests of the rule itself (tests/integration/
test_review_repeats.py) send their own text.
"""

import uuid

from tenderos_backend.db.unit_of_work import UnitOfWork


async def wording(requirement_id: uuid.UUID | str) -> str:
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.get(uuid.UUID(str(requirement_id)))
    assert requirement is not None, f"requirement {requirement_id} not found"
    return requirement.requirement_text
