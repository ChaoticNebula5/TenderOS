"""requirement_service._text_changed (plan item 127, user decision
2026-11-29, Q3 changed after the review): what counts as a change of a
requirement's text, for reopening its compliance decision and resetting its
verdict.

NFKC, casefold, curly quotes read as straight ones, whitespace collapsed,
and one full stop at the very end removed; every other character counts,
punctuation included. Pure function, no database.
"""

import pytest
from tenderos_backend.domain.services.requirement_service import _text_changed

BASE = 'The bidder shall have a turnover ≥ 50% of the bid value, "audited".'


@pytest.mark.parametrize(
    "after",
    [
        pytest.param(
            'The bidder shall have a turnover ≤ 50% of the bid value, "audited".',
            id="greater-or-equal-to-less-or-equal",
        ),
        pytest.param(
            'The bidder shall have a turnover < 50% of the bid value, "audited".',
            id="greater-or-equal-to-less-than",
        ),
        pytest.param(
            'The bidder shall have a turnover ≥ 50 of the bid value, "audited".',
            id="percent-removed",
        ),
        pytest.param(
            'The bidder shall have a turnover ≥ 50% of the bid value, "audited" in USD $.',
            id="currency-sign-added",
        ),
        pytest.param(
            'The bidder may have a turnover ≥ 50% of the bid value, "audited".',
            id="shall-to-may",
        ),
        pytest.param(
            'The bidder shall have a turnover ≥ 50% of the bid valeu, "audited".',
            id="a-typo",
        ),
        pytest.param(
            'The bidder shall have ≥ 50% a turnover of the bid value, "audited".',
            id="word-order",
        ),
        pytest.param(
            'The bidder shall have a turnover ≥ 50% of the bid value "audited".',
            id="a-comma-removed",
        ),
        pytest.param(
            "The bidder shall have a turnover ≥ 50% of the bid value, 'audited'.",
            id="double-quotes-to-single",
        ),
    ],
)
def test_a_change_of_what_the_requirement_says_counts(after):
    assert _text_changed(BASE, after) is True


def test_less_than_to_greater_than_counts():
    assert _text_changed("Delivery in < 30 days.", "Delivery in > 30 days.") is True


def test_a_decimal_point_removed_counts():
    assert _text_changed("A margin of 2.5 points.", "A margin of 25 points.") is True


def test_a_thousands_separator_swapped_for_a_decimal_point_counts():
    assert _text_changed("A turnover of 2,500 lakh.", "A turnover of 2.500 lakh.") is True


def test_an_indian_grouping_moved_counts():
    assert _text_changed("A deposit of 1,00,000.", "A deposit of 10,00,000.") is True


def test_a_decimal_point_replaced_by_a_space_counts():
    assert _text_changed("Clause 4.2 applies.", "Clause 4 2 applies.") is True


def test_a_colon_added_counts():
    """It can turn the sentence into a heading for the list that follows."""
    assert _text_changed("The bidder shall submit", "The bidder shall submit:") is True


def test_a_question_mark_to_a_full_stop_counts():
    assert _text_changed("Is a site visit required?", "Is a site visit required.") is True


def test_a_comma_added_counts():
    assert _text_changed("Items A B and C.", "Items A, B and C.") is True


def test_a_comma_removed_between_words_counts():
    assert _text_changed("Items A, B and C.", "Items A B and C.") is True


def test_a_full_stop_at_the_very_end_removed_does_not_count():
    assert _text_changed("See Clause 4.", "See Clause 4") is False


def test_a_full_stop_at_the_very_end_added_does_not_count():
    assert _text_changed("See Clause 4", "See Clause 4.") is False


def test_a_curly_apostrophe_against_a_straight_one_does_not_count():
    assert _text_changed("The bidder’s turnover.", "The bidder's turnover.") is False


@pytest.mark.parametrize(
    "after",
    [
        pytest.param(
            'The bidder shall have a turnover ≥ 50% of the bid value, "audited"',
            id="a-full-stop-removed",
        ),
        pytest.param(
            "The bidder shall have a turnover ≥ 50% of the bid value, “audited”.",
            id="straight-quotes-to-curly",
        ),
        pytest.param(
            'THE BIDDER SHALL HAVE A TURNOVER ≥ 50% OF THE BID VALUE, "AUDITED".',
            id="capitals",
        ),
        pytest.param(
            'The  bidder shall have a turnover ≥ 50%\nof the bid   value, "audited". ',
            id="extra-spaces-and-a-line-break",
        ),
        pytest.param(
            'The bidder shall have a turnover ≥ 50％ of the bid value， "audited"．',
            id="full-width-marks-nfkc",
        ),
        pytest.param(BASE, id="the-same-text"),
    ],
)
def test_spacing_capitals_curly_quotes_or_a_final_full_stop_alone_do_not_count(after):
    assert _text_changed(BASE, after) is False
