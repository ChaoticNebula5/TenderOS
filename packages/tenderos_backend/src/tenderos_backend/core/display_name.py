"""A person's display name: the one rule, used by registration and by
PATCH /auth/me (PR 48, decision 0144).

A name is shown in the header, the members list and the audit log, and from
B2b wherever a screen names who did something, so it is always there (never
an email in its place) and it is one line of plain text:

- surrounding whitespace is trimmed (str.strip: spaces, tabs, newlines and
  the Unicode separators);
- what is left is 1 to MAX_DISPLAY_NAME_LENGTH characters (code points, as
  Postgres's char_length counts them);
- it holds no control character: Unicode category Cc (tab, newline, NUL and
  the rest of C0 and C1), plus U+2028 LINE SEPARATOR and U+2029 PARAGRAPH
  SEPARATOR, which break a line just as a newline does.

Nothing wider. Format characters (category Cf) stay allowed: ZERO WIDTH
NON-JOINER (U+200C) and ZERO WIDTH JOINER (U+200D) occur inside ordinary
names written in Devanagari, Malayalam and other Indian scripts.

The database holds the part it can check (migration 052's
ck_user_display_name: trimmed of spaces, 1 to 80 characters); this module is
the full rule.
"""

import unicodedata

MAX_DISPLAY_NAME_LENGTH = 80

_LINE_BREAKING_SEPARATORS = frozenset({"\u2028", "\u2029"})


class InvalidDisplayNameError(ValueError):
    """The name breaks the rule; the message says which part."""


def is_control_character(character: str) -> bool:
    """Unicode category Cc, or a line or paragraph separator (both break a
    line). Shared with the tender-number rule (core/bid_facts.py)."""
    return unicodedata.category(character) == "Cc" or character in _LINE_BREAKING_SEPARATORS


def normalize_display_name(raw: str) -> str:
    """The trimmed name, or InvalidDisplayNameError."""
    name = raw.strip()
    if not name:
        raise InvalidDisplayNameError("A display name cannot be blank.")
    if len(name) > MAX_DISPLAY_NAME_LENGTH:
        raise InvalidDisplayNameError(
            f"A display name can be at most {MAX_DISPLAY_NAME_LENGTH} characters."
        )
    if any(is_control_character(character) for character in name):
        raise InvalidDisplayNameError(
            "A display name cannot contain a tab, a line break or another control character."
        )
    return name
