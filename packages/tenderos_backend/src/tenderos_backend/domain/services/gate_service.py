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
    SEND_BACK_GATE_TYPES,
    SIGN_OFF_STEPS,
    action_for_gate_type,
    allowed_decisions_for,
    send_back_step_for,
    status_for_decision,
)

# PR 59 (D6): the longest note any decision may carry, in characters. Every
# note is stored and shown the same way, so the limit is every decision's.
# A send-back's note also goes into the model's prompt, inside a fence.
# Before PR 59 there was no limit; the longest stored note was 69 characters
# (development, 10 Dec).
NOTE_MAX_CHARS = 2000


class NoteTooLongError(Exception):
    """PR 59: the decision's note is over NOTE_MAX_CHARS. Nothing written;
    the route answers 422 NOTE_TOO_LONG."""


class SendBackNoteRequiredError(Exception):
    """PR 59 (decision 7, review change 1): a send-back with no note, or only
    whitespace. Every send-back needs one: the step runs again with it.
    Nothing written; the route answers 422 SEND_BACK_NOTE_REQUIRED."""


class SendBackNotOfferedError(Exception):
    """PR 59 (D5): Request changes on the cost budget gate, which offers
    Approve and Stop only. Nothing written; 422 SEND_BACK_NOT_OFFERED."""


class SendBackStepRequiredError(Exception):
    """PR 60 (D11): the sign-off's Request changes names no step (or one
    that is not a sign-off step). Nothing written; the route answers 422
    SEND_BACK_STEP_REQUIRED."""


class SendBackStepNotOfferedError(Exception):
    """PR 60 (D11): a step named on anything but the sign-off's Request
    changes, where it means nothing. Nothing written; the route answers 422
    SEND_BACK_STEP_NOT_OFFERED."""


def check_send_back_to(gate_type: str, decision: str, send_back_to: str | None) -> None:
    """PR 60 (D11): a sign-off's Request changes names the step to send the
    bid back to, and nothing else names one. Raises the refusal, or returns.
    The route calls it before readiness is read or anything is written;
    record_decision calls it again for any other caller."""
    sign_off_send_back = gate_type == "final_readiness" and decision == "request_changes"
    if sign_off_send_back and send_back_to not in SIGN_OFF_STEPS:
        raise SendBackStepRequiredError()
    if not sign_off_send_back and send_back_to is not None:
        raise SendBackStepNotOfferedError()


class SendBackLimitReachedError(Exception):
    """PR 59 (D6): the run's reviews have been sent back max_send_backs
    times. Nothing written; 409 SEND_BACK_LIMIT_REACHED, with the limit."""

    def __init__(self, limit: int) -> None:
        super().__init__(limit)
        self.limit = limit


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
    landed after the route's permission check). Nothing was written. is_member
    says which of the two it was, so the route answers as the check it
    repeats does: 403 ROLE_NOT_PERMITTED to a member, 403 ORG_ACCESS_DENIED
    to a person who is not one."""

    def __init__(self, *, is_member: bool) -> None:
        super().__init__(is_member)
        self.is_member = is_member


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


async def allowed_decisions_by_gate(
    uow: UnitOfWork, gates: list[ApprovalGate]
) -> dict[uuid.UUID, list[str]]:
    """PR 59 (D5, D6): the decisions each gate offers now: by its type, and
    without Request changes once its run has been sent back max_send_backs
    times. Computed on every read, not taken from the stored payload, which
    is what the gate offered when it opened: another review's send-back can
    reach the limit while this gate is still pending. Two queries for the
    whole list, whatever its length."""
    run_ids = list({gate.workflow_run_id for gate in gates})
    counts = await uow.gates.count_sent_back_by_run(run_ids, SEND_BACK_GATE_TYPES)
    limits = await uow.workflow.max_send_backs_by_run(run_ids)
    return {
        gate.id: allowed_decisions_for(
            gate.gate_type, counts[gate.workflow_run_id] >= limits[gate.workflow_run_id]
        )
        for gate in gates
    }


class TenderStateMovedError(Exception):
    """Plan item 93: the decision was conditional on the bid's state version
    (the final gate's approval, at the version its readiness was just
    recomputed at), and the version moved before the decision could be
    recorded. Nothing was written; the route answers READINESS_CHANGED."""


async def _replay_or_conflict(
    uow: UnitOfWork,
    gate: ApprovalGate,
    decision: str,
    decided_by: uuid.UUID,
    send_back_to: str | None = None,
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
    conflicts.

    PR 60 (D11): the same decision also names the same step. A sign-off
    sent back to Compliance, then asked for again with Requirements by the
    same approver, is a conflict: replaying it would answer 200 for a step
    that will not run. Every other gate records no step, and its requests
    name none, so they compare equal."""
    payload = gate.decision_payload or {}
    recorded = payload.get("decision")
    same_step = payload.get("send_back_to") == send_back_to
    if recorded == decision and gate.decided_by == decided_by and same_step:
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
    send_back_to: str | None = None,
    refuse_before_write: Callable[[UnitOfWork, ApprovalGate], Awaitable[None]] | None = None,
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

    refuse_before_write (PR 63): run in this transaction after the gate's
    lock and the decider's checks, right before that conditional write, for
    a pending gate only (a replay never reaches it); it raises to refuse,
    and nothing is written. The final gate's approval passes the claims
    regrounding check: a compliance write that committed before readiness
    read the version has its operation visible here, and one that committed
    after moved the version, which the conditional write refuses.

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

    PR 59 (B10): Request changes on Requirements, Compliance, Team, Pricing
    or the Final check is a send-back: the review's step runs again with the
    note, in the same run, and the review reopens (the graph's loop; see
    orchestration/routing.py). Refused, nothing written: a note over
    NOTE_MAX_CHARS on any decision (NoteTooLongError, checked first); a
    send-back with no note (SendBackNoteRequiredError); Request changes on
    the cost budget gate (SendBackNotOfferedError); a send-back past the
    run's max_send_backs (SendBackLimitReachedError). The count is the run's
    gates in changes_requested, read after this gate's lock; a run has one
    pending gate at a time, so two send-backs of one run are serialised by
    that lock, and the run's row is only read, never locked. The decision
    payload records the send-back's number and step, and the audit row is
    gate_sent_back, carrying the note (record_gate_decision does not).

    PR 60 (B10's rest): the sign-off's Request changes is a send-back too.
    It names the step to send the bid back to (send_back_to: requirements,
    compliance, team, pricing or proposal), needs a note, and counts toward
    the limit. The checks run in this order: the step (check_send_back_to,
    SendBackStepRequiredError or SendBackStepNotOfferedError), the note, the
    limit; readiness is never read for it. The payload and the audit row
    record send_back_to beside send_back_step, the picked step's status. A
    replay must name the same step (_replay_or_conflict).
    """
    if notes is not None and len(notes) > NOTE_MAX_CHARS:
        raise NoteTooLongError()
    async with UnitOfWork() as uow:
        gate = await uow.gates.get_for_update(gate_id)
        if gate is None:
            raise ValueError(f"ApprovalGate {gate_id} not found")

        if gate.status != "pending":
            replayed, is_new = await _replay_or_conflict(
                uow, gate, decision, decided_by, send_back_to
            )
            if before_commit is not None:
                await before_commit(uow, replayed)
            await uow.commit()
            return replayed, is_new

        check_send_back_to(gate.gate_type, decision, send_back_to)
        is_send_back = decision == "request_changes" and gate.gate_type in SEND_BACK_GATE_TYPES
        if decision == "request_changes" and gate.gate_type == "cost_budget":
            raise SendBackNotOfferedError()
        send_back_number: int | None = None
        if is_send_back:
            if not (notes or "").strip():
                raise SendBackNoteRequiredError()
            run = await uow.workflow.get_run(gate.workflow_run_id)
            if run is None:
                raise ValueError(f"WorkflowRun {gate.workflow_run_id} not found")
            sent_back = await uow.gates.count_sent_back(gate.workflow_run_id, SEND_BACK_GATE_TYPES)
            if sent_back >= run.max_send_backs:
                raise SendBackLimitReachedError(run.max_send_backs)
            send_back_number = sent_back + 1

        # PR 49 (decision 0145, Q1): the decider's role, read here, after the
        # gate's lock and in this transaction, its membership row locked FOR
        # SHARE so a concurrent role change or removal waits for this
        # decision (or this waits for it). The route checked the role in an
        # earlier transaction; a demotion or removal landing since then is
        # refused here, nothing written. Lock order: gate, then membership;
        # membership_service takes the organization row, then the membership,
        # and never a gate, so the two cannot deadlock.
        membership = await uow.memberships.get_for_share(organization_id, decided_by)
        if membership is None:
            raise DeciderNotPermittedError(is_member=False)
        if not role_may_decide(membership.role, gate.gate_type):
            raise DeciderNotPermittedError(is_member=True)
        decided_by_role = Role(membership.role).value

        decision_payload: dict = {"decision": decision, "notes": notes, "waived": waived}
        if waived:
            decision_payload["waived_blockers"] = waived_blockers or []
        if readiness_record:
            decision_payload.update(readiness_record)
        send_back_step = (
            None if send_back_number is None else send_back_step_for(gate.gate_type, send_back_to)
        )
        if send_back_number is not None:
            # Read by the gate node when the decision is resumed into it: it
            # becomes state["send_back"]["number"], which keys the reopened
            # review and the loop's cost check (orchestration/gates.py). On
            # the sign-off it becomes state["sign_off_redo"], with the picked
            # step (send_back_to).
            decision_payload["send_back_number"] = send_back_number
            decision_payload["send_back_step"] = send_back_step
            if send_back_to is not None:
                decision_payload["send_back_to"] = send_back_to

        if refuse_before_write is not None:
            # PR 63: the route's check that must see the bid as this
            # transaction does (the sign-off refusing while the bid's claims
            # are being grounded again). It raises to refuse; nothing has
            # been written yet.
            await refuse_before_write(uow, gate)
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
            replayed, is_new = await _replay_or_conflict(
                uow, gate, decision, decided_by, send_back_to
            )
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
        if send_back_number is not None:
            # B10: "audit each send-back with the note and the chosen step".
            # History serves the action key only, never the note (decision 6).
            # The key is send_back_step, as in the decision payload, never
            # "step": workflow_runs.step has one writer, and
            # tests/unit/test_run_step_writers.py refuses any other "step" key.
            audit_after.update(
                {
                    "gate_type": gate.gate_type,
                    "send_back_step": send_back_step,
                    "send_back_number": send_back_number,
                    "notes": notes,
                }
            )
            if send_back_to is not None:
                # PR 60: the step the approver picked. send_back_step alone
                # cannot tell Compliance, Team and Pricing apart (all three
                # run as running_specialists).
                audit_after["send_back_to"] = send_back_to
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(decided_by),
            # Inline, not a variable: test_history_actions reads each audit
            # write's action from the code, and resolves a conditional to both.
            action="gate_sent_back" if send_back_number is not None else "record_gate_decision",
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
