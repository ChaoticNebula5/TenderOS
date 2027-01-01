"""A TextAccess for tests that call the backend's trace and citation reads,
or the acts on a compliance answer, directly and are not about who may read
what (PR 53, decision 0149).

Those take `access` as a required keyword, and the only builder in the
application is tenderos_api.redaction.reader_with. A backend test has no
role, so it passes ALL_TEXT: every kind in full, pricing notes included,
which is what an admin gets. The tests of the rule itself build their access
from a role (tests/readers.py).
"""

from tenderos_backend.core.document_kinds import DOCUMENT_KINDS, TextAccess

ALL_TEXT = TextAccess(full=DOCUMENT_KINDS, masked=frozenset(), pricing_notes=True)
