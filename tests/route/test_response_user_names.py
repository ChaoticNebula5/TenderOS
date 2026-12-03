"""PR 49 (item 66's B2b, decision 0145): every user id a response carries has
the person's name beside it, so a screen never shows an id or makes one
request per person.

Walks the OpenAPI document, the public shape of every response: each
component schema reachable from a 2xx response, nested ones and list items
included. A field is a user id when its name says so:

- `X_by` (decided_by, created_by, and later uploaded_by, last_edited_by,
  resolved_by), paired with `X_by_name`;
- `user_id`, paired with `display_name`; `X_user_id` with `X_user_name`;
- `actor_id`, paired with `actor_name`.

Two lists, each entry with its reason, are the only way past it; a stale
entry (a field gone or renamed) fails too, so a reason cannot outlive its
field.

What it cannot see: untyped JSON. The gate's decision_payload, an audit
event's before/after, and the three graph reads (impact, contradictions,
trace) are plain objects. Searched when this was written (2026-12-03): the
only `decided_by` written into an audit payload is compliance's source
kind, and graph nodes carry no user ids.
"""

import re

import pytest
from tenderos_api.main import app

_USER_ID = re.compile(r"(^|_)by$|(^|_)user_id$|^actor_id$")

# Named like a user id, but not one.
NOT_USER_IDS = {
    # PR 36 (migration 043): whose answer the entry holds, 'analysis' or
    # 'reviewer' (ck_compliance_entry_decided_by), a source kind, not a person.
    # The reviewer who overrode it is the audit event's actor.
    ("ComplianceResponse", "decided_by"),
    ("ComplianceTraceResponse", "decided_by"),
}

# User ids no screen shows. Empty: every user id in a response is named (no
# web code reads any of them yet, so none is exempted on a guess). An entry
# needs the screen-level reason it is safe to leave unnamed.
NOT_SHOWN: set[tuple[str, str]] = set()


def _name_for(field: str) -> str:
    if field == "user_id":
        return "display_name"
    if field.endswith("_user_id"):
        return field.removesuffix("_id") + "_name"
    if field == "actor_id":
        return "actor_name"
    return field + "_name"


def _refs(node):
    if isinstance(node, dict):
        if "$ref" in node:
            yield node["$ref"].rsplit("/", 1)[-1]
        for value in node.values():
            yield from _refs(value)
    elif isinstance(node, list):
        for value in node:
            yield from _refs(value)


def _response_schemas() -> dict[str, dict]:
    """Every component schema reachable from a 2xx response, by name."""
    spec = app.openapi()
    components = spec["components"]["schemas"]
    reached: set[str] = set()
    for operations in spec["paths"].values():
        for operation in operations.values():
            for code, response in operation.get("responses", {}).items():
                if code.startswith("2"):
                    reached.update(_refs(response))
    pending = list(reached)
    while pending:
        for name in _refs(components.get(pending.pop(), {})):
            if name not in reached:
                reached.add(name)
                pending.append(name)
    return {name: components[name] for name in reached if name in components}


def _user_id_fields() -> set[tuple[str, str]]:
    return {
        (schema_name, field)
        for schema_name, schema in _response_schemas().items()
        for field in schema.get("properties", {})
        if _USER_ID.search(field)
    }


def test_every_user_id_in_a_response_has_a_name_beside_it():
    schemas = _response_schemas()
    missing = sorted(
        f"{schema_name}.{field} needs {_name_for(field)}"
        for schema_name, field in _user_id_fields() - NOT_USER_IDS - NOT_SHOWN
        if _name_for(field) not in schemas[schema_name].get("properties", {})
    )
    assert missing == [], (
        "a response carries a user id with no name beside it; add the name "
        "(tenderos_api.user_names), or list the field with its reason"
    )


@pytest.mark.parametrize("entry", sorted(NOT_USER_IDS | NOT_SHOWN))
def test_every_exemption_still_names_a_real_field(entry):
    assert entry in _user_id_fields(), f"stale exemption, remove it: {entry}"


def test_the_guard_sees_the_fields_it_was_written_for():
    """The walk reaches nested and listed schemas (a gate's deciders, every
    gate type, the members list), so a pass is not an empty walk."""
    fields = _user_id_fields()
    for expected in (
        ("RequirementReviewGateResponse", "decided_by"),
        ("FinalReadinessGateResponse", "decided_by"),
        ("GateDecider", "user_id"),
        ("TenderResponse", "created_by"),
        ("EmployeeResponse", "profile_verified_by"),
        ("KnowledgeSelectionResponse", "selected_by"),
        ("KnowledgeSelectionResponse", "deselected_by"),
        ("AuditEventResponse", "actor_id"),
        ("MemberResponse", "user_id"),
        ("MembershipResponse", "user_id"),
    ):
        assert expected in fields, expected
