"""Hiding contact details in a resume's text (PR 53, decision 0149).

Resume text quoted as evidence is every member's: experience is how a
reviewer checks a claim about staff. Contact details are not. For a role
without view_personal_details they are replaced with a marker:

- the linked employee's stored email, matched exactly, whatever the case;
- any email address, and any Indian phone number, found by pattern.

A stored professional location is NOT masked (user, 2026-12-04): it is a
city, and experience is full of cities ("Pune ring road"). Of 2,498 resume
chunks in the development data, 6 name a stored location and 4 of those are
other people's resumes, as places they worked.

A phone number is found in two steps. A loose pattern finds digits grouped
the way phone numbers are written; then the digits are counted. An Indian
national number has 10; a mobile starts 6 to 9; a landline is taken only
when the text marks it as a number to dial (+91, a leading 0, or an area
code in brackets). Counting is what keeps year ranges ("2019 - 2023"), dates
and amounts out: over the same 2,498 chunks it finds nothing.

Pure text: no database, no role. The caller decides whose text is masked.
"""

import re

MARKER = "[contact hidden]"

EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")

_SEP = r"[ .\-]?"
# +91, 91 or (+91), optionally followed by (0) or 0; or a single trunk 0.
_COUNTRY = r"(?:\(\+?91\)|\+91|91)"
_PREFIX = rf"(?:(?P<country>{_COUNTRY}){_SEP}(?:\(0\){_SEP}|0)?|(?P<trunk>0))?"
_MOBILE = (
    rf"[6-9]\d{{4}}{_SEP}\d{{5}}"
    rf"|[6-9]\d{{2}}{_SEP}\d{{3}}{_SEP}\d{{4}}"
    rf"|[6-9]\d{{3}}{_SEP}\d{{3}}{_SEP}\d{{3}}"
)
# An area code of 2 to 4 digits, in brackets or not, then the subscriber
# number in one or two groups.
_LANDLINE = rf"(?P<std>\(0?\d{{2,4}}\)|\d{{2,4}}){_SEP}\d{{3,4}}{_SEP}\d{{3,4}}"
PHONE = re.compile(
    rf"(?<![A-Za-z0-9]){_PREFIX}"
    rf"(?:(?P<mobile>{_MOBILE})|(?P<landline>{_LANDLINE}))"
    rf"(?![A-Za-z0-9])"
)
_MONEY_BEFORE = re.compile(r"(?:rs\.?|inr|usd|₹|\$)\s*$", re.IGNORECASE)
_DECIMAL_AFTER = re.compile(r"[.,]\d")
_NUMBER_BEFORE = re.compile(r"\d[.,/]$")


def _is_phone(match: re.Match[str], text: str) -> bool:
    """Whether a digit run grouped like a phone number is one."""
    # An amount (Rs 9876543210, 9876543210.50) or the tail of a longer
    # number or date is not a number to dial.
    if _MONEY_BEFORE.search(text[max(0, match.start() - 5) : match.start()]):
        return False
    if _DECIMAL_AFTER.match(text[match.end() : match.end() + 2]):
        return False
    if _NUMBER_BEFORE.search(text[max(0, match.start() - 2) : match.start()]):
        return False
    if match.group("mobile") is not None:
        return True
    prefixed = match.group("country") is not None or match.group("trunk") is not None
    national = re.sub(r"\D", "", match.group("landline"))
    marked = prefixed or match.group("std").startswith("(")
    if national.startswith("0"):
        if prefixed:
            return False  # a second trunk 0 is not a number
        marked = True
        national = national[1:]
    return marked and len(national) == 10


def phone_spans(text: str) -> list[tuple[int, int]]:
    return [m.span() for m in PHONE.finditer(text) if _is_phone(m, text)]


def email_spans(text: str) -> list[tuple[int, int]]:
    return [m.span() for m in EMAIL.finditer(text)]


def stored_spans(text: str, stored_emails: list[str]) -> list[tuple[int, int]]:
    """Every place a stored email appears as written, whatever the case. Not
    left to the pattern: a stored value is hidden even where the pattern
    would not call it an address."""
    spans: list[tuple[int, int]] = []
    for value in stored_emails:
        value = value.strip()
        if value:
            spans.extend(m.span() for m in re.finditer(re.escape(value), text, re.IGNORECASE))
    return spans


def mask_contact_details(text: str, stored_emails: list[str]) -> tuple[str, bool]:
    """The text with each contact detail replaced by MARKER, and whether
    anything was replaced. Finds that touch or overlap become one marker."""
    spans = sorted(stored_spans(text, stored_emails) + email_spans(text) + phone_spans(text))
    if not spans:
        return text, False
    merged: list[tuple[int, int]] = []
    for start, end in spans:
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    out: list[str] = []
    at = 0
    for start, end in merged:
        out.append(text[at:start])
        out.append(MARKER)
        at = end
    out.append(text[at:])
    return "".join(out), True
