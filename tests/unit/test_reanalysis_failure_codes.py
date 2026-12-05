"""PR 56: why a reanalysis claim failed is one of four fixed codes.

The four are written in places that cannot import each other's list safely:
the model (db/models/reanalysis_claim.py, whose check constraint is built
from them) and migration 058 (a migration imports no application code).
They must be the same four, and so must the lists built on them: the
sentences (domain/reanalysis_failures.py), the metric's labels, the API's
response type and the web client's.
"""

import importlib.util
import typing
from pathlib import Path

from client_ts import client_union
from tenderos_api.schemas.reanalysis import ReanalysisClaimStatus, ReanalysisFailureCode
from tenderos_backend.db.models import reanalysis_claim
from tenderos_backend.db.models.reanalysis_claim import (
    REANALYSIS_CLAIM_STATUSES,
    REANALYSIS_FAILURE_CODES,
    ReanalysisClaim,
)
from tenderos_backend.domain import reanalysis_failures
from tenderos_worker.metrics_exporter import CLAIM_FAILURE_LABELS

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
MIGRATION = (
    REPO_ROOT
    / "packages/tenderos_backend/src/tenderos_backend/db/migrations/versions"
    / "058_manual_analysis.py"
)

# Written by hand, sorted.
THE_FOUR = ("EVALUATION_FAILED", "GRAPH_STALE", "INTERNAL_ERROR", "WORKER_LOST")


def _migration():
    spec = importlib.util.spec_from_file_location("migration_058", MIGRATION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_model_and_the_migration_name_the_same_four():
    assert REANALYSIS_FAILURE_CODES == THE_FOUR
    assert _migration()._FAILURE_CODES == THE_FOUR
    # Each constant is its own name, so a typo in one cannot pass.
    for code in THE_FOUR:
        assert getattr(reanalysis_claim, f"REANALYSIS_{code}") == code


def test_every_list_built_on_the_four_names_the_same_four():
    # The sentences, the metric's labels, the API's type and the client's.
    assert sorted(reanalysis_failures.CODES) == list(THE_FOUR)
    assert sorted(reanalysis_failures.MESSAGES) == list(THE_FOUR)
    assert CLAIM_FAILURE_LABELS == THE_FOUR
    assert typing.get_args(ReanalysisFailureCode) == THE_FOUR
    assert client_union("ReanalysisFailureCode") == THE_FOUR


def test_the_api_and_the_client_name_the_same_claim_statuses():
    assert typing.get_args(ReanalysisClaimStatus) == REANALYSIS_CLAIM_STATUSES
    assert client_union("ReanalysisClaimStatus") == REANALYSIS_CLAIM_STATUSES


def test_the_models_constraint_is_built_from_the_four():
    # The test databases are built from the model, so its constraint must
    # say what the migration's says.
    constraint = next(
        c
        for c in ReanalysisClaim.__table__.constraints
        if c.name == "ck_reanalysis_claim_error_code"
    )
    assert str(constraint.sqltext) == (
        "error_code IS NULL OR error_code IN "
        "('EVALUATION_FAILED', 'GRAPH_STALE', 'INTERNAL_ERROR', 'WORKER_LOST')"
    )
