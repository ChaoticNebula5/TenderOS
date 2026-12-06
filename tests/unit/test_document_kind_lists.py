"""PR 57: migration 059's copied lists are the application's lists.

A migration imports no application code, so 059 holds its own copy of the
kinds requirement extraction reads, a workbook's units and the reasons a
requirement's source can be marked for. Each copy is compared here with the
list the code uses, and each model constraint with the text the migration
gives the database, since the test databases are built from the models.
"""

import importlib.util
from pathlib import Path

from tenderos_backend.core import document_kinds
from tenderos_backend.core.document_kinds import (
    DOC_TYPE_PRICING_WORKBOOK,
    DOCUMENT_KINDS,
    REQUIREMENT_SOURCES,
)
from tenderos_backend.db.models.document import AMOUNT_UNITS, Document
from tenderos_backend.db.models.requirement import (
    SOURCE_MARK_NOT_A_SOURCE,
    SOURCE_MARK_REASONS,
    Requirement,
)
from tenderos_backend.ingestion import classify

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
MIGRATION = (
    REPO_ROOT
    / "packages/tenderos_backend/src/tenderos_backend/db/migrations/versions"
    / "059_document_kinds.py"
)

# Written by hand.
THE_FIVE_SOURCES = {"rfp", "amendment", "clarification", "annexure", "unclassified"}
THE_THREE_UNITS = ("rupees", "lakhs", "crores")


def _migration():
    spec = importlib.util.spec_from_file_location("migration_059", MIGRATION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _check(model, name: str) -> str:
    return next(str(c.sqltext) for c in model.__table__.constraints if c.name == name)


def test_the_kinds_extraction_reads_are_the_same_five_in_the_code_and_the_migration():
    migration = _migration()
    assert REQUIREMENT_SOURCES == THE_FIVE_SOURCES
    assert len(migration._REQUIREMENT_SOURCES) == 5
    assert set(migration._REQUIREMENT_SOURCES) == THE_FIVE_SOURCES
    # Each constant is its own name, so a typo in one cannot pass.
    for kind in THE_FIVE_SOURCES:
        assert getattr(document_kinds, f"DOC_TYPE_{kind.upper()}") == kind
    assert REQUIREMENT_SOURCES < DOCUMENT_KINDS
    assert migration._PRICING_WORKBOOK == DOC_TYPE_PRICING_WORKBOOK


def test_the_migrations_guessed_kinds_are_everything_the_file_name_guess_can_give():
    """Downgrade refuses a bid document of any other kind. The guess's whole
    range is read from the classifier, not written out."""
    guessed = (
        {kind for _pattern, kind in classify._KEYWORD_TYPES}
        | set(classify._EXTENSION_DEFAULTS.values())
        | {classify.classify_document("no keyword and no extension", None)}
    )
    assert set(_migration()._GUESSED_KINDS) == guessed
    assert guessed == THE_FIVE_SOURCES | {DOC_TYPE_PRICING_WORKBOOK}


def test_a_workbooks_units_are_the_same_three():
    assert AMOUNT_UNITS == THE_THREE_UNITS
    assert _migration()._AMOUNT_UNITS == THE_THREE_UNITS
    assert _check(Document, "ck_document_amount_unit") == (
        "amount_unit IS NULL OR amount_unit IN ('rupees', 'lakhs', 'crores')"
    )
    assert _check(Document, "ck_document_amount_unit_kind") == (
        "amount_unit IS NULL OR doc_type = 'pricing_workbook'"
    )


def test_the_only_reason_a_source_can_be_marked_for_is_the_one_this_schema_can_read():
    """Migration 059 allows not_a_source only. A reason the code cannot read
    from the source would be cleared as no longer true, so the next reasons
    arrive with the columns that make them readable."""
    assert SOURCE_MARK_REASONS == ("not_a_source",)
    assert SOURCE_MARK_NOT_A_SOURCE == "not_a_source"
    migration = _migration()
    assert migration._SOURCE_MARK_REASONS == SOURCE_MARK_REASONS
    assert migration._NOT_A_SOURCE == SOURCE_MARK_NOT_A_SOURCE
    assert _check(Requirement, "ck_requirement_source_mark_reason") == (
        "source_mark_reason IS NULL OR source_mark_reason IN ('not_a_source')"
    )
