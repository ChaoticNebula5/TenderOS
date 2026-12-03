"""A value for "not sent", distinct from None ("clear it").

PR 50 (decision 0146): PATCH /tenders/{id} clears a field the client sends
as null and leaves alone a field it does not send. The route reads which is
which from the request's model_fields_set and passes UNSET for a field that
was not sent, down to the repository.
"""

import enum
from typing import Final, Literal


class Unset(enum.Enum):
    UNSET = "unset"


UNSET: Final = Unset.UNSET

type Maybe[T] = T | Literal[Unset.UNSET]
