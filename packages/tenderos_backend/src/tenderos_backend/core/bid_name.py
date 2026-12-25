"""A bid's name and its client's name, as a person gives them: trimmed, 1 to
MAX_BID_NAME_LENGTH characters (code points), no control character.

The same rule as an organization's name (core/organization_name.py), with a
longer limit: a bid is often called by the tender's own title, which can run
to a sentence. A bid needs its name; it need not have a client, so a blank
client is no client (None).

The database holds no rule for either, so a name from before this one can be
blank or longer, and is left as it is. The request schemas
(tenderos_api/schemas/tenders.py) apply this to what is sent; the web app's
form counts the same way (apps/web/src/newbid/bidName.ts).
"""

from tenderos_backend.core.display_name import is_control_character

MAX_BID_NAME_LENGTH = 300


class InvalidBidNameError(ValueError):
    """The name breaks the rule; the message says which part."""


def normalize_bid_name(raw: str) -> str:
    """The trimmed name, or InvalidBidNameError."""
    name = raw.strip()
    if not name:
        raise InvalidBidNameError("A bid's name cannot be blank.")
    return _one_line(name, "A bid's name")


def normalize_client_name(raw: str | None) -> str | None:
    """The trimmed name, None when it is blank, or InvalidBidNameError."""
    name = (raw or "").strip()
    return _one_line(name, "A client's name") if name else None


def _one_line(name: str, whose: str) -> str:
    if len(name) > MAX_BID_NAME_LENGTH:
        raise InvalidBidNameError(f"{whose} can be up to {MAX_BID_NAME_LENGTH} characters.")
    if any(is_control_character(character) for character in name):
        raise InvalidBidNameError(
            f"{whose} cannot contain a tab, a line break or another control character."
        )
    return name
