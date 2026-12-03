"""core/ist.py and core/bid_facts.py (PR 50, item 66's B4, decision 0146):
IST, and the three bid facts as a client sends them.

The route tests (tests/route/test_bid_facts_routes.py) check the same rules
through the API; these pin each rule's edges where they are written.
"""

from datetime import UTC, date, datetime

import pytest
from tenderos_backend.core.bid_facts import (
    normalize_tender_number,
    parse_due,
    parse_estimated_value,
)
from tenderos_backend.core.ist import IST, end_of_day_ist, ist_date, to_ist

# --- IST ---------------------------------------------------------------


@pytest.mark.parametrize("day", [date(1990, 1, 1), date(2027, 3, 31), date(2027, 7, 15)])
def test_ist_is_the_offset_asia_kolkata_has(day):
    zoneinfo = pytest.importorskip("zoneinfo")
    try:
        kolkata = zoneinfo.ZoneInfo("Asia/Kolkata")
    except zoneinfo.ZoneInfoNotFoundError:
        pytest.skip("no time-zone database on this machine")
    noon = datetime.combine(day, datetime.min.time()).replace(hour=12)
    assert noon.replace(tzinfo=IST).utcoffset() == noon.replace(tzinfo=kolkata).utcoffset()


def test_the_ist_date_of_an_early_morning_due_is_not_its_utc_date():
    due = datetime(2027, 4, 1, 2, 0, tzinfo=IST)
    assert due.astimezone(UTC).date() == date(2027, 3, 31)
    assert ist_date(due) == date(2027, 4, 1)
    assert to_ist(datetime(2027, 3, 31, 20, 30, tzinfo=UTC)) == due


def test_end_of_day_ist_is_the_last_second_of_that_ist_day():
    end = end_of_day_ist(date(2027, 3, 31))
    assert end.isoformat() == "2027-03-31T23:59:59+05:30"
    assert end.astimezone(UTC) == datetime(2027, 3, 31, 18, 29, 59, tzinfo=UTC)


def test_a_naive_datetime_has_no_ist_date():
    with pytest.raises(ValueError):
        ist_date(datetime(2027, 3, 31, 15, 0))


# --- The due time ------------------------------------------------------


def test_a_date_alone_is_due_at_the_end_of_that_ist_day_with_no_time_set():
    due = parse_due("2027-03-31")
    assert due.at == end_of_day_ist(date(2027, 3, 31))
    assert due.time_set is False


@pytest.mark.parametrize(
    "raw",
    ["2027-03-31T15:00:00+05:30", "2027-03-31T09:30:00Z", "2027-03-31T09:30+00:00"],
)
def test_a_date_and_time_with_an_offset_is_that_instant_with_its_time_set(raw):
    due = parse_due(raw)
    assert due.at == datetime(2027, 3, 31, 15, 0, tzinfo=IST)
    assert due.time_set is True


@pytest.mark.parametrize("raw", ["2027-03-31T15:00:00", "2027-03-31T15:00"])
def test_a_date_and_time_without_an_offset_is_refused(raw):
    with pytest.raises(ValueError, match="offset"):
        parse_due(raw)


@pytest.mark.parametrize(
    "raw", ["2027-02-30", "31/03/2027", "20270331", "2027-03-31 15:00:00+05:30", "", 20270331, None]
)
def test_anything_else_is_not_a_due(raw):
    with pytest.raises(ValueError):
        parse_due(raw)


# --- The estimated value -----------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("1500000.00", "1500000.00"),
        ("1500000", "1500000.00"),
        ("1500000.5", "1500000.50"),
        ("0.5", "0.50"),
        ("99999999999999.99", "99999999999999.99"),
        (1500000, "1500000.00"),
        (0, "0.00"),
    ],
)
def test_an_estimate_is_digits_held_at_exactly_two_places(raw, expected):
    # str, not ==: Decimal("1500000") == Decimal("1500000.00"), but the two
    # are written differently, and the create response writes the parsed one.
    assert str(parse_estimated_value(raw)) == expected


@pytest.mark.parametrize(
    "raw",
    [
        1500000.5,  # a JSON number with a fraction: a float already
        0.1,
        "1e3",  # Decimal would read it and echo "1E+3"
        "1500000.005",  # a third place: refused, never rounded
        "-1",
        "+1",
        "15,00,000",
        " 1500000",
        "NaN",
        "Infinity",
        "",
        "100000000000000",  # fifteen digits
        10**14,
        -1,
        True,
        None,
    ],
)
def test_anything_else_is_not_an_estimate(raw):
    with pytest.raises(ValueError):
        parse_estimated_value(raw)


# --- The tender number -------------------------------------------------


def test_a_tender_number_is_trimmed():
    assert normalize_tender_number("  GEM/2027/B/1234567 \n") == "GEM/2027/B/1234567"


@pytest.mark.parametrize("raw", ["", "   ", "A" * 101, "GEM/2027\tB", "GEM\n2027", "GEM 2027"])
def test_a_blank_long_or_multi_line_tender_number_is_refused(raw):
    with pytest.raises(ValueError):
        normalize_tender_number(raw)


def test_a_tender_number_of_a_hundred_characters_is_kept():
    assert normalize_tender_number("A" * 100) == "A" * 100
