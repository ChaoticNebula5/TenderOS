"""An organization's name, as a person gives it at sign-up: trimmed, 1 to
MAX_ORGANIZATION_NAME_LENGTH characters, no control character.

The same rule as a display name's (core/display_name.py), and the same limit:
both are one line of plain text on the same screens. The database holds no
rule for it, so a name from before this one can be blank or longer, and is
left as it is.
"""

from tenderos_backend.core.display_name import is_control_character

MAX_ORGANIZATION_NAME_LENGTH = 80


class InvalidOrganizationNameError(ValueError):
    """The name breaks the rule; the message says which part."""


def normalize_organization_name(raw: str) -> str:
    """The trimmed name, or InvalidOrganizationNameError."""
    name = raw.strip()
    if not name:
        raise InvalidOrganizationNameError("An organisation name cannot be blank.")
    if len(name) > MAX_ORGANIZATION_NAME_LENGTH:
        raise InvalidOrganizationNameError(
            f"An organisation name can be at most {MAX_ORGANIZATION_NAME_LENGTH} characters."
        )
    if any(is_control_character(character) for character in name):
        raise InvalidOrganizationNameError(
            "An organisation name cannot contain a tab, a line break or another control character."
        )
    return name
