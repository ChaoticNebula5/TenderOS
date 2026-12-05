"""report_content_hash (plan item 93; v2 since PR 55, decision 0151): what
makes two reports at one version the same report.

The hash is over facts, never prose: ready, the counts, and each blocker's
category, reason, target, facts and the person's decision behind it. A
label, a title, a sentence, a person's name, who added a file and when
TenderOS last answered are not content, so any of them can change without a
report changing identity (the final gate's approval compares identities).

Before PR 55 the hash covered each blocker's message text, so rewording a
blocker changed every report that held it.
"""

import uuid
from datetime import UTC, date, datetime

import pytest
from tenderos_backend.domain import readiness_blockers as rb
from tenderos_backend.domain.readiness_blockers import blocker, report_content_hash

# The service re-exports the hash; callers have always imported it from there.
from tenderos_backend.domain.services import readiness_service

_PERSON = uuid.UUID(int=77)
_UPLOADER = uuid.UUID(int=88)
_AT = datetime(2026, 12, 3, 8, 35, tzinfo=UTC)


def _entry_blocker(**changes) -> dict:
    """One blocker that uses every part: a reason, facts of several kinds,
    labels and a person's decision."""
    given = {
        "reason": "expired",
        "facts": {
            "status": "fully_compliant",
            "evidence_item_ids": [uuid.UUID(int=5), uuid.UUID(int=4)],
            "expired_on": [date(2026, 3, 3)],
        },
        "labels": {"requirement_code": "ELIG-001", "evidence": [{"title": "ISO 27001"}]},
        "decision_kind": "decided",
        "decided_by": _PERSON,
        "decided_at": _AT,
    }
    given.update(changes)
    return blocker(
        rb.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE, "compliance_entry", uuid.UUID(int=2), **given
    )


def _document_blocker(**changes) -> dict:
    given = {
        "reason": "partly_read",
        "facts": {"parts_unread": 4, "parts_total": 12, "amendment": False},
        "labels": {"file_name": "tender.pdf"},
        "added_by": _UPLOADER,
        "added_at": _AT,
    }
    given.update(changes)
    return blocker(rb.DOCUMENT_NOT_EXTRACTED, "document", uuid.UUID(int=3), **given)


_BLOCKERS = [
    blocker(rb.STALE_GRAPH_PROJECTION, "tender", uuid.UUID(int=1), reason="behind"),
    _entry_blocker(),
    _document_blocker(),
    blocker(rb.RED_TEAM_REVIEW_INCOMPLETE, "tender", uuid.UUID(int=1), reason="last_pass_failed"),
]
_COUNTS = {"requirements_total": 3, "resource_gaps": 0, "open_clarifications": 1}


def _hash(blockers=None, ready=False, counts=None) -> str:
    return report_content_hash(
        ready, _BLOCKERS if blockers is None else blockers, counts or _COUNTS
    )


def _with(index: int, replacement: dict) -> list[dict]:
    return [replacement if i == index else b for i, b in enumerate(_BLOCKERS)]


def test_the_service_and_the_module_are_one_function():
    assert readiness_service.report_content_hash is report_content_hash


def test_the_hash_names_its_definition():
    value = _hash()
    assert value.startswith("v2:")
    assert len(value) == len("v2:") + 64
    # A row hashed before PR 55 is 64 hex characters or 'legacy-' + an id:
    # neither can equal a v2 value, so such a row is never reused for one.
    assert not value.startswith("legacy-")


def test_the_same_content_hashes_the_same():
    assert _hash() == report_content_hash(False, [dict(b) for b in _BLOCKERS], dict(_COUNTS))


def test_blocker_order_and_key_order_are_not_content():
    reordered_keys = dict(reversed(list(_COUNTS.items())))
    assert _hash() == report_content_hash(False, list(reversed(_BLOCKERS)), reordered_keys)


def test_ready_the_counts_and_the_blockers_are_content():
    base = _hash()
    assert _hash(ready=True) != base, "ready"
    assert _hash(_BLOCKERS[:-1]) != base, "a blocker"
    assert _hash(counts={**_COUNTS, "resource_gaps": 1}) != base, "a count"


@pytest.mark.parametrize(
    ("what", "changed"),
    [
        ("the reason", _entry_blocker(reason="unverified")),
        (
            "a code fact",
            _entry_blocker(
                facts={
                    "status": "partially_compliant",
                    "evidence_item_ids": [uuid.UUID(int=5), uuid.UUID(int=4)],
                    "expired_on": [date(2026, 3, 3)],
                }
            ),
        ),
        (
            "a date fact",
            _entry_blocker(
                facts={
                    "status": "fully_compliant",
                    "evidence_item_ids": [uuid.UUID(int=5), uuid.UUID(int=4)],
                    "expired_on": [date(2026, 3, 4)],
                }
            ),
        ),
        (
            "an id fact",
            _entry_blocker(
                facts={
                    "status": "fully_compliant",
                    "evidence_item_ids": [uuid.UUID(int=5), uuid.UUID(int=6)],
                    "expired_on": [date(2026, 3, 3)],
                }
            ),
        ),
        ("what was decided", _entry_blocker(decision_kind="approved")),
        ("who decided", _entry_blocker(decided_by=uuid.UUID(int=78))),
        ("when they decided", _entry_blocker(decided_at=datetime(2026, 12, 4, tzinfo=UTC))),
    ],
)
def test_each_fact_is_content(what, changed):
    assert _hash(_with(1, changed)) != _hash(), what


def test_a_number_fact_and_a_flag_fact_are_content():
    base = _hash()
    fewer = _document_blocker(facts={"parts_unread": 3, "parts_total": 12, "amendment": False})
    amendment = _document_blocker(facts={"parts_unread": 4, "parts_total": 12, "amendment": True})
    assert _hash(_with(2, fewer)) != base
    assert _hash(_with(2, amendment)) != base


def test_the_target_is_content():
    moved = blocker(rb.STALE_GRAPH_PROJECTION, "tender", uuid.UUID(int=9), reason="behind")
    assert _hash(_with(0, moved)) != _hash()


def test_labels_are_not_content():
    renamed = _entry_blocker(
        labels={"requirement_code": "ELIG-099", "evidence": [{"title": "Renamed"}]}
    )
    assert _hash(_with(1, renamed)) == _hash()


def test_a_sentence_a_title_and_a_name_are_not_content():
    # Nothing writes these into a report. If something ever did, the hash
    # still would not read them: it reads its own list of keys only.
    worded = {
        **_BLOCKERS[1],
        "title": "Any title",
        "message": "Any sentence at all.",
        "decided_by_name": "Asha Rao",
        "decided_line": "Decided by Asha Rao on 3 Dec 2026, 14:05 IST.",
    }
    assert _hash(_with(1, worded)) == _hash()


def test_who_added_a_file_is_not_content():
    # documents.uploaded_by is ON DELETE SET NULL. Deleting the uploader's
    # account must not change a report's identity, or it would refuse a
    # pending final gate (READINESS_CHANGED) for nothing a reviewer decided.
    base = _hash()
    assert _hash(_with(2, _document_blocker(added_by=None))) == base, "the uploader removed"
    assert _hash(_with(2, _document_blocker(added_by=uuid.UUID(int=89)))) == base
    assert _hash(_with(2, _document_blocker(added_at=datetime(2027, 1, 1, tzinfo=UTC)))) == base


def test_when_tenderos_last_answered_is_not_content():
    # A re-evaluation that reaches the same answer moves this time only.
    first = blocker(
        rb.MANDATORY_REQUIREMENT_NOT_MET,
        "requirement",
        uuid.UUID(int=4),
        facts={"answered_by": "analysis", "approved": False},
        decision_kind=rb.ANALYSED,
        analysed_at=_AT,
    )
    later = {**first, "analysed_at": datetime(2026, 12, 9, tzinfo=UTC).isoformat()}
    assert report_content_hash(False, [first], _COUNTS) == report_content_hash(
        False, [later], _COUNTS
    )
    # That the answer is TenderOS's own, and not a person's, is content.
    by_a_person = {
        **first,
        "decision_kind": "decided",
        "decided_by": str(_PERSON),
        "decided_at": _AT.isoformat(),
    }
    assert report_content_hash(False, [first], _COUNTS) != report_content_hash(
        False, [by_a_person], _COUNTS
    )


def test_the_hashed_keys_are_exactly_these():
    # Written by hand: adding a key to the hash is a decision, since it can
    # refuse a pending final gate. labels, added_by, added_at, analysed_at
    # are a blocker's other keys and must stay out.
    assert rb.HASHED_KEYS == (
        "category",
        "reason",
        "target_type",
        "target_id",
        "facts",
        "decision_kind",
        "decided_by",
        "decided_at",
    )
    assert set(_BLOCKERS[1]) - set(rb.HASHED_KEYS) == {
        "labels",
        "added_by",
        "added_at",
        "analysed_at",
    }


# A fact cannot be free text: each key is declared with its kind.


def test_an_undeclared_fact_is_refused():
    with pytest.raises(ValueError, match="no fact"):
        blocker(rb.STALE_GRAPH_PROJECTION, "tender", None, reason="behind", facts={"note": "x"})
    with pytest.raises(ValueError, match="no fact"):
        _document_blocker(facts={"file_name": "tender.pdf"})


@pytest.mark.parametrize(
    "facts",
    [
        {"status": "Not met, as the reviewer said."},  # a sentence is not a code
        {"status": "non compliant"},
        {"status": 3},
        {"evidence_item_ids": ["not-a-uuid"]},
        {"expired_on": ["2026-03-03"]},  # a date, not text
        {"expired_on": [datetime(2026, 3, 3, tzinfo=UTC)]},
    ],
)
def test_a_fact_of_the_wrong_kind_is_refused(facts):
    with pytest.raises(TypeError):
        _entry_blocker(facts=facts)


def test_a_number_is_not_a_flag_and_a_flag_is_not_a_number():
    with pytest.raises(TypeError):
        _document_blocker(facts={"parts_unread": True})
    with pytest.raises(TypeError):
        _document_blocker(facts={"amendment": 1})


def test_an_unknown_category_reason_or_decision_is_refused():
    with pytest.raises(ValueError, match="unknown blocker category"):
        blocker("something_new", "tender", None)
    with pytest.raises(ValueError, match="has no reason"):
        blocker(rb.STALE_GRAPH_PROJECTION, "tender", None, reason="any text")
    with pytest.raises(ValueError, match="has no reason"):
        # A category with several causes must say which.
        blocker(rb.STALE_GRAPH_PROJECTION, "tender", None)
    with pytest.raises(ValueError, match="unknown decision kind"):
        _entry_blocker(decision_kind="uploaded")


def test_a_person_is_named_only_for_a_persons_decision():
    with pytest.raises(ValueError, match="person's decision"):
        _entry_blocker(decision_kind=None)
    with pytest.raises(ValueError, match="person's decision"):
        _entry_blocker(decision_kind=rb.ANALYSED)


def test_facts_are_stored_in_one_form():
    stored = _entry_blocker()
    # Ids and dates sorted, as text: two generates that read the same rows
    # in another order store, and hash, the same.
    assert stored["facts"] == {
        "evidence_item_ids": [str(uuid.UUID(int=4)), str(uuid.UUID(int=5))],
        "expired_on": ["2026-03-03"],
        "status": "fully_compliant",
    }
    assert stored["decided_by"] == str(_PERSON)
    assert stored["decided_at"] == "2026-12-03T08:35:00+00:00"
    assert stored["target_id"] == str(uuid.UUID(int=2))


def test_a_blocker_stored_before_pr_55_is_recognised():
    old = {"category": "stale_graph_projection", "target_type": "tender", "target_id": None}
    assert rb.is_stored_wording({**old, "message": "Graph projection is stale."})
    assert not rb.is_stored_wording(_BLOCKERS[0])
