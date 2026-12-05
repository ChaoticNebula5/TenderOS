import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Protocol

from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.user import User
from tenderos_backend.db.models.workflow import ApprovalGate
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import (
    AGGREGATE_APPROVAL_GATE,
    EVENT_GATE_DECISION_RECORDED,
    gate_decision_recorded_idempotency_key,
    gate_decision_recorded_payload,
)
from tenderos_backend.domain.policies.rbac import ACTION_ROLES
from tenderos_backend.orchestration.gates import (
    GATE_TYPES,
    action_for_gate_type,
    status_for_decision,
)


class GateAlreadyDecidedError(Exception):
    """The gate is no longer pending and this decision is not a replay of
    the recorded one (Q7, PR 20): who decided it (their id, their display
    name, and since PR 49 the role they decided as), when, and what. A gate
    a cancel closed has no decider and no decision, so those are None;
    decided_at is when the cancel closed it. decided_by_role is also None
    for a gate decided before migration 053 (role not recorded)."""

    def __init__(
        self,
        decided_by: uuid.UUID | None,
        decided_by_name: str | None,
        decided_at: datetime | None,
        decision: str | None,
        decided_by_role: str | None = None,
    ) -> None:
        super().__init__(decision)
        self.decided_by = decided_by
        self.decided_by_name = decided_by_name
        self.decided_at = decided_at
        self.decision = decision
        self.decided_by_role = decided_by_role


class DeciderNotPermittedError(Exception):
    """PR 49 (decision 0145, Q1): read in the decision's own transaction,
    the caller is no longer a member of the gate's organization, or their
    role no longer holds the gate type's action (a demotion or removal that
    landed after the route's permission check). Nothing was written; the
    route answers 403 ORG_ACCESS_DENIED, like the check it repeats."""


def role_may_decide(role: Role | str, gate_type: str) -> bool:
    """Whether a member with this role may decide a gate of this type:
    the role holds GATE_TYPE_ACTIONS[gate_type] in rbac.ACTION_ROLES."""
    return Role(role) in ACTION_ROLES[action_for_gate_type(gate_type)]


class DecidableGate(Protocol):
    """What can_decide reads of a gate: an ApprovalGate, or the Home read's
    GateBrief (PR 51), so both use this one rule."""

    @property
    def gate_type(self) -> str: ...

    @property
    def status(self) -> str: ...


def can_decide(role: Role | str | None, gate: DecidableGate) -> bool:
    """PR 49: whether the decision buttons are offered to a caller with
    this role. True only while the gate is pending AND the role may decide
    its type, so a screen never offers a decision the server refuses for
    role or for state. It deliberately ignores refusals about how or when
    one decides (the Idempotency-Key, READINESS_CHANGED and
    READINESS_NOT_WAIVED on a final approval, a moved state version, another
    person deciding first): each has its own answer the screen handles."""
    return role is not None and gate.status == "pending" and role_may_decide(role, gate.gate_type)


async def deciders_by_gate_type(
    uow: UnitOfWork, organization_id: uuid.UUID
) -> dict[str, list[tuple[User, Role]]]:
    """PR 49: for every gate type, each current, active member of the
    organization whose role may decide it, with that role, by display name
    then user id (the members read's order). One query for every gate type,
    so a run's whole gate list costs one; a deactivated user cannot sign in
    and is left out."""
    deciders: dict[str, list[tuple[User, Role]]] = {gate_type: [] for gate_type in GATE_TYPES}
    for membership, user in await uow.memberships.list_for_organization(organization_id):
        if not user.is_active:
            continue
        role = Role(membership.role)
        for gate_type, people in deciders.items():
            if role_may_decide(role, gate_type):
                people.append((user, role))
    return deciders


class TenderStateMovedError(Exception):
    """Plan item 93: the decision was conditional on the bid's state version
    (the final gate's approval, at the version its readiness was just
    recomputed at), and the version moved before the decision could be
    recorded. Nothing was written; the route answers READINESS_CHANGED."""


async def _replay_or_conflict(
    uow: UnitOfWork, gate: ApprovalGate, decision: str, decided_by: uuid.UUID
) -> tuple[ApprovalGate, bool]:
    """The answer for a decision on a gate that is no longer pending. The
    same decision by the same approver is a replay (is_new_decision=False,
    no new outbox row): a retry of their own request. Anything else is
    GateAlreadyDecidedError, which the route answers with 409, carrying who
    decided and when; nothing is written either way.

    Q7 (PR 20): before, the same decision by another approver replayed with
    a 200, so they were told their approval went through while the gate
    records the first approver and their notes. A gate closed by a cancel
    records decision None and no decider, so every decision on it
    conflicts."""
    recorded = (gate.decision_payload or {}).get("decision")
    if recorded == decision and gate.decided_by == decided_by:
        return gate, False
    name: str | None = None
    if gate.decided_by is not None:
        user = await uow.users.get(gate.decided_by)
        if user is not None:
            # PR 48: every user has a display name, and nothing falls back
            # to an email (the 409 reaches every role that may decide).
            name = user.display_name
    raise GateAlreadyDecidedError(
        decided_by=gate.decided_by,
        decided_by_name=name,
        decided_at=gate.decided_at,
        decision=recorded,
        decided_by_role=gate.decided_by_role,
    )


async def get_gate(gate_id: uuid.UUID) -> ApprovalGate | None:
    async with UnitOfWork() as uow:
        return await uow.gates.get(gate_id)


async def list_gates_for_run(workflow_run_id: uuid.UUID) -> list[ApprovalGate]:
    async with UnitOfWork() as uow:
        return await uow.gates.list_for_run(workflow_run_id)


async def record_decision(
    gate_id: uuid.UUID,
    organization_id: uuid.UUID,
    decided_by: uuid.UUID,
    decision: str,
    notes: str | None,
    waived: bool = False,
    waived_blockers: list | None = None,
    readiness_record: dict | None = None,
    require_tender_state_version: int | None = None,
    before_commit: Callable[[UnitOfWork, ApprovalGate], Awaitable[None]] | None = None,
) -> tuple[ApprovalGate, bool]:
    """Record a gate decision. Returns (gate, is_new_decision).

    R5: "a decision is idempotent." If the gate is already decided with this exact
    decision, replay it (is_new_decision=False) rather than erroring or writing
    twice - repeating the same POST (e.g. a retried request using a fresh
    Idempotency-Key by mistake) must not double-enqueue a resume job. A *different*
    decision against an already-decided gate is a real conflict, not a replay, and
    so, since Q7 (PR 20), is the same decision by another approver: a replay is
    only for the approver who decided (_replay_or_conflict).
    Two decisions racing on one pending gate get the same answers (plan item 57):
    the gate update is conditional on status = 'pending', so the one that loses
    is answered like a decision arriving after the other, and the outbox's unique
    idempotency_key stays a backstop rather than the guard.

    Assumes the caller already confirmed the gate exists (the route resolves
    gate_type -> RBAC action from it before this is ever called, so a second
    "not found" branch here would be unreachable).

    waived/waived_blockers (CodeRabbit review): decide_gate (routes/gates.py)
    passes waived=True only when this specific decision actually bypassed an
    outstanding READINESS_NOT_WAIVED rejection - not merely whenever the
    caller's request body happened to set waive=true (e.g. on an already-
    ready gate, where waive=true asked for nothing and bypassed nothing).
    Persisted in both the gate's own decision_payload and the audit event,
    together with which blockers were outstanding at the moment of waiving -
    a waiver enforced but not recorded is an auditable bypass with no
    audit trail, which defeats the entire reason this was built as a
    distinct act instead of letting a bare "approve" through.

    readiness_record (PR 55): for a final gate's approval, which readiness
    report was approved (its id and generation), stored in the decision
    payload and the audit event beside the waiver. Before PR 55 the record
    held the waived blockers and nothing that said which report they were.

    require_tender_state_version (plan item 93): the decision is recorded
    only if the gate's tender is still at that version, in the same
    conditional UPDATE; otherwise TenderStateMovedError, nothing written.

    PR 16 (plan item 21's limits 1 and 2 for this route): one transaction.
    The gate is read with its row locked, so a second decision or a cancel
    on it waits until this one commits or rolls back. before_commit runs
    last inside the transaction, with the decided (or replayed) gate: the
    route completes its idempotency record there, so the decision and its
    replayable answer commit together, and a crash on either side of the
    commit leaves both or neither. A conflict raises before it runs, so
    nothing is stored and the route releases the key.

    Lock order with a cancel (PR 16 review): a cancel updates its run's row,
    then closes the run's pending gates (cancel_workflow_run). This
    transaction locks the gate first and touches the run's row only through
    its audit row's foreign key check, which takes FOR KEY SHARE, a mode a
    plain run update does not block. So the two orders differ but cannot
    deadlock: the cancel waits for this decision, or this decision waits for
    the cancel. Taking a stronger lock on the run row here (FOR SHARE or
    FOR UPDATE, after the gate's) would deadlock with a cancel; so would the
    cancel locking its run row FOR UPDATE. test_gate_decision_race.py runs
    both orders through the routes.
    """
    async with UnitOfWork() as uow:
        gate = await uow.gates.get_for_update(gate_id)
        if gate is None:
            raise ValueError(f"ApprovalGate {gate_id} not found")

        if gate.status != "pending":
            replayed, is_new = await _replay_or_conflict(uow, gate, decision, decided_by)
            if before_commit is not None:
                await before_commit(uow, replayed)
            await uow.commit()
            return replayed, is_new

        # PR 49 (decision 0145, Q1): the decider's role, read here, after the
        # gate's lock and in this transaction, its membership row locked FOR
        # SHARE so a concurrent role change or removal waits for this
        # decision (or this waits for it). The route checked the role in an
        # earlier transaction; a demotion or removal landing since then is
        # refused here, nothing written. Lock order: gate, then membership;
        # membership_service takes the organization row, then the membership,
        # and never a gate, so the two cannot deadlock.
        membership = await uow.memberships.get_for_share(organization_id, decided_by)
        if membership is None or not role_may_decide(membership.role, gate.gate_type):
            raise DeciderNotPermittedError()
        decided_by_role = Role(membership.role).value

        decision_payload: dict = {"decision": decision, "notes": notes, "waived": waived}
        if waived:
            decision_payload["waived_blockers"] = waived_blockers or []
        if readiness_record:
            decision_payload.update(readiness_record)

        updated = await uow.gates.record_decision(
            gate_id=gate_id,
            decided_by=decided_by,
            status=status_for_decision(decision),
            decision_payload=decision_payload,
            require_tender_state_version=require_tender_state_version,
            decided_by_role=decided_by_role,
        )
        if updated is None:
            # Plan item 57: another request decided (or a cancel closed) the
            # gate between the read above and this update, and the update's
            # status = 'pending' condition matched nothing; nothing has been
            # written. Answer as for a decision arriving after that one did:
            # the winner's decision, re-read now that it has committed.
            await uow.session.refresh(gate)
            if gate.status == "pending":
                # Plan item 93: still pending, so the update's other
                # condition failed: the bid's state version moved.
                raise TenderStateMovedError()
            # Unreachable while the row lock above is held (PR 16): nothing
            # else can decide or close this gate meanwhile. Kept as the
            # answer the conditional update has always given.
            replayed, is_new = await _replay_or_conflict(uow, gate, decision, decided_by)
            if before_commit is not None:
                await before_commit(uow, replayed)
            await uow.commit()
            return replayed, is_new
        await uow.outbox.create(
            aggregate_type=AGGREGATE_APPROVAL_GATE,
            aggregate_id=gate_id,
            event_type=EVENT_GATE_DECISION_RECORDED,
            payload=gate_decision_recorded_payload(gate_id, gate.workflow_run_id),
            idempotency_key=gate_decision_recorded_idempotency_key(gate_id),
        )
        audit_after: dict = {"decision": decision, "waived": waived, "role": decided_by_role}
        if waived:
            audit_after["waived_blockers"] = waived_blockers or []
        if readiness_record:
            audit_after.update(readiness_record)
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(decided_by),
            action="record_gate_decision",
            tender_id=gate.tender_id,
            workflow_run_id=gate.workflow_run_id,
            target_type="approval_gate",
            target_id=gate_id,
            after=audit_after,
        )
        if before_commit is not None:
            await before_commit(uow, updated)
        await uow.commit()
        return updated, True
