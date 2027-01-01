"""The one rule for whether a compliance answer needs a person, whether it
blocks the sign-off, whether it can be confirmed with others, and why
TenderOS's own answer was lowered (domain/compliance_look.py and the reasons
of compliance_service.confirm_compliance_entries): each case, the order they
are asked in, and that every list of names is the same one wherever it is
written.

Pure: rows are built in memory and never stored. That the responses, the
review's counts, confirming many and the readiness report go by these rules is
tests/route/test_compliance_counts_agree.py.
"""

import itertools
import re
import uuid
from datetime import UTC, datetime
from typing import Any, get_args

import pytest
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.db.models.compliance import COMPLIANCE_ENTRY_STATUSES, ComplianceEntry
from tenderos_backend.db.models.requirement import Requirement
from tenderos_backend.domain import readiness_blockers
from tenderos_backend.domain.compliance_look import (
    ComplianceBlock,
    ComplianceNeedsLook,
    LoweredBecause,
    blocks,
    needs_look,
)
from tenderos_backend.domain.services.compliance_service import (
    LeftOutBecause,
    MaterializedEvidence,
    _left_out_because,
    enforce_evidence_sufficiency,
)

NOW = datetime(2026, 12, 30, 9, 0, tzinfo=UTC)
MET = "fully_compliant"
PARTLY = "partially_compliant"
NOT_MET = "non_compliant"

UNRESOLVED = "unresolved_mandatory_requirement"
NOT_MET_BLOCK = "mandatory_requirement_not_met"
OLDER_WORDS = "compliance_decision_predates_edit"
OPENED_AGAIN = "reopened_compliance_decision"
NO_VALID_PROOF = "compliant_decision_without_valid_evidence"


def _requirement(*, mandatory: bool = True, set_aside: bool = False) -> Requirement:
    return Requirement(mandatory=mandatory, rejected_at=NOW if set_aside else None)


def _answer(status: str, by: str = "analysis", **fields: Any) -> ComplianceEntry:
    """TenderOS's answer nobody approved, unless the fields say otherwise."""
    return ComplianceEntry(
        **{
            "status": status,
            "decided_by": by,
            "human_approved": False,
            "requirement_changed_at": None,
            **fields,
        }
    )


APPROVED = {"human_approved": True}
MARKED = {"requirement_changed_at": NOW}


# --- does it need a person? -------------------------------------------------


@pytest.mark.parametrize(
    ("answer", "expected"),
    [
        (_answer(MET), None),
        (_answer(MET, **APPROVED), None),
        (_answer(PARTLY), "not_met"),
        (_answer(PARTLY, **APPROVED), None),
        # A person's "met" that TenderOS answered otherwise since.
        (_answer(MET, "reviewer"), "opened_again"),
        (_answer(MET, "reviewer", **APPROVED), None),
        # Opened again says more than not met.
        (_answer(NOT_MET, "reviewer"), "opened_again"),
        (_answer(MET, **MARKED), "wording_changed"),
        # The new words are to be read either way, so they come first.
        (_answer(MET, "reviewer", **MARKED), "wording_changed"),
        (_answer(NOT_MET, **MARKED), "wording_changed"),
    ],
    ids=[
        "met",
        "met-and-confirmed",
        "partly-met",
        "partly-met-and-confirmed",
        "a-persons-met-opened-again",
        "a-persons-met",
        "a-persons-not-met-opened-again",
        "met-for-older-words",
        "opened-again-for-older-words",
        "not-met-for-older-words",
    ],
)
def test_what_needs_a_person(answer: ComplianceEntry, expected: str | None):
    assert needs_look(_requirement(), answer) == expected
    # Whether a must or not: somebody still has to answer it.
    assert needs_look(_requirement(mandatory=False), answer) == expected
    assert needs_look(_requirement(set_aside=True), answer) is None


def test_every_answer_that_is_not_met_needs_a_person_until_it_is_approved():
    for status in COMPLIANCE_ENTRY_STATUSES:
        expected = None if status == MET else "not_met"
        assert needs_look(_requirement(), _answer(status)) == expected
        assert needs_look(_requirement(), _answer(status, **APPROVED)) is None


# --- does it block the sign-off? --------------------------------------------


@pytest.mark.parametrize(
    ("answer", "proof", "must", "optional"),
    [
        (None, False, [UNRESOLVED], []),
        (_answer(MET), True, [], []),
        (_answer(MET, **APPROVED), False, [NO_VALID_PROOF], [NO_VALID_PROOF]),
        (_answer(PARTLY, **APPROVED), False, [NO_VALID_PROOF], [NO_VALID_PROOF]),
        (_answer(PARTLY), True, [], []),
        # A person who agrees that it is not met does not make it met.
        (_answer(NOT_MET, **APPROVED), False, [NOT_MET_BLOCK], []),
        (_answer("clarification_required"), False, [UNRESOLVED], []),
        (_answer("evidence_unavailable", **APPROVED), False, [UNRESOLVED], []),
        (_answer("not_reviewed"), False, [UNRESOLVED], []),
        (_answer(MET, "reviewer"), True, [OPENED_AGAIN], [OPENED_AGAIN]),
        (_answer(MET, **MARKED), True, [OLDER_WORDS], [OLDER_WORDS]),
        # One of the two, the one that applies.
        (_answer(MET, "reviewer", **MARKED), True, [OLDER_WORDS], [OLDER_WORDS]),
        # The others stand beside each other: each is cleared in its own way.
        (
            _answer(MET, "reviewer"),
            False,
            [OPENED_AGAIN, NO_VALID_PROOF],
            [OPENED_AGAIN, NO_VALID_PROOF],
        ),
        (_answer(NOT_MET, **MARKED), False, [NOT_MET_BLOCK, OLDER_WORDS], [OLDER_WORDS]),
    ],
    ids=[
        "no-answer",
        "met-on-valid-proof",
        "met-and-confirmed-on-none",
        "partly-met-on-none",
        "partly-met-on-valid-proof",
        "not-met-and-confirmed",
        "a-question-for-the-client",
        "no-proof-found-and-confirmed",
        "not-reviewed",
        "opened-again",
        "older-words",
        "opened-again-for-older-words",
        "opened-again-and-no-proof",
        "not-met-for-older-words",
    ],
)
def test_what_blocks(
    answer: ComplianceEntry | None, proof: bool, must: list[str], optional: list[str]
):
    assert blocks(_requirement(), answer, has_valid_proof=proof) == must
    assert blocks(_requirement(mandatory=False), answer, has_valid_proof=proof) == optional
    assert blocks(_requirement(set_aside=True), answer, has_valid_proof=proof) == []


def test_the_two_questions_agree_wherever_one_answers_the_other():
    """Over every state an answer can have: one opened again or given for
    older words both needs a person and blocks, by the matching name."""
    for status, by, approved, marked, must, proof in itertools.product(
        COMPLIANCE_ENTRY_STATUSES, ("analysis", "reviewer"), *[(True, False)] * 4
    ):
        # A mark always takes the approval away with it.
        if marked and approved:
            continue
        answer = _answer(
            status, by, human_approved=approved, requirement_changed_at=NOW if marked else None
        )
        look = needs_look(_requirement(mandatory=must), answer)
        found = blocks(_requirement(mandatory=must), answer, has_valid_proof=proof)
        assert (look == "wording_changed") == (OLDER_WORDS in found)
        assert (look == "opened_again") == (OPENED_AGAIN in found)
        assert len(found) == len(set(found))
        # Approving an answer never clears what is wrong with it.
        if approved and look is None and found:
            assert set(found) <= {UNRESOLVED, NOT_MET_BLOCK, NO_VALID_PROOF}


# --- can it be confirmed with others? ---------------------------------------

LATER = datetime(2026, 12, 30, 9, 0, 0, 1, tzinfo=UTC)


def _shown_and_now(shown: datetime, answer: ComplianceEntry | None, **where: Any) -> str | None:
    """The reason to leave this answer out, for a page that read it at
    `shown`."""
    return _left_out_because(
        answer,
        _requirement(set_aside=where.get("set_aside", False)),
        shown_updated_at=shown,
        is_closed=where.get("closed", False),
        has_valid_proof=where.get("proof", True),
    )


@pytest.mark.parametrize(
    ("answer", "where", "expected"),
    [
        (_answer(MET, updated_at=NOW), {}, None),
        (None, {}, "gone"),
        (
            _answer(MET, updated_at=NOW, **APPROVED),
            {"set_aside": True, "closed": True},
            "gone",
        ),
        (
            _answer(MET, updated_at=LATER, **APPROVED),
            {"proof": False, "closed": True},
            "already_confirmed",
        ),
        # A person's own "met" is confirmed as much as TenderOS's.
        (_answer(MET, "reviewer", updated_at=NOW, **APPROVED), {}, "already_confirmed"),
        (_answer(MET, updated_at=LATER), {}, "changed"),
        (
            _answer(NOT_MET, "reviewer", updated_at=LATER, **MARKED),
            {"proof": False, "closed": True},
            "changed",
        ),
        (_answer(MET, updated_at=NOW), {"closed": True}, "proof_is_closed"),
        # It is not theirs, whatever else it needs.
        (
            _answer(NOT_MET, "reviewer", updated_at=NOW, **MARKED),
            {"proof": False, "closed": True},
            "proof_is_closed",
        ),
        (
            _answer(NOT_MET, "reviewer", updated_at=NOW, **MARKED),
            {"proof": False},
            "wording_changed",
        ),
        (_answer(NOT_MET, "reviewer", updated_at=NOW), {"proof": False}, "opened_again"),
        (_answer(PARTLY, updated_at=NOW), {"proof": False}, "not_met"),
        # Approved as not met: it needs nobody, and there is nothing to
        # confirm.
        (_answer(NOT_MET, updated_at=NOW, **APPROVED), {}, "not_met"),
        (_answer(MET, updated_at=NOW), {"proof": False}, "proof_does_not_count"),
    ],
    ids=[
        "met-and-needs-nothing",
        "no-such-answer",
        "set-aside-before-confirmed",
        "confirmed-before-changed",
        "a-persons-own",
        "changed",
        "changed-before-what-needs-a-person",
        "written-from-a-paper-they-may-not-open",
        "closed-before-what-needs-a-person",
        "older-words-before-opened-again",
        "opened-again-before-not-met",
        "not-met-before-its-proof",
        "not-met-and-approved",
        "met-on-no-valid-proof",
    ],
)
def test_the_first_reason_that_is_true_leaves_an_answer_out(
    answer: ComplianceEntry | None, where: dict[str, Any], expected: str | None
):
    """Each row holds every later reason too, wherever a row can."""
    assert _shown_and_now(NOW, answer, **where) == expected


# --- one list of names ------------------------------------------------------


def test_the_blocks_are_the_readiness_reports_own_names():
    assert set(get_args(ComplianceBlock)) == {
        readiness_blockers.UNRESOLVED_MANDATORY_REQUIREMENT,
        readiness_blockers.MANDATORY_REQUIREMENT_NOT_MET,
        readiness_blockers.COMPLIANCE_DECISION_PREDATES_EDIT,
        readiness_blockers.REOPENED_COMPLIANCE_DECISION,
        readiness_blockers.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE,
    }


def test_confirming_many_names_its_reasons_in_the_order_it_asks_them():
    assert get_args(LeftOutBecause) == (
        "gone",
        "already_confirmed",
        "changed",
        "proof_is_closed",
        *get_args(ComplianceNeedsLook),
        "proof_does_not_count",
    )


def test_the_database_allows_exactly_the_codes_for_a_lowered_answer():
    (allowed,) = [
        str(constraint.sqltext)
        for constraint in ComplianceEntry.__table__.constraints
        if constraint.name == "ck_compliance_entry_automated_lowered_because"
    ]
    assert tuple(re.findall(r"'(\w+)'", allowed)) == get_args(LoweredBecause)


# --- why TenderOS's answer was lowered --------------------------------------


def _proposal(status: str) -> ComplianceProposal:
    return ComplianceProposal(
        status=status, confidence=0.5, reasoning_summary="TenderOS: a made up reason."
    )


def _proof(verified: bool, validity_status: str) -> MaterializedEvidence:
    return MaterializedEvidence(uuid.uuid4(), verified, validity_status)


COUNTS = _proof(True, "valid")
EXPIRED = _proof(False, "expired")
UNVERIFIED = _proof(False, "valid")
WITHDRAWN = _proof(False, "invalid")
UNKNOWN = _proof(False, "unknown")

_LOWERED: list[tuple[str, list[MaterializedEvidence], str, str]] = [
    (MET, [], "evidence_unavailable", "none_cited"),
    (PARTLY, [], "evidence_unavailable", "none_cited"),
    (MET, [EXPIRED], "evidence_unavailable", "expired"),
    (PARTLY, [EXPIRED, EXPIRED], "evidence_unavailable", "expired"),
    (MET, [UNVERIFIED], "evidence_unavailable", "unverified"),
    (MET, [WITHDRAWN], "evidence_unavailable", "withdrawn"),
    (MET, [UNKNOWN], "evidence_unavailable", "none_valid"),
    # More than one reason, none of them the whole of it.
    (MET, [EXPIRED, UNVERIFIED], "evidence_unavailable", "none_valid"),
    (MET, [COUNTS, EXPIRED], PARTLY, "only_part_valid"),
]


@pytest.mark.parametrize(
    ("proposed", "cited", "status", "code"),
    _LOWERED,
    ids=[f"{code}-{n}" for n, (_, _, _, code) in enumerate(_LOWERED)],
)
def test_each_way_an_answer_is_lowered(
    proposed: str, cited: list[MaterializedEvidence], status: str, code: str
):
    lowered = enforce_evidence_sufficiency(_proposal(proposed), cited)

    assert (lowered.status, lowered.downgraded, lowered.lowered_because) == (status, True, code)


def test_every_code_has_a_case_above():
    assert {code for *_, code in _LOWERED} == set(get_args(LoweredBecause))


@pytest.mark.parametrize(
    ("proposed", "cited"),
    [
        (MET, [COUNTS]),
        (PARTLY, [COUNTS, EXPIRED]),
        # Not a claim that it is met, so no proof is asked of it.
        (NOT_MET, []),
        ("clarification_required", [EXPIRED]),
        ("evidence_unavailable", []),
    ],
    ids=["met", "partly-met", "not-met", "a-question", "no-proof-found"],
)
def test_an_answer_that_is_not_lowered_has_no_code(
    proposed: str, cited: list[MaterializedEvidence]
):
    kept = enforce_evidence_sufficiency(_proposal(proposed), cited)

    assert (kept.status, kept.downgraded, kept.lowered_because) == (proposed, False, None)
