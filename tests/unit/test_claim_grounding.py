"""domain/services/proposal_service.py::enforce_claim_grounding - B9's
direct analog of test_evidence_sufficiency.py (B7) and
test_talent_gap_enforcement.py (B8A). Pins the claim invariant: a
non-factual claim is always not_required, a factual claim with no resolved
evidence is always unsupported (never silently downgraded to
not_required), and a compliance-type claim whose linked requirement's
approved status isn't affirmative is forced to needs_review regardless of
how much evidence it cites (E7's "compliance position mismatch flagged"
test).

enforce_claim_grounding deliberately takes no section name at all - this is
what makes the "no narrative exemption for Company Overview" requirement a
structural guarantee rather than a policy the function could get
selectively wrong: there is no parameter it could even branch on. A
section-specific proof (a claim drafted into Company Overview by name
still lands unsupported) lives in test_proposal_service.py instead, since
that's the layer that actually knows which section a claim came from.
"""

import uuid

from tenderos_backend.agents.schemas.proposal import ProposalClaimDraft
from tenderos_backend.domain.services.proposal_service import enforce_claim_grounding
from tenderos_backend.domain.team_claims import NO_PEOPLE, TeamCheck


def _claim(**overrides) -> ProposalClaimDraft:
    fields = {
        "claim_text": "The company has delivered three telecom network migrations.",
        "claim_type": "experience",
        "is_factual": True,
    }
    fields.update(overrides)
    return ProposalClaimDraft(**fields)


def test_non_factual_claim_is_not_required_even_with_no_evidence():
    claim = _claim(is_factual=False)

    result = enforce_claim_grounding(claim, [], [], {}, team=NO_PEOPLE)

    assert result.status == "not_required"


def test_factual_claim_with_no_evidence_is_unsupported_not_dropped():
    claim = _claim(is_factual=True)

    result = enforce_claim_grounding(claim, [], [], {}, team=NO_PEOPLE)

    assert result.status == "unsupported"


def test_factual_claim_with_evidence_is_grounded():
    claim = _claim(is_factual=True, claim_type="experience")

    result = enforce_claim_grounding(claim, [], [uuid.uuid4()], {}, team=NO_PEOPLE)

    assert result.status == "grounded"


def test_compliance_claim_matching_affirmative_status_is_grounded():
    requirement_id = uuid.uuid4()
    claim = _claim(is_factual=True, claim_type="compliance")

    result = enforce_claim_grounding(
        claim,
        [requirement_id],
        [uuid.uuid4()],
        {requirement_id: "fully_compliant"},
        team=NO_PEOPLE,
    )

    assert result.status == "grounded"


def test_compliance_claim_disagreeing_with_approved_status_is_needs_review_despite_evidence():
    # The "compliance position mismatch flagged" test (E7): a claim that
    # cites real evidence must still not be "grounded" if what it actually
    # asserts contradicts the tender's own recorded compliance decision.
    requirement_id = uuid.uuid4()
    claim = _claim(is_factual=True, claim_type="compliance")

    result = enforce_claim_grounding(
        claim, [requirement_id], [uuid.uuid4()], {requirement_id: "non_compliant"}, team=NO_PEOPLE
    )

    assert result.status == "needs_review"


def test_compliance_claim_for_requirement_with_no_approved_decision_is_needs_review():
    # A requirement missing from compliance_status_by_requirement has no
    # approved compliance decision at all - treated the same as a
    # non-affirmative status, not as "no opinion" / implicitly fine.
    requirement_id = uuid.uuid4()
    claim = _claim(is_factual=True, claim_type="compliance")

    result = enforce_claim_grounding(claim, [requirement_id], [uuid.uuid4()], {}, team=NO_PEOPLE)

    assert result.status == "needs_review"


def test_non_factual_claim_in_compliance_type_still_not_required():
    # is_factual is the only thing that may route a claim to not_required -
    # claim_type must never do that job either, symmetric to the
    # section-blindness guarantee above.
    requirement_id = uuid.uuid4()
    claim = _claim(is_factual=False, claim_type="compliance")

    result = enforce_claim_grounding(
        claim, [requirement_id], [], {requirement_id: "non_compliant"}, team=NO_PEOPLE
    )

    assert result.status == "not_required"


# PR 62 (D2): the team branch. The TeamCheck is built by hand here, as the
# caller's result; tests/unit/test_team_claims.py pins how it is computed.
_ASHA = uuid.uuid4()
_RAVI = uuid.uuid4()
_BACKED = TeamCheck(people=(_ASHA,), record_checked=True)


def test_one_person_backed_by_their_record_is_grounded_with_no_evidence():
    claim = _claim(claim_text="Asha Rao will serve as Technical Lead.", claim_type="team")

    result = enforce_claim_grounding(claim, [], [], {}, team=_BACKED)

    assert result.status == "grounded"


def test_cited_evidence_does_not_let_a_sentence_say_more_than_the_record():
    claim = _claim(claim_text="Asha has delivered 20 SSO projects.", claim_type="team")
    team = TeamCheck(
        people=(_ASHA,),
        record_checked=True,
        unbacked_words=("delivered", "20", "sso", "projects"),
    )

    result = enforce_claim_grounding(claim, [], [uuid.uuid4()], {}, team=team)

    assert result.status == "unsupported"


def test_the_check_is_type_blind_an_experience_claim_about_a_person_is_checked():
    claim = _claim(claim_text="Asha has delivered 20 SSO projects.", claim_type="experience")
    team = TeamCheck(people=(_ASHA,), record_checked=True, unbacked_words=("delivered",))

    assert enforce_claim_grounding(claim, [], [uuid.uuid4()], {}, team=team).status == (
        "unsupported"
    )


def test_a_person_who_does_not_count_makes_the_claim_unsupported_whatever_it_cites():
    claim = _claim(claim_text="Asha Rao will serve as Technical Lead.", claim_type="team")
    team = TeamCheck(people=(_ASHA,), failing_people=((_ASHA, "unverified"),), record_checked=True)

    result = enforce_claim_grounding(claim, [], [uuid.uuid4()], {}, team=team)

    assert result.status == "unsupported"


def test_two_people_are_not_record_grounded_and_keep_the_evidence_rule():
    claim = _claim(
        claim_text="Asha will serve as Project Manager, and Ravi as Technical Lead.",
        claim_type="team",
    )
    team = TeamCheck(people=(_ASHA, _RAVI), record_checked=False)

    assert enforce_claim_grounding(claim, [], [], {}, team=team).status == "unsupported"
    assert enforce_claim_grounding(claim, [], [uuid.uuid4()], {}, team=team).status == "grounded"


def test_a_narrative_claim_about_a_person_is_still_not_required():
    claim = _claim(claim_text="We are pleased to introduce Asha.", is_factual=False)
    team = TeamCheck(people=(_ASHA,), failing_people=((_ASHA, "not_selected"),))

    assert enforce_claim_grounding(claim, [], [], {}, team=team).status == "not_required"


def test_a_record_backed_compliance_claim_still_meets_the_compliance_position_check():
    requirement_id = uuid.uuid4()
    claim = _claim(claim_text="Asha Rao will serve as Technical Lead.", claim_type="compliance")

    result = enforce_claim_grounding(
        claim, [requirement_id], [], {requirement_id: "non_compliant"}, team=_BACKED
    )

    assert result.status == "needs_review"
