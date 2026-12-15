"""PR 67: the action names are the same wherever they are written.

rbac.ACTION_ROLES is the one role table. The API's PermissionAction enum and
client.ts's union repeat its keys (never its roles), so each is held equal to
the keys here. An action added to the table alone would otherwise fail
GET /auth/me for every role that holds it.
"""

from client_ts import client_union
from tenderos_api.main import app
from tenderos_api.schemas.permissions import PermissionAction
from tenderos_backend.domain.policies.rbac import ACTION_ROLES


def test_the_enum_names_exactly_the_tables_actions():
    assert {action.value for action in PermissionAction} == set(ACTION_ROLES)


def test_the_client_names_exactly_the_tables_actions():
    assert client_union("PermissionAction") == tuple(sorted(ACTION_ROLES))


def test_openapi_gives_both_responses_the_fixed_list():
    schemas = app.openapi()["components"]["schemas"]

    assert set(schemas["PermissionAction"]["enum"]) == set(ACTION_ROLES)
    for response in ("MeMembership", "RolePermissionsResponse"):
        assert schemas[response]["properties"]["actions"]["items"] == {
            "$ref": "#/components/schemas/PermissionAction"
        }, response
        assert "actions" in schemas[response]["required"], response
