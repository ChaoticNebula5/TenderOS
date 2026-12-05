"""A TextAccess for tests that call the backend's trace and citation reads
directly and are not about who may read what (PR 53, decision 0149).

Those reads take `access` as a required keyword, and the only builder in the
application is tenderos_api.redaction.text_access(role). A backend test has
no role, so it passes ALL_TEXT: every kind in full, pricing notes included,
which is what an admin gets. The tests of the rule itself build their access
from a role, through text_access.
"""

from tenderos_backend.core.document_kinds import DOCUMENT_KINDS, TextAccess

ALL_TEXT = TextAccess(full=DOCUMENT_KINDS, masked=frozenset(), pricing_notes=True)
