"""Which constraint an IntegrityError broke.

Code that handles one known conflict (a second active run for a bid, a
second first compliance answer for a requirement) must tell it from every
other integrity error, which it has to raise. The name of the constraint is
the only reliable way: the message's wording is the server's and the
driver's to change.
"""

from sqlalchemy.exc import IntegrityError


def violated_constraint(exc: IntegrityError) -> str | None:
    """The constraint the database reported, from the driver's own error.
    SQLAlchemy's asyncpg adapter keeps asyncpg's exception as the DBAPI
    error's __cause__, and asyncpg puts the name on it; None when absent."""
    return getattr(getattr(exc.orig, "__cause__", None), "constraint_name", None)
