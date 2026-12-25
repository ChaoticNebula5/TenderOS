"""The rule for a new password: 15 to 128 characters, and nothing else.

Length is what makes a password hard to guess, so there is no demand for a
digit, a capital or a symbol, and nothing is trimmed: a space is a character
of the password like any other. The maximum keeps one request from asking
argon2 to hash a very large body.

Characters are code points, as Python's len counts them; the web app's form
counts the same way (apps/web/src/signin/passwordRule.ts).

It is for NEW passwords only. Signing in never checks it, so an account made
before the rule keeps its password, whatever its length.

The answer to a refused password must not repeat it. The route calls this and
answers in its own words (routes/auth.py), and the messages here give a
length, never the password. The api's answer to a request that breaks its
schema leaves out what was sent, too (tenderos_api/errors.py).
"""

MIN_NEW_PASSWORD_LENGTH = 15
MAX_NEW_PASSWORD_LENGTH = 128


class InvalidNewPasswordError(ValueError):
    """The password breaks the rule; the message says which part."""


def check_new_password(password: str) -> None:
    if len(password) < MIN_NEW_PASSWORD_LENGTH:
        raise InvalidNewPasswordError(
            f"A password needs at least {MIN_NEW_PASSWORD_LENGTH} characters."
        )
    if len(password) > MAX_NEW_PASSWORD_LENGTH:
        raise InvalidNewPasswordError(
            f"A password can be at most {MAX_NEW_PASSWORD_LENGTH} characters."
        )
