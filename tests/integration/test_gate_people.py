"""PR 49 (item 66's B2b, decision 0145): who may decide a gate, and the role a
decider held when they decided, at the service (domain/services/gate_service).

- can_decide: true only while the gate is pending AND the caller's role may
  decide its type. Checked for all 7 roles by all 7 gate types, pending and
  decided, against a table written here by hand, not read from rbac.py
  (PR 47's rule: a test's expectations are not borrowed from the code it
  tests).
- deciders_by_gate_type: every current, active member whose role may decide
  each type, by name; after a role change and after a removal.
- record_decision stores the decider's role, read in its own transaction
  with the membership row locked FOR SHARE: a role change waits for the
  decision, and a decider whose role no longer permits is refused with
  nothing written (Q1).

The route-level behaviour (names, can_decide for the caller, the 403 and the
idempotency key) is tests/route/test_gate_people_routes.py. Every value is
fake.
"""

import asyncio
import uuid
from datetime import date

import pytest
from sqlalchemy import select, text, update
from tenderos_backend.core.enums import Role
from tenderos_backend.core.ist import end_of_day_ist
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.user import User
from tenderos_backend.db.models.workflow import ApprovalGate
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import gate_service, membership_service
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key

# Written by hand from rbac.ACTION_ROLES through GATE_TYPE_ACTIONS as they
# stand on 2026-12-03: which roles may decide each gate type. Admin may
# decide all seven. The pairs are literal; the enum only names the roles
# (PR 47's ROLES does the same).
MAY_DECIDE: dict[str, set[Role]] = {
    "requirement_review": {
        Role.BID_MANAGER,
        Role.SOLUTION_ARCHITECT,
        Role.PROPOSAL_WRITER,
        Role.ADMIN,
    },
    "compliance_review": {Role.BID_MANAGER, Role.SOLUTION_ARCHITECT, Role.APPROVER, Role.ADMIN},
    "resource_selection": {Role.BID_MANAGER, Role.TALENT_REVIEWER, Role.APPROVER, Role.ADMIN},
    "commercial_approval": {
        Role.BID_MANAGER,
        Role.COMMERCIAL_REVIEWER,
        Role.APPROVER,
        Role.ADMIN,
    },
    "finding_resolution": {Role.BID_MANAGER, Role.APPROVER, Role.ADMIN},
    "final_readiness": {Role.APPROVER, Role.ADMIN},
    "cost_budget": {Role.BID_MANAGER, Role.APPROVER, Role.ADMIN},
}
ROLES = list(Role)


def _gate(gate_type: str, status: str) -> ApprovalGate:
    """A gate row in memory: can_decide reads only its type and status."""
    return ApprovalGate(gate_type=gate_type, status=status)


@pytest.mark.parametrize("gate_type", sorted(MAY_DECIDE))
@pytest.mark.parametrize("role", ROLES, ids=[role.value for role in ROLES])
@pytest.mark.parametrize("status", ["pending", "approved", "rejected", "changes_requested"])
def test_can_decide_only_an_open_gate_the_role_may_decide(gate_type, role, status):
    expected = status == "pending" and role in MAY_DECIDE[gate_type]

    assert gate_service.can_decide(role, _gate(gate_type, status)) is expected


def test_can_decide_is_false_with_no_role():
    assert gate_service.can_decide(None, _gate("requirement_review", "pending")) is False


def test_the_table_covers_every_gate_type_and_role():
    """A new gate type, or a new role, fails here until someone writes into
    the table who may decide it, rather than inheriting whatever rbac.py
    says. Every role decides at least one gate type today."""
    assert set(MAY_DECIDE) == set(gate_service.GATE_TYPES)
    assert set().union(*MAY_DECIDE.values()) == set(Role)


async def _organization() -> tuple[uuid.UUID, uuid.UUID]:
    """An organization and one of its tenders."""
    async with UnitOfWork() as uow:
        org = Organization(name=f"Gate People {uuid.uuid4().hex[:6]}")
        uow.session.add(org)
        await uow.session.flush()
        tender = Tender(
            organization_id=org.id,
            name="People bid",
            submission_due_at=end_of_day_ist(date(2027, 1, 1)),
        )
        uow.session.add(tender)
        await uow.session.flush()
        await uow.commit()
        return org.id, tender.id


async def _member(
    organization_id: uuid.UUID, name: str, role: Role, *, active: bool = True
) -> uuid.UUID:
    async with UnitOfWork() as uow:
        user = await uow.users.create(
            email=f"{uuid.uuid4().hex}@example.test", password_hash="x", display_name=name
        )
        user.is_active = active
        await uow.memberships.create(organization_id, user.id, role)
        await uow.commit()
        return user.id


async def _open_gate(tender_id: uuid.UUID, gate_type: str = "requirement_review") -> uuid.UUID:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=tender_id, prompt_bundle_version="v1", model_config={}
        )
        gate_id = uuid.uuid4()
        await uow.gates.create(
            gate_id=gate_id,
            tender_id=tender_id,
            workflow_run_id=run.id,
            gate_key=derive_gate_key(gate_type, 0),
            gate_type=gate_type,
            request_payload=build_gate_payload(gate_id, gate_type, run.id, targets=[], summary={}),
        )
        await uow.commit()
        return gate_id


async def _deciders(organization_id: uuid.UUID) -> dict[str, list[tuple[str, str]]]:
    async with UnitOfWork() as uow:
        by_type = await gate_service.deciders_by_gate_type(uow, organization_id)
    return {
        gate_type: [(user.display_name, role.value) for user, role in people]
        for gate_type, people in by_type.items()
    }


# One member per role, named so the order by name differs from the order of
# the roles, plus a deactivated approver who must never be listed.
PEOPLE = {
    Role.ADMIN: "Zed Admin",
    Role.BID_MANAGER: "Bea Manager",
    Role.SOLUTION_ARCHITECT: "Sol Architect",
    Role.TALENT_REVIEWER: "Tal Reviewer",
    Role.COMMERCIAL_REVIEWER: "Cam Reviewer",
    Role.PROPOSAL_WRITER: "Pat Writer",
    Role.APPROVER: "Abe Approver",
}


def _expected(people: dict[Role, str]) -> dict[str, list[tuple[str, str]]]:
    return {
        gate_type: sorted((name, role.value) for role, name in people.items() if role in roles)
        for gate_type, roles in MAY_DECIDE.items()
    }


@pytest.mark.asyncio
async def test_deciders_are_the_active_members_whose_role_may_decide_by_name():
    org_id, _ = await _organization()
    ids = {role: await _member(org_id, name, role) for role, name in PEOPLE.items()}
    await _member(org_id, "Dee Inactive", Role.APPROVER, active=False)

    assert await _deciders(org_id) == _expected(PEOPLE)

    # A role change: the writer becomes a talent reviewer.
    await membership_service.change_role(
        org_id, ids[Role.PROPOSAL_WRITER], Role.TALENT_REVIEWER, actor_user_id=ids[Role.ADMIN]
    )
    after_change = await _deciders(org_id)
    assert ("Pat Writer", "proposal_writer") not in after_change["requirement_review"]
    assert ("Pat Writer", "talent_reviewer") in after_change["resource_selection"]

    # A removal: the approver is gone from every list, the admin remains.
    await membership_service.remove_member(
        org_id, ids[Role.APPROVER], actor_user_id=ids[Role.ADMIN]
    )
    after_removal = await _deciders(org_id)
    assert after_removal["final_readiness"] == [("Zed Admin", "admin")]
    assert all(
        "Abe Approver" not in [name for name, _ in people] for people in after_removal.values()
    )


async def _audit_after(gate_id: uuid.UUID) -> list[dict]:
    async with UnitOfWork() as uow:
        rows = await uow.session.execute(
            select(AuditEvent.after).where(
                AuditEvent.target_id == gate_id, AuditEvent.action == "record_gate_decision"
            )
        )
        return [row[0] for row in rows]


@pytest.mark.asyncio
async def test_the_decision_stores_the_role_the_decider_held():
    org_id, tender_id = await _organization()
    manager = await _member(org_id, "Bea Manager", Role.BID_MANAGER)
    gate_id = await _open_gate(tender_id)

    gate, is_new = await gate_service.record_decision(gate_id, org_id, manager, "approve", None)

    assert is_new
    assert gate.decided_by == manager
    assert gate.decided_by_role == "bid_manager"
    [after] = await _audit_after(gate_id)
    assert after["role"] == "bid_manager"


async def _set_role(organization_id: uuid.UUID, user_id: uuid.UUID, role: Role) -> None:
    """A role change written straight to the row: what a demotion landing
    after the route's permission check leaves for the decision to read."""
    async with UnitOfWork() as uow:
        await uow.session.execute(
            text(
                "UPDATE organization_memberships SET role = :role "
                "WHERE organization_id = :org AND user_id = :user"
            ),
            {"role": role.value, "org": organization_id, "user": user_id},
        )
        await uow.commit()


async def _status(gate_id: uuid.UUID) -> str:
    async with UnitOfWork() as uow:
        gate = await uow.gates.get(gate_id)
        assert gate is not None
        return gate.status


@pytest.mark.asyncio
async def test_a_decider_demoted_since_the_check_is_refused_and_nothing_is_written():
    org_id, tender_id = await _organization()
    writer = await _member(org_id, "Pat Writer", Role.PROPOSAL_WRITER)
    gate_id = await _open_gate(tender_id)
    await _set_role(org_id, writer, Role.TALENT_REVIEWER)

    with pytest.raises(gate_service.DeciderNotPermittedError) as refused:
        await gate_service.record_decision(gate_id, org_id, writer, "approve", None)

    # Still a member, so the route answers that it is their role.
    assert refused.value.is_member is True
    assert await _status(gate_id) == "pending"
    assert await _audit_after(gate_id) == []


@pytest.mark.asyncio
async def test_a_removed_decider_is_refused_and_nothing_is_written():
    org_id, tender_id = await _organization()
    admin = await _member(org_id, "Zed Admin", Role.ADMIN)
    manager = await _member(org_id, "Bea Manager", Role.BID_MANAGER)
    gate_id = await _open_gate(tender_id)
    await membership_service.remove_member(org_id, manager, actor_user_id=admin)

    with pytest.raises(gate_service.DeciderNotPermittedError) as refused:
        await gate_service.record_decision(gate_id, org_id, manager, "approve", None)

    assert refused.value.is_member is False
    assert await _status(gate_id) == "pending"
    assert await _audit_after(gate_id) == []


# A role change waiting on a row lock: its UPDATE of the membership row,
# blocked by the decision's FOR SHARE read.
_ROLE_CHANGE_WAITING = text(
    "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' "
    "AND query ILIKE 'UPDATE organization_memberships%'"
)


async def _waiting(task: asyncio.Task) -> bool:
    """Whether the role change is seen waiting on a lock within 10 s, with
    its task still running (the pattern test_gate_decision_race.py uses)."""
    for _ in range(200):
        if task.done():
            return False
        async with UnitOfWork() as uow:
            if (await uow.session.execute(_ROLE_CHANGE_WAITING)).scalar_one() > 0:
                return True
        await asyncio.sleep(0.05)
    return False


@pytest.mark.asyncio
async def test_a_role_change_waits_for_the_decision_that_read_the_role():
    org_id, tender_id = await _organization()
    admin = await _member(org_id, "Zed Admin", Role.ADMIN)
    manager = await _member(org_id, "Bea Manager", Role.BID_MANAGER)
    gate_id = await _open_gate(tender_id)
    held, release = asyncio.Event(), asyncio.Event()

    async def hold(uow, gate) -> None:
        held.set()
        await release.wait()

    decision = asyncio.create_task(
        gate_service.record_decision(gate_id, org_id, manager, "approve", None, before_commit=hold)
    )
    await asyncio.wait_for(held.wait(), timeout=10)
    change = asyncio.create_task(
        membership_service.change_role(org_id, manager, Role.APPROVER, actor_user_id=admin)
    )
    try:
        assert await _waiting(change), "the role change did not wait for the decision"
    finally:
        release.set()
        gate, _ = await decision
        await change

    assert gate.decided_by_role == "bid_manager", "the role at the moment of the write"
    async with UnitOfWork() as uow:
        membership = await uow.memberships.get(org_id, manager)
    assert membership is not None and membership.role == "approver"


@pytest.mark.asyncio
async def test_a_deactivated_user_row_is_not_needed_to_name_a_past_decider():
    """The name comes from users whatever the membership: a decider who is
    later deactivated and removed still has their name and role on record."""
    org_id, tender_id = await _organization()
    admin = await _member(org_id, "Zed Admin", Role.ADMIN)
    manager = await _member(org_id, "Bea Manager", Role.BID_MANAGER)
    gate_id = await _open_gate(tender_id)
    await gate_service.record_decision(gate_id, org_id, manager, "approve", None)

    await membership_service.remove_member(org_id, manager, actor_user_id=admin)
    async with UnitOfWork() as uow:
        await uow.session.execute(update(User).where(User.id == manager).values(is_active=False))
        await uow.commit()
        names = await uow.users.display_names([manager])
        gate = await uow.gates.get(gate_id)

    assert names == {manager: "Bea Manager"}
    assert gate is not None and gate.decided_by_role == "bid_manager"
