"""PR 61: every table keyed by an operation's kind names every kind, and the
submission pack's two actions stay inside the roles that read both pricing
and personal details.

An operation kind is used in four places, each a dict a missing key turns
into a KeyError at a different moment: the job timeout (at claim, through
lease_for, and at dispatch, as RQ's job timeout), the worker's handler (at
claim: the job logs and returns, leaving the operation queued until the
reaper), and the read action that following one needs (at every read of
it). This holds each equal to async_operation.OPERATION_KINDS, so a new
kind cannot reach one table and not another.
"""

from tenderos_api.routes.operations import _KIND_ACTIONS
from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.async_operation import (
    BID_WIDE_OPERATION_KINDS,
    OPERATION_KINDS,
)
from tenderos_backend.domain.policies.rbac import ACTION_ROLES, READ_ACTIONS
from tenderos_backend.domain.services.operation_service import JOB_TIMEOUT_SECONDS
from tenderos_worker.jobs.operations import _HANDLERS


def test_operation_kind_tables_cover_every_kind():
    kinds = set(OPERATION_KINDS)
    assert set(JOB_TIMEOUT_SECONDS) == kinds
    assert set(_HANDLERS) == kinds
    assert set(_KIND_ACTIONS) == kinds
    # Each read action is a read (the read-access matrix's own rule).
    assert set(_KIND_ACTIONS.values()) <= READ_ACTIONS


def test_the_submission_pack_is_a_bid_wide_kind_with_its_own_numbers():
    """Written by hand: one active build per bid, a 900 s job, and its own
    read action."""
    assert "submission_pack" in BID_WIDE_OPERATION_KINDS
    assert JOB_TIMEOUT_SECONDS["submission_pack"] == 900
    assert _KIND_ACTIONS["submission_pack"] == "view_submission_pack"


def test_pack_roles_hold_pricing_and_personal_details():
    """The pack holds the pricing workbooks and the selected people's
    resumes as uploaded: whoever builds or opens it must hold both reads.
    It also prints what TenderOS wrote of each requirement, from the
    company's money papers too, with nothing left out: whoever builds or
    opens it must be able to open those. Each action is inside that
    intersection, and today is exactly the bid manager and the admin
    (written out, so widening either fails here)."""
    all_three = (
        ACTION_ROLES["view_pricing"]
        & ACTION_ROLES["view_personal_details"]
        & ACTION_ROLES["view_money_papers"]
    )
    for action in ("build_submission_pack", "view_submission_pack"):
        assert ACTION_ROLES[action] <= all_three, action
        assert ACTION_ROLES[action] == frozenset({Role.BID_MANAGER, Role.ADMIN}), action
    assert "view_submission_pack" in READ_ACTIONS
    assert "build_submission_pack" not in READ_ACTIONS


def test_claim_regrounding_is_a_bid_wide_kind_with_its_own_numbers():
    """Written by hand (PR 63): one active regrounding per bid (a writer
    joins it), a 300 s job (six passes and 15.5 s of waits fit inside it),
    and every member may follow one; Check again is the bid manager's and
    the admin's, and is not a read."""
    from tenderos_backend.domain.services.claim_regrounding import (
        CLAIM_REGROUNDING_KIND,
        MAX_PASSES,
        PASS_WAITS_SECONDS,
    )

    assert CLAIM_REGROUNDING_KIND == "claim_regrounding"
    assert "claim_regrounding" in BID_WIDE_OPERATION_KINDS
    assert JOB_TIMEOUT_SECONDS["claim_regrounding"] == 300
    assert _KIND_ACTIONS["claim_regrounding"] == "view_bid"
    assert ACTION_ROLES["reground_claims"] == frozenset({Role.BID_MANAGER, Role.ADMIN})
    assert "reground_claims" not in READ_ACTIONS
    assert MAX_PASSES == len(PASS_WAITS_SECONDS) + 1 == 6
    assert sum(PASS_WAITS_SECONDS) < JOB_TIMEOUT_SECONDS["claim_regrounding"] / 10
