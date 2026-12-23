"""core/password_rule.py: 15 to 128 characters, nothing trimmed, no other
demand, and a message that never holds the password."""

import pytest
from tenderos_backend.core.password_rule import (
    MAX_NEW_PASSWORD_LENGTH,
    MIN_NEW_PASSWORD_LENGTH,
    InvalidNewPasswordError,
    check_new_password,
)


def test_the_limits_are_the_ones_agreed():
    assert (MIN_NEW_PASSWORD_LENGTH, MAX_NEW_PASSWORD_LENGTH) == (15, 128)


@pytest.mark.parametrize(
    "password",
    ["a" * 15, "a" * 128, " " * 15, "\U0001f510" * 15, "ஆ" * 15],
    ids=["15", "128", "15 spaces", "15 emoji", "15 Tamil letters"],
)
def test_a_length_inside_the_limits_is_accepted(password: str):
    check_new_password(password)


@pytest.mark.parametrize(
    "password",
    ["", "a" * 14, "\U0001f510" * 14],
    ids=["empty", "14", "14 emoji"],
)
def test_a_short_password_is_refused(password: str):
    with pytest.raises(InvalidNewPasswordError, match="at least 15"):
        check_new_password(password)


def test_a_long_password_is_refused():
    with pytest.raises(InvalidNewPasswordError, match="at most 128"):
        check_new_password("a" * 129)


@pytest.mark.parametrize("password", ["zq" * 7, "zq" * 65], ids=["short", "long"])
def test_the_message_does_not_repeat_the_password(password: str):
    with pytest.raises(InvalidNewPasswordError) as refused:
        check_new_password(password)
    assert "zq" not in str(refused.value)
