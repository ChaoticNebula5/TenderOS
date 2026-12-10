"""PR 58: migration 061's copied list of claim position statuses is the
application's list, and the model's checks give the database the text the
migration gives it.

A migration imports no application code, so 061 holds its own copy. The
test databases are built from the models, so a model check that differed
from the migration's would test a schema production never has.
"""

import importlib.util
from pathlib import Path

from sqlalchemy import CheckConstraint
from tenderos_backend.db.models.proposal import (
    CLAIM_POSITION_EDITED,
    CLAIM_POSITION_LOCATED,
    CLAIM_POSITION_NOT_LOCATED,
    CLAIM_POSITION_NOT_RECORDED,
    CLAIM_POSITION_STATUSES,
    ProposalClaim,
)

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
MIGRATION = (
    REPO_ROOT
    / "packages/tenderos_backend/src/tenderos_backend/db/migrations/versions"
    / "061_claim_positions.py"
)

# Written by hand.
THE_FOUR = ("located", "edited", "not_located", "not_recorded")


def _migration():
    spec = importlib.util.spec_from_file_location(MIGRATION.stem, MIGRATION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _model_checks() -> dict[str, str]:
    return {
        str(c.name): str(c.sqltext)
        for c in ProposalClaim.__table__.constraints
        if isinstance(c, CheckConstraint)
    }


def test_the_position_statuses_are_the_same_four_in_the_code_and_the_migration():
    assert CLAIM_POSITION_STATUSES == THE_FOUR
    assert (
        CLAIM_POSITION_LOCATED,
        CLAIM_POSITION_EDITED,
        CLAIM_POSITION_NOT_LOCATED,
        CLAIM_POSITION_NOT_RECORDED,
    ) == THE_FOUR
    migration = _migration()
    assert migration._POSITION_STATUSES == THE_FOUR
    assert (
        migration._LOCATED,
        migration._EDITED,
        migration._NOT_LOCATED,
        migration._NOT_RECORDED,
    ) == THE_FOUR


def test_every_check_the_migration_adds_is_the_models_word_for_word():
    model = _model_checks()
    for name, condition in _migration()._CHECKS:
        assert model[name] == condition, name
