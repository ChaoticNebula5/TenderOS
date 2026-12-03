"""India Standard Time: the one time zone a bid's due time is shown in
(PR 50, item 66's B4, decision 0146).

A due time is stored as an instant (tenders.submission_due_at, timestamptz)
and read back in IST. Anything judged on "the due date" (the graph's
expired-certification check) uses the due time's IST calendar date, never
its UTC date: a bid due at 02:00 IST on 1 April is due on 1 April, although
it is still 31 March in UTC.

IST is a fixed +05:30 offset. India has kept no daylight saving since 1945,
so a fixed offset is exact and needs no time-zone database (Windows has none
unless the tzdata package is installed); tests/unit/test_bid_facts.py pins it
against Asia/Kolkata.
"""

from datetime import date, datetime, time, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30), "IST")

# A date given without a time is due at the last second of that day in IST
# (due_time_set false), so a screen never counts down to an invented hour.
END_OF_DAY = time(23, 59, 59)


def end_of_day_ist(day: date) -> datetime:
    return datetime.combine(day, END_OF_DAY, tzinfo=IST)


def to_ist(instant: datetime) -> datetime:
    """The same instant written in IST. A naive datetime is refused: it
    names no instant."""
    if instant.tzinfo is None:
        raise ValueError("a naive datetime names no instant")
    return instant.astimezone(IST)


def ist_date(instant: datetime) -> date:
    """The IST calendar date of an instant."""
    return to_ist(instant).date()
