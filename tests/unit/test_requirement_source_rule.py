"""PR 57: the rule for a requirement's source mark, over every case.

domain/requirement_source.settle decides what an automatic writer may do to
a requirement's mark. It is pure, so every combination of its three inputs
can be listed: 4 stored values (not marked, or one of the three reasons), 8
sets of causes holding now, 4 values of the cause the writer's own event
began. 128 cases, each held against five properties, and then the two
orders of the two-cause case the rule exists for.

In PR 57 only one cause can be read from the database (not_a_source), so
this is where the two-cause rule is proved; the same cases through the real
writers are PR 57b's first test.
"""

from itertools import combinations, product

import pytest
from tenderos_backend.core.document_kinds import DOCUMENT_KINDS, REQUIREMENT_SOURCES
from tenderos_backend.domain.requirement_source import (
    NOT_A_SOURCE,
    REPLACED,
    SOURCE_MARK_REASONS,
    TEXT_GONE,
    causes_holding,
    settle,
)

_STORED = (None, *SOURCE_MARK_REASONS)
_BEGAN = (None, *SOURCE_MARK_REASONS)
# Every subset of the reasons, each in the reasons' own order, as
# causes_holding returns them.
_HOLDING = tuple(
    tuple(reason for reason in SOURCE_MARK_REASONS if reason in chosen)
    for size in range(len(SOURCE_MARK_REASONS) + 1)
    for chosen in combinations(SOURCE_MARK_REASONS, size)
)
_CASES = tuple(product(_STORED, _HOLDING, _BEGAN))


def test_the_cases_are_all_128():
    assert SOURCE_MARK_REASONS == (REPLACED, NOT_A_SOURCE, TEXT_GONE), "widest cause first"
    assert (len(_STORED), len(_HOLDING), len(_BEGAN)) == (4, 8, 4)
    assert len(set(_CASES)) == 128


@pytest.mark.parametrize(("stored", "holding", "began"), _CASES)
def test_every_case_keeps_the_five_properties(stored, holding, began):
    answer = settle(stored, holding, began)

    # 1. The answer is no mark, or a cause that holds now. Never a reason
    #    that is not true of the source.
    assert answer is None or answer in holding

    # 2. A stored cause that still holds is kept exactly as it is, whatever
    #    began or ended beside it.
    if stored is not None and stored in holding:
        assert answer == stored

    # 3. A marked requirement stays marked while any cause holds. This is
    #    the property a clear-on-my-own-event writer breaks.
    if stored is not None and holding:
        assert answer is not None

    # 4. A requirement that is not marked is never marked when nothing
    #    began: a person's confirm is not undone by a writer passing by.
    if stored is None and began is None:
        assert answer is None

    # 5. Nothing holding means no mark.
    if not holding:
        assert answer is None


@pytest.mark.parametrize(("stored", "holding", "began"), _CASES)
def test_a_requirement_not_marked_is_marked_only_by_a_cause_that_began_and_holds(
    stored, holding, began
):
    if stored is not None:
        return
    expected = began if began is not None and began in holding else None
    assert settle(stored, holding, began) == expected


@pytest.mark.parametrize("holding", [h for h in _HOLDING if len(h) > 1])
def test_when_the_stored_cause_ends_the_mark_takes_the_widest_cause_still_holding(holding):
    for ended in SOURCE_MARK_REASONS:
        if ended in holding:
            continue
        assert settle(ended, holding, None) == holding[0]


def _source(*, kind: str = "rfp", superseded: bool = False, retired: bool = False):
    return causes_holding(kind, superseded=superseded, retired=retired)


def test_text_gone_then_a_kind_change_away_and_back_keeps_text_gone():
    """Case (a). The chunk is retired, then the document is given a kind that
    is not read, then the kind is set back. The stored cause (text_gone)
    holds throughout, so nothing an automatic writer does moves the mark."""
    mark = settle(None, _source(retired=True), TEXT_GONE)
    assert mark == TEXT_GONE

    away = _source(kind="bidder_document", retired=True)
    assert away == (NOT_A_SOURCE, TEXT_GONE)
    mark = settle(mark, away, NOT_A_SOURCE)
    assert mark == TEXT_GONE, "its own cause still holds: kept, not renamed"

    mark = settle(mark, _source(retired=True), None)
    assert mark == TEXT_GONE, "the kind coming back clears nothing: the text is still gone"


def test_a_kind_change_away_then_text_gone_then_back_leaves_the_mark_as_text_gone():
    """Case (b), the order that a writer clearing on its own event gets
    wrong. Re-kinded away (marked not_a_source), then the chunk is retired,
    then the kind is set back: not_a_source has ended, text_gone holds, so
    the mark stays and now reads text_gone. Only the text coming back, with
    nothing else holding, clears it."""
    mark = settle(None, _source(kind="bidder_document"), NOT_A_SOURCE)
    assert mark == NOT_A_SOURCE

    mark = settle(mark, _source(kind="bidder_document", retired=True), TEXT_GONE)
    assert mark == NOT_A_SOURCE, "already marked: a second cause adds no second mark"

    mark = settle(mark, _source(retired=True), None)
    assert mark == TEXT_GONE, "the kind is back, but the text is still gone: the mark stays"

    mark = settle(mark, _source(), None)
    assert mark is None, "the text is back and nothing else holds"


def test_a_persons_clear_is_kept_until_a_cause_begins():
    """A person confirms a requirement on a workbook: cleared, though
    not_a_source still holds. A writer that began nothing leaves it clear. A
    cause that begins later marks it again, and when that one ends the older
    cause still holds, so the mark stays (the conservative consequence: the
    earlier confirm is not remembered per cause)."""
    workbook = _source(kind="pricing_workbook")
    assert settle(None, workbook, None) is None, "nothing began: the confirm stands"

    replaced = _source(kind="pricing_workbook", superseded=True)
    mark = settle(None, replaced, REPLACED)
    assert mark == REPLACED

    mark = settle(mark, workbook, None)
    assert mark == NOT_A_SOURCE, "replaced has ended; not_a_source holds, so it stays marked"


def test_causes_holding_reads_the_kind_from_the_positive_list():
    for kind in REQUIREMENT_SOURCES:
        assert causes_holding(kind, superseded=False, retired=False) == ()
    for kind in DOCUMENT_KINDS - REQUIREMENT_SOURCES:
        assert causes_holding(kind, superseded=False, retired=False) == (NOT_A_SOURCE,)
    # A kind the code does not know is not read, so it is not a source.
    assert causes_holding("site_photographs", superseded=False, retired=False) == (NOT_A_SOURCE,)
    assert causes_holding("resume", superseded=True, retired=True) == SOURCE_MARK_REASONS
