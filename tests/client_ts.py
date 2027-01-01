"""Reads a string union, or an interface's fields, out of
apps/web/src/api/client.ts, for the tests that hold a Python list or a schema
equal to the client's (PR 51's test_tender_statuses.py, PR 52's
test_history_schema.py, test_requirement_client_types.py)."""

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


def _interface_body(interface: str) -> str:
    """What is written in the interface itself. The fields of another one that
    it `extends` are not there: those are read by that one's own name."""
    body = re.search(
        rf"^export interface {interface}(?: extends \w+)? \{{(.*?)^\}}",
        CLIENT_TS.read_text(encoding="utf-8"),
        re.M | re.S,
    )
    assert body is not None, f"client.ts has no interface {interface}"
    return body.group(1)


def client_field_union(interface: str, field: str) -> tuple[str, ...]:
    """The string members of `<field>: "a" | "b";` inside `interface <name>`."""
    line = re.search(rf"^\s*{field}: (.*?);", _interface_body(interface), re.M | re.S)
    assert line is not None, f"{interface} has no field {field}"
    return tuple(re.findall(r'"([^"]+)"', line.group(1)))


def client_fields(interface: str) -> dict[str, bool]:
    """Each field of `interface <name>`, and whether it has to be there: False
    for one written `<field>?:`."""
    fields = re.findall(r"^  (\w+)(\??):", _interface_body(interface), re.M)
    assert fields, f"{interface} has no fields"
    return {name: optional == "" for name, optional in fields}
