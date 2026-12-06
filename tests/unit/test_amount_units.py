"""PR 57: a sheet's total multiplied out to rupees
(domain/amount_units.total_in_rupees), the only place money is multiplied.

Exact, in Decimal, for a total of any size: a float would change the digits,
and Decimal's own default precision (28 digits) would round a long total
without saying so. The answer is None whenever a figure cannot honestly be
given.
"""

from decimal import Decimal

import pytest
from tenderos_api.schemas.money import plain_digits
from tenderos_backend.db.models.document import AMOUNT_UNITS
from tenderos_backend.domain.amount_units import RUPEE_CURRENCY, RUPEES_PER_UNIT, total_in_rupees


def test_the_factors_name_exactly_the_units_the_database_allows():
    assert set(RUPEES_PER_UNIT) == set(AMOUNT_UNITS)
    # Written out: a lakh is a hundred thousand, a crore ten million.
    assert RUPEES_PER_UNIT == {"rupees": 1, "lakhs": 100_000, "crores": 10_000_000}
    assert RUPEE_CURRENCY == "INR"


@pytest.mark.parametrize(
    ("total", "unit", "rupees"),
    [
        ("44820", "rupees", "44820"),
        ("44820", "lakhs", "4482000000"),
        ("44820", "crores", "448200000000"),
        ("12.345", "rupees", "12.345"),
        ("12.345", "lakhs", "1234500.000"),
        ("12.345", "crores", "123450000.000"),
        ("0.1", "lakhs", "10000.0"),
        ("0", "crores", "0"),
    ],
)
def test_each_unit_multiplies_exactly(total, unit, rupees):
    answer = total_in_rupees(Decimal(total), "INR", unit)
    assert answer == Decimal(rupees)
    assert plain_digits(answer) == rupees, "served as plain digits, never an exponent"


def test_a_total_too_long_for_a_float_or_for_the_default_precision_keeps_every_digit():
    # 40 significant digits: a float holds about 16, Decimal's default
    # context 28. Multiplying by ten million only adds seven zeros.
    total = Decimal("1234567890123456789012345678901234567.891")
    assert len(total.as_tuple().digits) == 40
    assert total_in_rupees(total, "INR", "crores") == Decimal(
        "12345678901234567890123456789012345678910000.000"
    )
    assert plain_digits(total_in_rupees(total, "INR", "lakhs")) == (
        "123456789012345678901234567890123456789100.000"
    )
    # What a float would have given is not this.
    assert Decimal(float(total) * 10_000_000) != total_in_rupees(total, "INR", "crores")


@pytest.mark.parametrize(
    ("total", "currency", "unit"),
    [
        (None, "INR", "lakhs"),  # no total on the sheet
        (Decimal("100"), "INR", None),  # nobody has set the unit
        (Decimal("100"), None, "lakhs"),  # the sheet has no one currency
        (Decimal("100"), "USD", "lakhs"),  # not rupees
        (Decimal("100"), "inr", "lakhs"),  # not as the estimate's currency is written
        (Decimal("100"), "INR", "thousands"),  # a unit this code does not know
        (Decimal("NaN"), "INR", "lakhs"),
        (Decimal("Infinity"), "INR", "rupees"),
    ],
)
def test_no_figure_is_given_when_one_cannot_be(total, currency, unit):
    assert total_in_rupees(total, currency, unit) is None
