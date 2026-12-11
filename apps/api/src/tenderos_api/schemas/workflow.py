from datetime import datetime
from uuid import UUID

from pydantic import BaseModel


class WorkflowRunResponse(BaseModel):
    id: UUID
    tender_id: UUID
    langgraph_thread_id: str
    status: str
    plan_version: int
    prompt_bundle_version: str
    started_at: datetime | None
    completed_at: datetime | None
    created_at: datetime
    # Plan item 19: why a failed run failed (WORKER_LOST, DISPATCH_FAILED,
    # JOB_TIMEOUT), None for any other run. Defaulted so an idempotent
    # replay of a body cached before this field existed still validates.
    error_code: str | None = None
    # PR 51 (decision 0147): where the run is (core/enums.py RUN_STEPS; null
    # before its first step), and where it ended once it has; its automatic
    # revision passes so far and the limit it started with. Defaulted for a
    # replayed body cached before PR 51.
    step: str | None = None
    revision_count: int = 0
    max_revisions: int | None = None
    # PR 59 (B10): the run's reviews sent back so far (its gates in
    # changes_requested; the route counts them) and the limit it started
    # with. Defaulted for a replayed body cached before PR 59.
    send_back_count: int = 0
    max_send_backs: int | None = None

    model_config = {"from_attributes": True}


class AuditEventResponse(BaseModel):
    id: UUID
    actor_type: str
    actor_id: str
    # PR 49: the acting person's display name when actor_type is "user";
    # null for a system actor, whose actor_id is not a user id.
    actor_name: str | None = None
    action: str
    target_type: str | None
    target_id: UUID | None
    before: dict | None
    after: dict | None
    created_at: datetime

    model_config = {"from_attributes": True}


class SSETicketResponse(BaseModel):
    """B15: minted by POST /workflow-runs/{run_id}/events/ticket, consumed
    by GET .../events/stream in place of the real access JWT - see
    sse_tickets.py's own module docstring."""

    ticket: str
    expires_in_seconds: int


class WorkflowTaskResponse(BaseModel):
    id: UUID
    workflow_run_id: UUID
    task_key: str
    task_type: str
    assigned_agent: str
    status: str
    priority: int
    input_refs: dict
    output_refs: dict
    attempt_count: int
    max_attempts: int
    error_code: str | None
    created_at: datetime
    started_at: datetime | None
    completed_at: datetime | None
    # Plan item 123a (user, Q7 as changed): a failed task whose run is
    # running and whose scheduled retry has not started yet (retry_due_at,
    # migration 049) is retrying, due at retry_due_at. waiting_on_provider
    # says the failure was the AI provider's (orchestration/retry.py
    # PROVIDER_RETRY_ERROR_CODES), so the screen can say so. Set by the task
    # list route (routes/workflow.py, task_response); defaulted for any
    # other builder.
    retry_due_at: datetime | None = None
    retrying: bool = False
    waiting_on_provider: bool = False
    # PR 51: requirement extraction's batches answered out of batches to
    # answer; null for every other task. Neither goes down across a retry.
    progress_done: int | None = None
    progress_total: int | None = None

    model_config = {"from_attributes": True}
