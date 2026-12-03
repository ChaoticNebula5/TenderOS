"""A bid's facts as a client sends them: the tender number, the estimated
value and the due time (PR 50, item 66's B4, decision 0146).

Each rule is a plain function that returns the stored value or raises
ValueError with a message for the person; the request schemas
(tenderos_api/schemas/tenders.py) wrap them, so a broken rule answers 422.

- Tender number: trimmed, 1 to MAX_TENDER_NUMBER_LENGTH characters, no
  control character (the display-name rule's, core/display_name.py). Not
  unique: a re-tender can carry the same number. Migration 054's
  ck_tender_number_trimmed holds the part the database can check.
- Estimated value: INR, rupees and paise, numeric(16,2). Sent as a JSON
  string of digits with at most two decimal places, or a JSON integer. A
  JSON number with a fraction is refused: it has been a binary float since
  the body was parsed, so its digits may already have changed. So is an
  exponent ("1e3", which Decimal reads and would echo back as "1E+3"), a
  third decimal place (refused, never rounded), a sign, a comma, NaN and
  Infinity.
- Due time: either an ISO 8601 date and time with an offset (stored as that
  instant, due_time_set true), or a date alone (stored as the end of that
  day in IST, due_time_set false). A date and time without an offset is
  refused: it names no instant, and guessing IST would be a silent choice
  the client never made.
"""

import re
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal

from tenderos_backend.core.display_name import is_control_character
from tenderos_backend.core.ist import end_of_day_ist

MAX_TENDER_NUMBER_LENGTH = 100

# numeric(16,2): fourteen digits before the point.
ESTIMATED_VALUE_PATTERN = r"^[0-9]{1,14}(\.[0-9]{1,2})?$"
_ESTIMATED_VALUE = re.compile(ESTIMATED_VALUE_PATTERN)
MAX_ESTIMATED_VALUE_INTEGER = 10**14 - 1
# Every estimate is held at exactly two places from the moment it is parsed,
# so the create response (written from the value in memory), a PATCH response
# and a later read (both from the numeric(16,2) column) write the same
# string. Exact: the pattern allows at most two places and sixteen digits,
# well inside Decimal's default precision of 28.
_PAISE = Decimal("0.01")

_DATE_ALONE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
_DATE_AND_TIME = re.compile(
    r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?"
    r"(?P<offset>Z|[+-][0-9]{2}:[0-9]{2})?$"
)


def normalize_tender_number(raw: str) -> str:
    number = raw.strip()
    if not number:
        raise ValueError("A tender number cannot be blank; send null to clear it.")
    if len(number) > MAX_TENDER_NUMBER_LENGTH:
        raise ValueError(f"A tender number can be at most {MAX_TENDER_NUMBER_LENGTH} characters.")
    if any(is_control_character(character) for character in number):
        raise ValueError(
            "A tender number cannot contain a tab, a line break or another control character."
        )
    return number


def parse_estimated_value(raw: object) -> Decimal:
    # bool is an int to Python; true is not an amount.
    if isinstance(raw, bool):
        raise ValueError("The estimated value must be an amount in rupees.")
    if isinstance(raw, int):
        if not 0 <= raw <= MAX_ESTIMATED_VALUE_INTEGER:
            raise ValueError("The estimated value must be between 0 and 99999999999999.99.")
        return Decimal(raw).quantize(_PAISE)
    if isinstance(raw, float):
        raise ValueError('Send the estimated value as a string, for example "1500000.00".')
    if isinstance(raw, str) and _ESTIMATED_VALUE.fullmatch(raw):
        return Decimal(raw).quantize(_PAISE)
    raise ValueError(
        "The estimated value must be digits with at most two decimal places, "
        'for example "1500000.00", with no sign, comma or exponent.'
    )


@dataclass(frozen=True)
class Due:
    """A due time as stored: the instant and whether a person gave its time."""

    at: datetime
    time_set: bool


def parse_due(raw: object) -> Due:
    if not isinstance(raw, str):
        raise ValueError('The due time must be a string, for example "2027-03-31T15:00:00+05:30".')
    if _DATE_ALONE.fullmatch(raw):
        try:
            day = date.fromisoformat(raw)
        except ValueError:
            raise ValueError(f"{raw!r} is not a calendar date.") from None
        return Due(at=end_of_day_ist(day), time_set=False)
    match = _DATE_AND_TIME.fullmatch(raw)
    if match is None:
        raise ValueError(
            'The due time must be a date ("2027-03-31") or a date and time with an offset '
            '("2027-03-31T15:00:00+05:30").'
        )
    if match.group("offset") is None:
        raise ValueError(
            "A due time needs its offset, for example 2027-03-31T15:00:00+05:30 for IST."
        )
    try:
        instant = datetime.fromisoformat(raw)
    except ValueError:
        raise ValueError(f"{raw!r} is not a valid date and time.") from None
    return Due(at=instant, time_set=True)
