"""Reads a string union out of apps/web/src/api/client.ts, for the tests
that hold a Python list equal to the client's (PR 51's
test_tender_statuses.py, PR 52's test_history_schema.py)."""

import re
from pathlib import Path

CLIENT_TS = Path(__file__).resolve().parent.parent / "apps/web/src/api/client.ts"


def client_union(name: str) -> tuple[str, ...]:
    """The string members of `export type <name> = "a" | "b";` in client.ts."""
    match = re.search(
        rf"^export type {name} =(.*?);", CLIENT_TS.read_text(encoding="utf-8"), re.M | re.S
    )
    assert match is not None, f"client.ts has no type {name}"
    return tuple(re.findall(r'"([^"]+)"', match.group(1)))


def client_field_union(interface: str, field: str) -> tuple[str, ...]:
    """The string members of `<field>: "a" | "b";` inside `interface <name>`."""
    body = re.search(
        rf"^export interface {interface} \{{(.*?)^\}}",
        CLIENT_TS.read_text(encoding="utf-8"),
        re.M | re.S,
    )
    assert body is not None, f"client.ts has no interface {interface}"
    line = re.search(rf"^\s*{field}: (.*?);", body.group(1), re.M | re.S)
    assert line is not None, f"{interface} has no field {field}"
    return tuple(re.findall(r'"([^"]+)"', line.group(1)))
