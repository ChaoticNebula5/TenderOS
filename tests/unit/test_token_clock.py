"""decode_token allows a token's times to be a few seconds off this clock
(security.TOKEN_CLOCK_LEEWAY, 10 s), so a clock that steps back does not
refuse a token issued a moment earlier.

Each time is set 5 s off (accepted) and 20 s off (refused). Both stay more
than a clock step away from the 10 s between them, so these tests cannot
fail from the thing they test.
"""

from datetime import UTC, datetime, timedelta

import jwt
import pytest
from tenderos_backend.core.config import settings
from tenderos_backend.core.security import decode_token

_WITHIN = timedelta(seconds=5)
_BEYOND = timedelta(seconds=20)


def _token(**offsets: timedelta) -> str:
    """A signed token whose claims are this far from now. `exp` is 15
    minutes ahead unless given."""
    times = {"exp": timedelta(minutes=15), **offsets}
    now = datetime.now(UTC)
    claims = {name: now + offset for name, offset in times.items()}
    return jwt.encode({"user_id": "someone", **claims}, settings.jwt_signing_key, algorithm="HS256")


@pytest.mark.parametrize("claim", ["iat", "nbf"])
def test_a_token_issued_slightly_in_the_future_is_accepted(claim: str):
    assert decode_token(_token(**{claim: _WITHIN}))["user_id"] == "someone"


@pytest.mark.parametrize("claim", ["iat", "nbf"])
def test_a_token_issued_well_in_the_future_is_refused(claim: str):
    with pytest.raises(jwt.ImmatureSignatureError):
        decode_token(_token(**{claim: _BEYOND}))


def test_a_token_is_still_accepted_just_after_it_expires():
    assert decode_token(_token(exp=-_WITHIN))["user_id"] == "someone"


def test_a_token_is_refused_once_it_is_past_the_leeway():
    with pytest.raises(jwt.ExpiredSignatureError):
        decode_token(_token(exp=-_BEYOND))


def test_the_leeway_does_not_excuse_a_wrong_signature():
    forged = jwt.encode(
        {"user_id": "someone", "exp": datetime.now(UTC) + timedelta(minutes=15)},
        "not-the-signing-key-but-long-enough",
        algorithm="HS256",
    )
    with pytest.raises(jwt.InvalidSignatureError):
        decode_token(forged)
