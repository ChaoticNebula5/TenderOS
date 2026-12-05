"""The routes that take an Idempotency-Key, read from the app's own route
table.

tenderos_api.idempotency.get_idempotency_context writes the operation's name
on the dependency it returns, so a walk of each route's dependencies finds
every keyed route and the operation its reply is stored under. Nothing here
is listed by hand: a route that takes a key later is found without editing
this file, and the tests that read it then fail until they cover it.

Two tests read it:
- test_need_to_know_text.py (PR 53): no route whose reply differs by the
  caller's role takes a key.
- test_idempotency_per_user.py (PR 53b): on every keyed route, another
  member's request under the same key is a conflict.
"""

from fastapi.routing import APIRoute, iter_route_contexts
from tenderos_api.main import app


def keyed_routes() -> dict[tuple[str, str], str]:
    """(method, path template) -> the operation the reply is stored under."""
    keyed: dict[tuple[str, str], str] = {}
    for route in iter_route_contexts(app.routes):
        if not isinstance(route.original_route, APIRoute):
            continue
        pending = list(route.dependant.dependencies)
        while pending:
            dependant = pending.pop()
            operation = getattr(dependant.call, "idempotency_operation", None)
            if operation is not None:
                for method in route.methods or ():
                    keyed[(method, route.path)] = operation
            pending.extend(dependant.dependencies)
    return keyed
