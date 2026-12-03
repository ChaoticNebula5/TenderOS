"""An amount of money in a response: a JSON string of its decimal digits,
never a float (PR 50, decision 0146).

A bid's estimated value (TenderResponse) and a pricing sheet's total
(PricingDocumentResponse) are Decimal from the database column to the
response; a float would change their digits (0.1 + 0.2 is
0.30000000000000004 in binary). client.ts types them as string.

The string is written with format(value, "f"), never str(value): str
switches to an exponent for a large or tiny Decimal (str(Decimal("1E+16"))
is "1E+16", str(Decimal("0.0000001")) is "1E-7"), and the contract is plain
digits. A pricing sheet's total has no fixed scale, so it can reach either.
"""

from decimal import Decimal
from typing import Annotated

from pydantic import PlainSerializer


def plain_digits(value: Decimal) -> str:
    return format(value, "f")


Money = Annotated[Decimal, PlainSerializer(plain_digits, return_type=str, when_used="json")]
