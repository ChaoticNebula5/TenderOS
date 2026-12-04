"""PR 52 (decision 0148): the history's lists agree wherever they are
written, and the page cursor reads back what it wrote.

The families, the action keys and the target kinds live in
domain/history.py (and history_service.LABELLED_TARGETS), the API's response
schema (schemas/history.py) and client.ts. Python values are compared
directly; client.ts's unions are read from the file, as
test_tender_statuses.py reads them.
"""

import base64
import typing
import uuid
from datetime import UTC, datetime, timedelta, timezone

import pytest
from client_ts import client_field_union as _client_field_union
from client_ts import client_union as _client_union
from tenderos_api.schemas.history import (
    HistoryActionKey,
    HistoryActor,
    HistoryFamily,
    HistoryTargetKind,
)
from tenderos_backend.domain.history import (
    ACTION_KEYS,
    FAMILIES,
    HISTORY_ACTIONS,
    Cursor,
    InvalidCursorError,
    decode_cursor,
    encode_cursor,
)
from tenderos_backend.domain.services.history_service import LABELLED_TARGETS


def test_each_action_shows_under_one_key_of_a_known_family():
    assert len(set(ACTION_KEYS)) == len(ACTION_KEYS) == len(HISTORY_ACTIONS)
    assert {shown.family for shown in HISTORY_ACTIONS.values()} == set(FAMILIES)


def test_only_the_pricing_family_is_pricing():
    for action, shown in HISTORY_ACTIONS.items():
        assert shown.pricing == (shown.family == "pricing"), action


def test_the_api_and_client_serve_the_same_families_keys_and_kinds():
    assert typing.get_args(HistoryFamily) == FAMILIES
    assert _client_union("HistoryFamily") == FAMILIES
    assert typing.get_args(HistoryActionKey) == ACTION_KEYS
    assert _client_union("HistoryActionKey") == ACTION_KEYS
    assert set(typing.get_args(HistoryTargetKind)) == LABELLED_TARGETS
    assert set(_client_union("HistoryTargetKind")) == LABELLED_TARGETS


def test_the_api_and_client_name_the_same_actor_kinds():
    kinds = typing.get_args(HistoryActor.model_fields["kind"].annotation)
    assert kinds == ("person", "tenderos")
    assert _client_field_union("HistoryActor", "kind") == kinds


@pytest.mark.parametrize(
    "at",
    [
        datetime(2026, 12, 4, 9, 30, 0, 123456, tzinfo=UTC),
        # An offset other than UTC reads back as the same instant.
        datetime(2026, 12, 4, 15, 0, tzinfo=timezone(timedelta(hours=5, minutes=30))),
    ],
)
def test_a_cursor_reads_back_what_it_wrote(at):
    cursor = Cursor(at, uuid.uuid4())
    assert decode_cursor(encode_cursor(cursor)) == cursor


def _b64(text: str) -> str:
    return base64.urlsafe_b64encode(text.encode()).decode("ascii")


@pytest.mark.parametrize(
    "value",
    [
        "",
        "not base64!",
        _b64("no-separator"),
        _b64("2026-12-04T09:30:00+00:00|not-a-uuid"),
        _b64("not-a-time|" + str(uuid.UUID(int=1))),
        _b64("a|b|c"),
    ],
)
def test_a_cursor_that_is_not_one_is_refused(value):
    with pytest.raises(InvalidCursorError):
        decode_cursor(value)


def test_a_cursor_without_an_offset_is_refused():
    # A time with no offset would compare against timestamptz in the
    # server's zone: a page could repeat or skip rows.
    naive = Cursor(datetime(2026, 12, 4, 9, 30), uuid.uuid4())
    with pytest.raises(InvalidCursorError):
        decode_cursor(encode_cursor(naive))
