from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url

from tenderos_backend.core.log_redaction import startup_refusals_logged


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Same field, same default, as apps/api/src/tenderos_api/config.py's own
    # app_env - duplicated here for the identical reason neo4j_uri/user/
    # password are (see that trio's own comment below): worker/orchestration
    # code imports THIS Settings class, not the API's thinner one.
    app_env: str = "local"

    # Observability phase, PR 30 (decision Q1 a): one JSON object per log
    # line by default, so one request's or run's lines can be filtered with
    # jq; "text" for reading locally (core/log_format.py). Read by
    # configure_logging() in every process.
    log_format: Literal["json", "text"] = "json"

    postgres_dsn: str
    redis_url: str
    jwt_signing_key: str
    jwt_access_minutes: int = 15
    jwt_refresh_days: int = 7

    s3_endpoint_url: str
    s3_access_key: str
    s3_secret_key: str
    s3_bucket: str
    s3_region: str = "us-east-1"

    max_upload_size_mb: int = 50
    # PR 61 (D5): the most a submission pack may copy from storage, the sum
    # of its résumés, matched documents and pricing workbooks, checked from
    # the rows' sizes before any file is read (PACK_TOO_LARGE). A design
    # number: today's largest pack is 1.6 MiB, and 200 MB is four of the
    # largest uploads; the build streams through a temporary file, so the
    # worker's memory does not grow with it.
    submission_pack_max_mb: int = Field(default=200, gt=0)

    # Phase 4 plan item 55 (decision 0082): outbox retention, design numbers.
    # The outbox dispatcher's cleanup deletes a dispatched event this many
    # days after its dispatched_at, and a dead letter (status 'failed') this
    # many days after its last scheduled attempt (available_at). Pending
    # events are never deleted, nor a gate decision whose run still waits.
    # outbox_redrive.py's "no such event" message names both periods.
    outbox_dispatched_retention_days: int = Field(default=7, gt=0)
    outbox_dead_letter_retention_days: int = Field(default=30, gt=0)

    gemini_api_key: str = ""
    # B16: one Gemini API key per specialist branch that dispatches in
    # PARALLEL via LangGraph's Send() - compliance_analysis, talent_analysis,
    # commercial_analysis (orchestration/graph.py's own fan-out). A real live
    # run measured this fixture's own workload (85 real compliance calls
    # alone) blowing through the free tier's per-minute quota
    # (GenerateRequestsPerMinutePerProjectPerModel-FreeTier, 15/min for
    # gemini-3.5-flash-lite) when all three branches shared one key/project
    # and ran simultaneously - three separate Google accounts, each with its
    # own key, are the fix ONLY if each is also a genuinely separate GCP
    # project (a shared project would mean a shared quota, defeating the
    # whole point) - check the project ID on each key's own AI Studio/
    # console page before relying on this, not assumed equivalent to
    # "different account." Each field defaults to "" and falls back to the
    # shared gemini_api_key above at its own call site
    # (orchestration/nodes/compliance.py, talent.py, commercial.py) when
    # unset, so a deployment that never sets these keeps working exactly as
    # before - all three sharing one quota, same as it always has.
    # Extraction, drafting, and red-team deliberately stay on the shared
    # key: they run sequentially in the graph, never competing for the same
    # per-minute window the three parallel branches do.
    compliance_gemini_api_key: str = ""
    talent_gemini_api_key: str = ""
    commercial_gemini_api_key: str = ""

    # B17: which LLMClient implementation agents/llm/factory.py::
    # build_llm_client actually constructs. "gemini" (the real provider) is
    # the default and everywhere-except-explicit-opt-in value; "fake" makes
    # every one of the nine call sites this factory replaced (see that
    # module's own docstring) return FakeLLMClient instead - enabling
    # infrastructure for a deterministic, no-cost E2E run of the golden
    # path, not a feature for its own sake. Literal, not a plain str: an
    # invalid value (a typo) fails loudly at Settings() construction,
    # before anything runs, rather than silently falling through to
    # whichever branch an if/else happened to default to.
    llm_provider: Literal["gemini", "fake"] = "gemini"
    extractor_model: str = "changeme"
    verifier_model: str = "changeme"
    # A2.2's REASONING_MODEL alias - locked in the Build Guide's own env var
    # table (line 500) since B2, unused until now. PRD 25.5 names this role
    # explicitly: "strong reasoning model for complex compliance analysis" -
    # compliance proposal is exactly that call, so it uses this alias rather
    # than EXTRACTOR_MODEL/VERIFIER_MODEL (both tuned for B5's narrower,
    # cheaper extraction/verification calls) or a new alias of its own.
    reasoning_model: str = "changeme"
    # Redis-backed response cache TTL for the LLM adapter (temperature=0
    # calls are deterministic enough that re-running scripts/run_eval.py
    # while iterating shouldn't re-pay rate limit/cost for the same request).
    llm_cache_ttl_seconds: int = 86400

    # B6 retrieval. Named as required env vars in Build Guide A2 (line
    # 506-507) with no default value specified there - these starting
    # values are this project's own call (same "flag before deciding"
    # posture as B5's MAX_EXTRACTION_BATCH_TOKENS starting value), to be
    # confirmed/tuned against the real Recall@10 gate before it's treated
    # as final. retrieval_top_k: candidates fetched from EACH of lexical/
    # vector before RRF fusion. rerank_top_n: results returned after
    # reranking the fused candidates.
    retrieval_top_k: int = 20
    rerank_top_n: int = 10

    # B10: Neo4j projection. neo4j_uri/user/password/database mirror the
    # fields already proven working in apps/api/config.py's own health check
    # (unused there beyond connectivity) - duplicated here because
    # graph_projection/ imports from THIS Settings class, the one
    # orchestration nodes and domain services actually use, not the thin
    # API-layer one. Required (no default), same as postgres_dsn/redis_url/
    # s3_* above - Neo4j is a core infra dependency here, not an optional
    # one, so a missing .env entry should fail Settings() construction
    # loudly rather than silently connect to a wrong default.
    neo4j_uri: str
    neo4j_user: str
    neo4j_password: str
    neo4j_database: str = "neo4j"
    # D4's locked default. The code may configure up to 6 "for experiments"
    # via this same env var, but no API request is ever allowed to override
    # it per-call (schemas/graph.py's impact request body has no hop-count
    # field at all) - an unbounded or caller-controlled traversal depth on a
    # variable-length Cypher path is a denial-of-service shape, closed by
    # construction now rather than deferred to B15.
    #
    # B17 Phase 0: D4's "permits configuration up to 6" (Build Guide :1940)
    # existed only as the comment above until now - GRAPH_MAX_HOPS=50 would
    # have been accepted and interpolated straight into the variable-length
    # Cypher bound in graph_projection/queries.py::preview_impact. le=6 is
    # D4's own ceiling. ge=1 is not in D4: it is added because a bound of 0
    # renders `[*1..0]`, a path pattern that silently matches nothing.
    # Either violation now fails at Settings() construction.
    graph_max_hops: int = Field(default=4, ge=1, le=6)

    # I5 (Build Guide :2755-2763), paraphrased: each workflow keeps an
    # estimate of its model cost, and once the projected cost passes
    # MAX_TENDER_COST_USD it pauses, shows how far it got, and waits for a bid
    # manager to approve going on. A spec
    # deviation now closed, not a feature added - this env var sat in
    # .env.example claiming a real cap for 16 blocks (deleted as dead
    # config in B16 once agent_traces.estimated_cost_usd was found to have
    # zero writers; see KNOWN_LIMITATIONS.md's dead-instrument entry),
    # while I5's own gate was never built at all, undetected the same way
    # preview_impact's own USED_IN gap and Part F's tool layer were:
    # spec names a real behaviour, code never builds it, nothing records
    # the deviation.
    #
    # 25.0, derived not guessed: this deployment's real configured models
    # (EXTRACTOR_MODEL/VERIFIER_MODEL/REASONING_MODEL) are all flash-lite
    # tier ($0.30/$2.50 per 1M tokens - agents/llm/gemini_adapter.py's own
    # price table), and every specialist/drafting/critique node calls
    # settings.reasoning_model. Using the one real measured call-volume
    # figure already on record here ("85 real compliance calls alone" in
    # one live run, see compliance_gemini_api_key's own comment above) and
    # typical per-call token sizes, a full run including up to
    # max_revisions=2 extra passes prices at roughly $0.30-$1.00 today -
    # this number is loose against that (mostly a backstop against a
    # genuine runaway/bug), and a starting value to be tuned, not a final
    # one, same posture already established for retrieval_top_k/
    # MAX_EXTRACTION_BATCH_TOKENS.
    max_tender_cost_usd: float = 25.0

    # PR 51 (item 66's B3 and decision 8, decision 0147): how many automatic
    # revision passes a run may make after the red team before a person
    # resolves what is left (orchestration/routing.py route_after_red_team).
    # It was the literal 2 in the worker's starting state. A run stores the
    # value it was created with (workflow_runs.max_revisions) and reads only
    # that, so changing this never changes a running run. 0 turns automatic
    # revision off. 5 is a ceiling against a runaway, not a measurement: each
    # pass is a paid compliance or drafting pass and another red team.
    max_revisions: int = Field(default=2, ge=0, le=5)

    # PR 59 (item 66's B10, decision 7, D6): how many times one run's reviews
    # may be sent back (Request changes, which runs the review's step again
    # and reopens it). The next send-back is refused with 409
    # SEND_BACK_LIMIT_REACHED; Approve and Stop stay offered. A run stores the
    # value it was created with (workflow_runs.max_send_backs, migration 062),
    # as it does max_revisions. 3 is the item's suggestion; 5 is a ceiling
    # against a loop, since each send-back is a paid pass of its step. 0
    # turns send-back off for new runs.
    max_send_backs: int = Field(default=3, ge=0, le=5)

    # PR 56: how many manual analysis operations (a compliance check of one
    # requirement, a re-run of a failed reanalysis) one bid may have created
    # in any 24 hours; the next request is refused with 429
    # MANUAL_ANALYSIS_LIMIT_REACHED (manual_analysis_service). A design
    # number, not measured: the largest development bid has 98 live
    # requirements, so every one can be checked twice a day. It counts
    # operations and not money, because a call's cost is known only after
    # it, is null for a model outside the price table and is 0 on the fake
    # provider. A ceiling against a loop, not a meter: two requests arriving
    # together at the limit can both pass.
    manual_analysis_daily_limit: int = Field(default=200, ge=1)


def _reject_fake_provider_in_production(llm_provider: str, app_env: str) -> None:
    """B17's hard guard, not a preference: a public single-VM demo (Phase 4)
    silently serving fabricated LLM output under a real product's own name
    would be the worst possible place for this project's own "no inflated
    claims" standard (Part N line 3931) to fail. Called immediately below,
    at import time, right after settings is constructed - specifically so
    this fails before ANY process that imports this module (api, worker, a
    script) can do anything at all, not deferred to whenever the first LLM
    call happens to occur. A plain function, not an inline `if`, so this
    exact logic is directly unit-testable with arbitrary inputs, not only
    exercisable by actually setting real env vars and re-importing a
    module.

    This is one half of the real guard; the other half is structural, not
    code: Phase 4's own deployment compose/env file must never define
    LLM_PROVIDER at all (or must hardcode it to "gemini" with no override
    path) - this assertion is what catches the case where that discipline
    is forgotten or violated, not a substitute for it.
    """
    if llm_provider == "fake" and app_env == "production":
        raise RuntimeError(
            "LLM_PROVIDER=fake is not permitted when APP_ENV=production. "
            "Fake mode exists only for local/E2E reachability testing - a "
            "production deployment must never silently serve fabricated LLM "
            "output. Refusing to start."
        )


# Phase 4 item 5, decision 0042. HS256 keys shorter than 32 bytes are below
# RFC 7518 section 3.2's minimum, the length under which pyjwt warns. Held in
# every environment, not only production: a dev .env copied as-is is the
# likely way a guessable key reaches a deployment.
JWT_SIGNING_KEY_MIN_BYTES = 32

# The placeholder .env.example ships for every secret, plus empty.
_PLACEHOLDER_VALUES = frozenset({"", "changeme"})


def _require_jwt_signing_key_length(jwt_signing_key: str) -> None:
    """Refuse a JWT signing key shorter than JWT_SIGNING_KEY_MIN_BYTES.

    The error names the variable and the minimum, never the key itself.
    Bytes, not characters: HS256's key is a byte string, and pyjwt measures
    the UTF-8 encoding (len() on the str would count characters).
    """
    length = len(jwt_signing_key.encode("utf-8"))
    if length < JWT_SIGNING_KEY_MIN_BYTES:
        raise RuntimeError(
            f"JWT_SIGNING_KEY is {length} bytes; at least {JWT_SIGNING_KEY_MIN_BYTES} are "
            "required in every environment (decision 0042). Generate one with: "
            'python -c "import secrets; print(secrets.token_urlsafe(48))"'
        )


def _production_problems(s: Settings) -> list[str]:
    """What this deployment's settings get wrong for APP_ENV=production:
    one line per problem, naming the variable, never its value. Empty
    outside production. The API checks its own settings the same way
    (tenderos_api.config._api_production_problems)."""
    if s.app_env != "production":
        return []
    problems: list[str] = []
    for name in ("extractor_model", "verifier_model", "reasoning_model"):
        if getattr(s, name) in _PLACEHOLDER_VALUES:
            problems.append(f"{name.upper()} is unset or the placeholder 'changeme'")
    # Every credential .env.example ships as "changeme", not only the
    # object store's: the same copied-.env risk applies to each.
    for name in ("s3_access_key", "s3_secret_key", "neo4j_password"):
        if getattr(s, name) in _PLACEHOLDER_VALUES:
            problems.append(f"{name.upper()} is unset or the placeholder 'changeme'")
    if make_url(s.postgres_dsn).password in _PLACEHOLDER_VALUES | {None}:
        problems.append("POSTGRES_DSN has no password or the placeholder 'changeme'")
    return problems


def reject_production_problems(problems: list[str]) -> None:
    """Raise once, listing every problem in the list, rather than one
    restart per variable. The backend's problems are checked when this
    module is imported, before the API's own (tenderos_api.config imports
    this module first), so the API's are reported only once the backend's
    are fixed."""
    if problems:
        raise RuntimeError(
            "Refusing to start: APP_ENV=production with unsafe settings:\n  - "
            + "\n  - ".join(problems)
        )


def run_startup_checks(s: Settings) -> None:
    """The refusals above, in order. Observability phase, PR 30 (item 5's
    remaining part): a refusal is also written as one ERROR line, in this
    process's LOG_FORMAT, before it is raised (log_redaction.
    startup_refusals_logged), since it happens at import, before any entry
    point has configured logging, and was otherwise only a traceback."""
    with startup_refusals_logged(s.log_format):
        _require_jwt_signing_key_length(s.jwt_signing_key)
        _reject_fake_provider_in_production(s.llm_provider, s.app_env)
        reject_production_problems(_production_problems(s))


settings = Settings()
run_startup_checks(settings)
