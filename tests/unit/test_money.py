"""Money on the wire (PR 50, decision 0146): a response writes an amount as
plain decimal digits, never an exponent and never a float.

str(Decimal) switches to scientific notation for a large or tiny value; a
pricing sheet's total has no fixed scale, so either can reach a response.
"""

from decimal import Decimal

import pytest
from pydantic import BaseModel
from tenderos_api.schemas.money import Money


class _Amount(BaseModel):
    amount: Money | None = None


@pytest.mark.parametrize(
    ("value", "written"),
    [
        (Decimal("1E+16"), "10000000000000000"),
        (Decimal("1.5E+3"), "1500"),
        (Decimal("1E-7"), "0.0000001"),
        (Decimal("0.00000012"), "0.00000012"),
        (Decimal("44820"), "44820"),
        (Decimal("12.345"), "12.345"),
        (Decimal("1500000.50"), "1500000.50"),
        (Decimal("0.00"), "0.00"),
    ],
)
def test_an_amount_is_written_as_plain_digits(value, written):
    assert _Amount(amount=value).model_dump(mode="json") == {"amount": written}
    assert _Amount(amount=value).model_dump_json() == f'{{"amount":"{written}"}}'


def test_no_amount_is_null():
    assert _Amount().model_dump(mode="json") == {"amount": None}


def test_in_python_an_amount_stays_a_decimal():
    # when_used="json": only the wire is a string.
    assert _Amount(amount=Decimal("1E+16")).model_dump() == {"amount": Decimal("1E+16")}
