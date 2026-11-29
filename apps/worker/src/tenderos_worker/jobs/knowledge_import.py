import asyncio
import contextvars
import functools
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import date

from sqlalchemy import select
from tenderos_backend.agents.knowledge.certifications_xlsx import (
    CertificationValidationError,
    parse_certifications,
)
from tenderos_backend.agents.knowledge.employee_master import (
    EmployeeMasterValidationError,
    parse_employee_master,
    parse_employee_master_csv,
)
from tenderos_backend.agents.knowledge.extract import (
    extract_capability_statement,
    extract_employee_profile,
)
from tenderos_backend.agents.knowledge.relationships import (
    CapabilityCandidateRef,
    ProjectCandidateRef,
    extract_demonstrates,
    extract_worked_on,
    resolve_demonstrates_verification,
    resolve_worked_on_verification,
)
from tenderos_backend.agents.llm.client import LLMClient, RateLimitedError
from tenderos_backend.agents.llm.factory import build_llm_client
from tenderos_backend.agents.schemas.knowledge import ExtractedEmployeeProfile
from tenderos_backend.core.config import settings
from tenderos_backend.db.models.knowledge import PastProject
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import import_failures
from tenderos_backend.domain.services.knowledge_service import (
    ResolvedCapability,
    ResolvedPastProject,
    batch_failure_recorded,
    claim_resume_import,
    end_project_links,
    fail_import_item,
    import_capability,
    import_certification_row,
    import_demonstrates_relationship,
    import_employee_master_row,
    import_past_project,
    import_resume,
    import_worked_on_relationship,
    record_batch_parse_failure,
)

# Plan item 122: built in knowledge_service now (the upload writes the item
# too); re-exported under its old name for the callers that import it here.
from tenderos_backend.domain.services.knowledge_service import (
    resume_source_ref as resume_source_ref,
)
from tenderos_backend.orchestration.retry import provider_backoff_seconds

from tenderos_worker.jobs.ingestion import parse_and_embed_document
from tenderos_worker.jobs.workflow import WORKFLOW_JOB_TIMEOUT_SECONDS

logger = logging.getLogger(__name__)

# Plan item 123a (user, Q5 a and Q6 a): this job's own retries of a model
# call whose failure can clear on its own (import_failures.TRANSIENT_CODES),
# before any failure is written. In the job, not re-enqueued: PR 41's reaper
# asks RQ about the job the item's event names, and a job that scheduled its
# own retry and returned would read "finished", that is lost.
# - Up to 3 attempts, waiting 60 and 120 s between them: the workflow
#   tasks' schedule (orchestration/retry.py provider_backoff_seconds), so
#   the two cannot drift.
# - A 429's own wait is taken when longer (max of the two), but an ask over
#   _MAX_PROVIDER_ASK_SECONDS fails the item at once as RATE_LIMITED, rather
#   than hold the one workflow worker. The per-minute asks seen in the
#   Gemini run were 0 to 29 s.
# - A retry is taken only if the job, after its wait and one more call (the
#   adapter's 180 s deadline, _ONE_CALL_SECONDS), still ends
#   _JOB_DEADLINE_MARGIN_SECONDS before RQ's job timeout, so retries never
#   get the job killed (the profile's three attempts and WORKED_ON's are
#   1440 s at worst; with repair calls this check is what stops it).
# The cost, accepted (Q9 a, KNOWN_LIMITATIONS.md): the waits hold the one
# workflow worker, about 5 to 12 minutes per resume while the provider is
# down.
_IMPORT_MAX_ATTEMPTS = 3
_MAX_PROVIDER_ASK_SECONDS = 120.0
_ONE_CALL_SECONDS = 180.0
_JOB_DEADLINE_MARGIN_SECONDS = 60.0
_JOB_TIMEOUT_SECONDS = WORKFLOW_JOB_TIMEOUT_SECONDS

# When this job started (time.monotonic()), for the deadline above. Set by
# each job entry point; a call with none set (a test calling a helper)
# counts from its first attempt.
_job_started: contextvars.ContextVar[float | None] = contextvars.ContextVar(
    "knowledge_import_job_started", default=None
)

# Indirections the tests replace, so a retry's wait takes no real time.
_sleep = asyncio.sleep
_clock = time.monotonic


class _NoLongerPending(Exception):
    """The resume's item stopped being pending under this job's event while
    the job waited to retry (the reaper ended it, a person retried it): no
    further model call and no failure write."""


async def _with_provider_retries[T](
    call: Callable[[], Awaitable[T]],
    what: str,
    still_wanted: Callable[[], Awaitable[bool]] | None = None,
) -> T:
    """Plan item 123a: `call` (one model call), retried as described above.
    `still_wanted`, when given, is checked after each wait and before the
    next attempt; False raises _NoLongerPending. The last failure is raised
    as it came, for the caller's failure write."""
    started = _job_started.get()
    if started is None:
        started = _clock()
    attempt = 1
    while True:
        try:
            return await call()
        except Exception as exc:
            if (
                import_failures.model_failure_code(exc) not in import_failures.TRANSIENT_CODES
                or attempt >= _IMPORT_MAX_ATTEMPTS
            ):
                raise
            wait = provider_backoff_seconds(attempt)
            asked = exc.retry_after_seconds if isinstance(exc, RateLimitedError) else None
            if asked is not None:
                if asked > _MAX_PROVIDER_ASK_SECONDS:
                    raise
                wait = max(asked, wait)
            ends_at = _clock() - started + wait + _ONE_CALL_SECONDS
            if ends_at > _JOB_TIMEOUT_SECONDS - _JOB_DEADLINE_MARGIN_SECONDS:
                raise
            logger.warning(
                "knowledge import: %s failed (%s); retry %d of %d in %.0f s",
                what,
                type(exc).__name__,
                attempt,
                _IMPORT_MAX_ATTEMPTS - 1,
                wait,
            )
            await _sleep(wait)
            if still_wanted is not None and not await still_wanted():
                raise _NoLongerPending() from None
            attempt += 1


def _build_llm_client(organization_id: uuid.UUID) -> LLMClient:
    # Same per-job-invocation client construction as verification.py's
    # identical helper - no shared module-level singleton across jobs.
    # B17: delegates to tenderos_backend.agents.llm.factory.build_llm_client,
    # the real gemini-vs-fake decision.
    return build_llm_client(organization_id=organization_id)


async def process_knowledge_document_import(
    document_id: str, batch_id: str, event_id: str | None = None
) -> None:
    """Enqueued on KnowledgeDocumentUploaded (outbox_dispatcher.py) - the
    mechanical/LLM import step for one uploaded knowledge document, run
    here rather than inside the upload request (line 538).

    Plan item 122: `event_id` is the outbox event this job was enqueued
    for, passed by the dispatcher. A resume's item names the event that is
    to import it, and the job ends that item only under its own event. A job
    enqueued before this change has no third argument and runs as before.

    B13: parse_and_embed_document is now called only for the two batch
    types whose import actually reads document_chunks -
    resumes/capability-statements (_process_resume/_process_capability_
    statement both call list_chunks_for_document directly, extracting
    from real prose chunks via the LLM). employee_master_csv/
    employee_master_xlsx/certification_documents never touch chunks at
    all - they parse deterministically off the raw spreadsheet bytes
    (parse_employee_master(_csv)/parse_certifications), and
    import_certification_row builds its own single synthetic chunk
    internally (_create_synthetic_chunk) rather than depending on this
    function's chunking. Calling parse_and_embed_document unconditionally
    for every batch type - this function's original shape - crashed
    outright for a CSV upload (_extract_blocks has no CSV handling at
    all) and would have silently mis-chunked an XLSX employee-
    master/certifications file as if it were a generic prose/pricing
    document for the two types that would have technically "succeeded."
    Caught live: uploading a real employee-master.csv through the actual
    browser against the full Docker stack - see KNOWN_LIMITATIONS.md.

    Plan item 123a: the job's start time, for the deadline its model call
    retries keep within (_with_provider_retries).
    """
    _job_started.set(_clock())
    doc_id = uuid.UUID(document_id)
    batch_uuid = uuid.UUID(batch_id)

    async with UnitOfWork() as uow:
        batch = await uow.knowledge.get_import_batch(batch_uuid)
        if batch is None:
            raise ValueError(f"KnowledgeImportBatch {batch_uuid} not found")
        document = await uow.documents.get(doc_id)
        if document is None:
            raise ValueError(f"Document {doc_id} not found")

    org_id = batch.organization_id

    if batch.import_type in ("employee_master_csv", "employee_master_xlsx"):
        content = await storage.get(document.storage_key)
        try:
            employee_rows = (
                parse_employee_master_csv(content)
                if batch.import_type == "employee_master_csv"
                else parse_employee_master(content)
            )
        except EmployeeMasterValidationError as exc:
            # No per-row knowledge_import_items row exists yet at this point
            # - without a sentinel, _compute_batch_progress sees total=0 and
            # reports "queued" forever, indistinguishable from an import that
            # hasn't started. See KNOWN_LIMITATIONS.md.
            await record_batch_parse_failure(batch_uuid, str(exc))
            logger.exception("employee-master parse failed for batch %s", batch_uuid)
            return
        for employee_row in employee_rows:
            await import_employee_master_row(org_id, batch_uuid, employee_row)
        logger.info(
            "employee-master import complete for batch %s (%d rows)", batch_uuid, len(employee_rows)
        )
        return

    if batch.import_type == "certification_documents":
        content = await storage.get(document.storage_key)
        try:
            certification_rows = parse_certifications(content)
        except CertificationValidationError as exc:
            await record_batch_parse_failure(batch_uuid, str(exc))
            logger.exception("certification parse failed for batch %s", batch_uuid)
            return
        for certification_row in certification_rows:
            await import_certification_row(
                org_id, batch_uuid, doc_id, certification_row, today=date.today()
            )
        logger.info(
            "certification import complete for batch %s (%d rows)",
            batch_uuid,
            len(certification_rows),
        )
        return

    if batch.import_type == "manual":
        # Capability statement - "manual" is the closest fit in Part C's
        # locked import_type enum (no dedicated capability_statement
        # value); see knowledge_service's create_import_batch call site
        # for this same reasoning. Needs real document_chunks first -
        # _process_capability_statement reads them directly.
        await _import_capability_statement(document_id, doc_id, batch_uuid, org_id)
        return

    if batch.import_type == "bulk_resumes":
        # Same chunks-first need as capability statements above -
        # _process_resume reads document_chunks directly for LLM
        # extraction.
        event_uuid = uuid.UUID(event_id) if event_id is not None else None
        await _import_resume_item(
            document_id, doc_id, batch_uuid, org_id, document.filename, event_uuid
        )
        return

    logger.warning(
        "unrecognized knowledge import batch type %r for batch %s", batch.import_type, batch_uuid
    )


async def _process_capability_statement(
    doc_id: uuid.UUID, batch_id: uuid.UUID, org_id: uuid.UUID
) -> None:
    # Phase 4 consumer guard. The outbox delivers KnowledgeDocumentUploaded
    # at least once. A capability-statement batch covers one document
    # (routes/knowledge.py creates it with that document's id), and its
    # completed_at is stamped below once this import has finished, so a
    # later delivery stops here: no LLM call, no rows. A delivery after a
    # crash part-way through finds completed_at unset and runs again;
    # import_past_project/import_capability then resume the rows the first
    # attempt left instead of failing on their unique source_ref.
    async with UnitOfWork() as uow:
        batch = await uow.knowledge.get_import_batch(batch_id)
        already_completed = batch is not None and batch.completed_at is not None
        chunks = [] if already_completed else await uow.documents.list_chunks_for_document(doc_id)
    if already_completed:
        logger.info(
            "capability statement import for batch %s already completed; duplicate delivery, "
            "skipping",
            batch_id,
        )
        return

    client = _build_llm_client(org_id)
    extraction = await _with_provider_retries(
        lambda: extract_capability_statement(client, settings.extractor_model, chunks, org_id),
        f"capability statement extraction for batch {batch_id}",
    )

    project_items: list[tuple[uuid.UUID, ResolvedPastProject]] = []
    for i, project in enumerate(extraction.past_projects):
        item = await import_past_project(org_id, batch_id, f"project_{i}", project)
        if item.target_knowledge_item_id is not None:
            project_items.append((item.target_knowledge_item_id, project))

    capability_items: list[tuple[uuid.UUID, ResolvedCapability]] = []
    for i, capability in enumerate(extraction.capabilities):
        item = await import_capability(org_id, batch_id, f"capability_{i}", capability)
        if item.target_knowledge_item_id is not None:
            capability_items.append((item.target_knowledge_item_id, capability))

    candidate_capabilities = [
        CapabilityCandidateRef(
            label=f"capability_{i + 1}",
            knowledge_item_id=knowledge_item_id,
            name=capability.name,
            description=capability.description,
        )
        for i, (knowledge_item_id, capability) in enumerate(capability_items)
    ]

    for project_knowledge_item_id, project in project_items:
        demonstrates = await _with_provider_retries(
            functools.partial(
                extract_demonstrates,
                client,
                settings.extractor_model,
                project.name,
                project.client,
                project.description,
                candidate_capabilities,
                org_id,
            ),
            f"DEMONSTRATES extraction for batch {batch_id}",
        )
        for candidate in demonstrates:
            resolution = resolve_demonstrates_verification(candidate, project.description)
            await import_demonstrates_relationship(
                org_id, project_knowledge_item_id, candidate, resolution
            )

    async with UnitOfWork() as uow:
        await uow.knowledge.mark_import_batch_completed(batch_id)
        await uow.commit()

    logger.info(
        "capability statement import complete for batch %s (%d projects, %d capabilities)",
        batch_id,
        len(project_items),
        len(capability_items),
    )


async def _import_capability_statement(
    document_id: str, doc_id: uuid.UUID, batch_id: uuid.UUID, org_id: uuid.UUID
) -> None:
    """Plan item 122 (Q4 a): a capability statement whose import fails ends
    its batch failed, with one whole-file item carrying the code's message,
    instead of leaving it with no items, reading Queued for good. A model or
    file failure returns normally (the item, the trace row and this log line
    hold it); anything else is JOB_ERROR and is raised again, so RQ keeps
    its traceback (Q3 a). Items the import made before failing stay, so the
    batch then reads Done with failures. A later delivery of a batch whose
    failure is recorded stops here, before any model call."""
    if await batch_failure_recorded(batch_id):
        logger.info(
            "capability statement import for batch %s already failed; delivery skipped", batch_id
        )
        return
    try:
        await parse_and_embed_document(document_id)
    except Exception as exc:
        await record_batch_parse_failure(
            batch_id,
            import_failures.MESSAGES[import_failures.DOCUMENT_UNREADABLE],
            error_code=import_failures.DOCUMENT_UNREADABLE,
        )
        logger.warning(
            "capability statement import for batch %s failed: %s (%s)",
            batch_id,
            import_failures.DOCUMENT_UNREADABLE,
            type(exc).__name__,
        )
        return
    try:
        await _process_capability_statement(doc_id, batch_id, org_id)
    except Exception as exc:
        code = import_failures.model_failure_code(exc)
        await record_batch_parse_failure(batch_id, import_failures.MESSAGES[code], error_code=code)
        if not import_failures.is_model_failure(exc):
            raise
        logger.warning(
            "capability statement import for batch %s failed: %s (%s)",
            batch_id,
            code,
            type(exc).__name__,
        )


async def _import_resume_item(
    document_id: str,
    doc_id: uuid.UUID,
    batch_id: uuid.UUID,
    org_id: uuid.UUID,
    filename: str,
    event_id: uuid.UUID | None,
) -> None:
    """Plan item 122: one resume's import, which always ends its item.

    1. The guard, before any work: the item (written at upload; written
       here for an event from before migration 048) must be pending under
       this job's own event. An item already ended (approved, in review,
       failed, rejected), or pending under another event (a person retried
       it after the reaper gave up on this job), is left alone: no parse,
       no model call. A redelivery of an imported resume costs nothing.
    2. Parse, the model call, import_resume (whose writes are conditional
       on the same event).
    3. On a failure, the item is failed with its code, again only under
       this event, so it never overwrites a retry or an imported item. A
       file or model failure returns normally; anything else is JOB_ERROR
       and is raised again (Q3 a).
    4. Plan item 128: for an item the import approved, the WORKED_ON call,
       outside step 3's handler. Its failure is the links state's
       (_link_projects), never the item's: the item stays approved."""
    item = await claim_resume_import(batch_id, doc_id, filename, event_id)
    if item.status != "pending" or item.import_event_id != event_id:
        logger.info(
            "resume import for %s: item %s is %s under event %s, not pending under this "
            "job's event %s; nothing to do",
            filename,
            item.id,
            item.status,
            item.import_event_id,
            event_id,
        )
        return

    try:
        await parse_and_embed_document(document_id)
    except Exception as exc:
        await _end_failed(item.id, event_id, import_failures.DOCUMENT_UNREADABLE, filename, exc)
        return
    try:
        imported = await _import_profile(doc_id, batch_id, org_id, filename, event_id)
    except _NoLongerPending:
        # Plan item 123a: ended or retried while this job waited to call the
        # model again; whatever ended it wrote its own state.
        logger.info(
            "resume import for %s: item %s stopped being pending under event %s while the "
            "job waited to retry; nothing more to do",
            filename,
            item.id,
            event_id,
        )
    except Exception as exc:
        code = import_failures.model_failure_code(exc)
        await _end_failed(item.id, event_id, code, filename, exc)
        if not import_failures.is_model_failure(exc):
            raise
    else:
        if imported is not None:
            await _link_imported_projects(imported, event_id, filename)


async def _end_failed(
    item_id: uuid.UUID,
    event_id: uuid.UUID | None,
    code: str,
    filename: str,
    exc: BaseException,
) -> None:
    """The failure write and its WARNING: the code and the exception's
    class name, never its text (it can quote the provider's message)."""
    ended = await fail_import_item(item_id, event_id, code)
    logger.warning(
        "resume import for %s failed: %s (%s); item %s %s",
        filename,
        code,
        type(exc).__name__,
        item_id,
        "failed" if ended else "left as it was (no longer pending under this job's event)",
    )


@dataclass(frozen=True)
class _ImportedResume:
    """What the WORKED_ON call needs once a resume has imported into an
    employee: the item (whose links state it ends), the employee, and the
    client, chunks and profile the import used."""

    item_id: uuid.UUID
    employee_id: uuid.UUID
    org_id: uuid.UUID
    client: LLMClient
    chunks: list
    profile: ExtractedEmployeeProfile


async def _process_resume(
    doc_id: uuid.UUID,
    batch_id: uuid.UUID,
    org_id: uuid.UUID,
    filename: str,
    event_id: uuid.UUID | None = None,
) -> None:
    """One resume's import after its parse, then its projects' linking:
    _import_resume_item's steps 2 and 4 without its failure handling (the
    tests call it directly)."""
    imported = await _import_profile(doc_id, batch_id, org_id, filename, event_id)
    if imported is not None:
        await _link_imported_projects(imported, event_id, filename)


async def _import_profile(
    doc_id: uuid.UUID,
    batch_id: uuid.UUID,
    org_id: uuid.UUID,
    filename: str,
    event_id: uuid.UUID | None,
) -> _ImportedResume | None:
    """The profile call and import_resume. The imported resume when its
    projects are this job's to link, else None (logged)."""
    client = _build_llm_client(org_id)
    async with UnitOfWork() as uow:
        resume_chunks = await uow.documents.list_chunks_for_document(doc_id)

    async def still_pending() -> bool:
        # The job's guard again (_import_resume_item), read only: the item
        # must still be pending under this job's event to call again.
        async with UnitOfWork() as uow:
            item = await uow.knowledge.get_import_item_by_source_ref(
                batch_id, resume_source_ref(doc_id, filename)
            )
        return item is not None and item.status == "pending" and item.import_event_id == event_id

    # Plan item 123a: only the model call is retried, so nothing the job has
    # written is redone, and import_resume runs once, after the answer.
    profile = await _with_provider_retries(
        lambda: extract_employee_profile(client, settings.extractor_model, resume_chunks, org_id),
        f"profile extraction for {filename}",
        still_wanted=still_pending,
    )
    item = await import_resume(
        org_id,
        batch_id,
        resume_source_ref(doc_id, filename),
        doc_id,
        profile,
        [c.id for c in resume_chunks],
        import_event_id=event_id,
    )
    # Plan item 80 (Q6): WORKED_ON only for an employee the import settled. A
    # review item names the employee it proposes, and before this its
    # relationships were written onto them before anyone approved the match;
    # approval now queues the extraction (process_resume_merge_approved).
    if item.status != "approved" or item.target_knowledge_item_id is None:
        logger.info("resume import for %s is %s, skipping WORKED_ON", filename, item.status)
        return None
    # Plan item 128: an item this job did not approve (a job a retry
    # superseded, whose import wrote nothing) has links waiting on another
    # event, or already ended: not this job's paid call. An item with no
    # links state (approved before migration 051) links as before.
    if item.project_links_status is not None and (
        item.project_links_status != "pending" or item.project_links_event_id != event_id
    ):
        logger.info(
            "resume import for %s: project links are %s under event %s, not pending under this "
            "job's event %s; skipping WORKED_ON",
            filename,
            item.project_links_status,
            item.project_links_event_id,
            event_id,
        )
        return None
    return _ImportedResume(
        item_id=item.id,
        employee_id=item.target_knowledge_item_id,
        org_id=org_id,
        client=client,
        chunks=resume_chunks,
        profile=profile,
    )


async def _link_imported_projects(
    imported: _ImportedResume, event_id: uuid.UUID | None, filename: str
) -> None:
    await _link_projects(
        imported.item_id,
        event_id,
        f"resume import for {filename}",
        lambda: _import_worked_on(
            imported.client,
            imported.org_id,
            imported.employee_id,
            imported.chunks,
            imported.profile,
        ),
    )
    logger.info("resume import complete for %s", filename)


async def _link_projects(
    item_id: uuid.UUID,
    event_id: uuid.UUID | None,
    what: str,
    call: Callable[[], Awaitable[None]],
) -> None:
    """Plan item 128: the WORKED_ON call (`call`), and the links state it
    ends, under this job's event: linked, or failed with its code. The rule
    item 122 set for the import: a model failure is recorded and the job
    returns normally (the links state, the trace row and this WARNING hold
    it); anything else is JOB_ERROR, recorded and raised again, so RQ files
    its traceback. The WARNING names the code and the exception's class,
    never its text. The item's own status is never touched."""
    try:
        await call()
    except Exception as exc:
        code = import_failures.model_failure_code(exc)
        ended = await end_project_links(item_id, event_id, "failed", code)
        logger.warning(
            "%s: project links failed: %s (%s); item %s%s",
            what,
            code,
            type(exc).__name__,
            item_id,
            "" if ended else " (links no longer pending under this job's event; left as they were)",
        )
        if not import_failures.is_model_failure(exc):
            raise
        return
    await end_project_links(item_id, event_id, "linked")


async def process_resume_merge_approved(import_item_id: str, event_id: str | None = None) -> None:
    """Enqueued on ResumeMergeApproved (outbox_dispatcher.py, plan item 80):
    the WORKED_ON extraction for a resume a reviewer approved into an
    employee, from the item's resume document and its extracted project
    mentions. Does nothing for an item that is no longer approved or names no
    employee or document. A redelivery repeats the model call only: each
    relationship is keyed on its fingerprint (import_worked_on_relationship).

    Plan item 123a: its WORKED_ON call is retried like the import's
    (_import_worked_on), within this job's own deadline.

    Plan item 128: `event_id` is the outbox event this job was enqueued for
    (a merge approval's, an import as a new person's, or a person's "Retry
    linking projects"), passed by the dispatcher. The guard, before any
    model call: the item's project links must be pending under this event.
    Links already linked (a redelivery), pending under a newer event (an old
    job after a retry), or failed are left alone, and no call is made. The
    call then ends them linked, or failed with its code (_link_projects).
    A job with no event id (enqueued before migration 051), or an item with
    no links state (approved before it), runs as before and writes no
    state."""
    _job_started.set(_clock())
    item_uuid = uuid.UUID(import_item_id)
    event_uuid = uuid.UUID(event_id) if event_id is not None else None
    async with UnitOfWork() as uow:
        item = await uow.knowledge.get_import_item(item_uuid)
        if (
            item is None
            or item.status != "approved"
            or item.target_knowledge_item_id is None
            or item.source_document_id is None
        ):
            logger.info("resume merge %s has nothing to extract", import_item_id)
            return
        tracked = event_uuid is not None and item.project_links_status is not None
        if tracked and (
            item.project_links_status != "pending" or item.project_links_event_id != event_uuid
        ):
            logger.info(
                "resume merge %s: project links are %s under event %s, not pending under this "
                "job's event %s; nothing to do",
                import_item_id,
                item.project_links_status,
                item.project_links_event_id,
                event_uuid,
            )
            return
        batch = await uow.knowledge.get_import_batch(item.batch_id)
        if batch is None:
            logger.info("resume merge %s has no batch", import_item_id)
            return
        resume_chunks = await uow.documents.list_chunks_for_document(item.source_document_id)
    organization_id = batch.organization_id
    employee_id = item.target_knowledge_item_id
    payload = item.extracted_payload

    async def link() -> None:
        profile = ExtractedEmployeeProfile.model_validate(payload)
        await _import_worked_on(
            _build_llm_client(organization_id),
            organization_id,
            employee_id,
            resume_chunks,
            profile,
        )
        logger.info("resume merge %s: WORKED_ON extraction complete", import_item_id)

    if tracked:
        await _link_projects(item_uuid, event_uuid, f"resume merge {import_item_id}", link)
    else:
        await link()


async def _import_worked_on(
    client: LLMClient,
    org_id: uuid.UUID,
    employee_knowledge_item_id: uuid.UUID,
    resume_chunks: list,
    profile: ExtractedEmployeeProfile,
) -> None:
    async with UnitOfWork() as uow:
        project_items = await uow.knowledge.list_knowledge_items_for_org(
            org_id, item_type="past_project"
        )
        candidate_projects = []
        for i, knowledge_item in enumerate(project_items):
            past_project = (
                await uow.session.execute(
                    select(PastProject).where(PastProject.knowledge_item_id == knowledge_item.id)
                )
            ).scalar_one()
            candidate_projects.append(
                ProjectCandidateRef(
                    label=f"project_{i + 1}",
                    knowledge_item_id=knowledge_item.id,
                    name=knowledge_item.title,
                    client=past_project.client_name,
                )
            )

    # Plan item 123a (Q6 a): this call alone is retried; the profile is not
    # asked again and the import is not repeated. Once its retries are spent
    # the failure is raised to _link_projects, which records it on the
    # item's links state (plan item 128).
    worked_on = await _with_provider_retries(
        lambda: extract_worked_on(
            client, settings.extractor_model, resume_chunks, candidate_projects, org_id
        ),
        f"WORKED_ON extraction for employee {employee_knowledge_item_id}",
    )
    for candidate in worked_on:
        resolution = resolve_worked_on_verification(candidate, profile.project_mentions)
        await import_worked_on_relationship(
            org_id, employee_knowledge_item_id, candidate, resolution
        )
