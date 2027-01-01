"""PR 57: migration 059's copied lists are the application's lists. PR 57b:
and migration 060's. And 069's list of the company's money papers.

A migration imports no application code, so 059 holds its own copy of the
kinds requirement extraction reads, a workbook's units and the reasons a
requirement's source can be marked for, and 060 its copy of the reasons it
widens the check to. Each copy is compared here with the list the code
uses, and each model constraint with the text the migration gives the
database, since the test databases are built from the models.
"""

import importlib.util
from pathlib import Path

from tenderos_backend.core import document_kinds
from tenderos_backend.core.document_kinds import (
    DOC_TYPE_PRICING_WORKBOOK,
    DOCUMENT_KINDS,
    MONEY_PAPER_KINDS,
    REQUIREMENT_SOURCES,
)
from tenderos_backend.db.models.document import AMOUNT_UNITS, Document
from tenderos_backend.db.models.requirement import (
    SOURCE_MARK_NOT_A_SOURCE,
    SOURCE_MARK_REASONS,
    SOURCE_MARK_REPLACED,
    SOURCE_MARK_TEXT_GONE,
    Requirement,
)
from tenderos_backend.domain import requirement_source
from tenderos_backend.ingestion import classify

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
VERSIONS = REPO_ROOT / "packages/tenderos_backend/src/tenderos_backend/db/migrations/versions"
MIGRATION = VERSIONS / "059_document_kinds.py"
MIGRATION_060 = VERSIONS / "060_document_versions.py"
MIGRATION_069 = VERSIONS / "069_compliance_entry_papers.py"

# Written by hand.
THE_FIVE_SOURCES = {"rfp", "amendment", "clarification", "annexure", "unclassified"}
THE_THREE_UNITS = ("rupees", "lakhs", "crores")
THE_FIVE_MONEY_PAPERS = {
    "audited_accounts",
    "turnover_certificate",
    "bank_guarantee",
    "tax_paper",
    "company_unsorted",
}


def _migration(path: Path = MIGRATION):
    spec = importlib.util.spec_from_file_location(path.stem, path)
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


def test_the_money_papers_069_will_not_go_back_from_are_the_codes_own():
    """069's downgrade is refused while an answer was written after reading
    a money paper, by its own copy of the list. A kind missing from the copy
    would let the older code serve that answer to everybody."""
    copied = _migration(MIGRATION_069)._MONEY_PAPER_KINDS
    assert len(copied) == 5
    assert set(copied) == THE_FIVE_MONEY_PAPERS == MONEY_PAPER_KINDS


def test_a_workbooks_units_are_the_same_three():
    assert AMOUNT_UNITS == THE_THREE_UNITS
    assert _migration()._AMOUNT_UNITS == THE_THREE_UNITS
    assert _check(Document, "ck_document_amount_unit") == (
        "amount_unit IS NULL OR amount_unit IN ('rupees', 'lakhs', 'crores')"
    )
    assert _check(Document, "ck_document_amount_unit_kind") == (
        "amount_unit IS NULL OR doc_type = 'pricing_workbook'"
    )


def test_migration_059_allowed_only_the_reason_its_schema_could_read():
    """Migration 059 allowed not_a_source only. A reason the code cannot read
    from the source would be cleared as no longer true, so the next reasons
    arrived with the columns that make them readable (060). 059's copy is
    history and stays one reason; 060's downgrade gives the check back to
    exactly that."""
    migration = _migration()
    assert migration._SOURCE_MARK_REASONS == ("not_a_source",)
    assert migration._NOT_A_SOURCE == SOURCE_MARK_NOT_A_SOURCE
    assert _migration(MIGRATION_060)._SOURCE_MARK_REASONS_BEFORE == ("not_a_source",)


def test_the_reasons_a_source_can_be_marked_for_are_the_same_three_everywhere():
    """PR 57b: migration 060 makes a superseded document and a retired chunk
    readable, and widens the check to the three reasons, in the domain's
    order (widest first)."""
    the_three = ("replaced", "not_a_source", "text_gone")
    assert SOURCE_MARK_REASONS == the_three
    assert requirement_source.SOURCE_MARK_REASONS == the_three
    assert (SOURCE_MARK_REPLACED, SOURCE_MARK_NOT_A_SOURCE, SOURCE_MARK_TEXT_GONE) == the_three
    assert (
        requirement_source.REPLACED,
        requirement_source.NOT_A_SOURCE,
        requirement_source.TEXT_GONE,
    ) == the_three
    migration = _migration(MIGRATION_060)
    assert migration._SOURCE_MARK_REASONS == the_three
    assert (migration._REPLACED, migration._NOT_A_SOURCE, migration._TEXT_GONE) == the_three
    assert _check(Requirement, "ck_requirement_source_mark_reason") == (
        "source_mark_reason IS NULL OR source_mark_reason IN "
        "('replaced', 'not_a_source', 'text_gone')"
    )
