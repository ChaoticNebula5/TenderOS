from types import TracebackType

from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.db.repositories.agent_traces import AgentTraceRepository
from tenderos_backend.db.repositories.async_operations import AsyncOperationRepository
from tenderos_backend.db.repositories.audit import AuditRepository
from tenderos_backend.db.repositories.commercial import CommercialRepository
from tenderos_backend.db.repositories.compliance import ComplianceRepository
from tenderos_backend.db.repositories.compliance_papers import CompliancePaperRepository
from tenderos_backend.db.repositories.documents import DocumentRepository
from tenderos_backend.db.repositories.gates import GateRepository
from tenderos_backend.db.repositories.graph_projection import GraphProjectionRepository
from tenderos_backend.db.repositories.history import HistoryRepository
from tenderos_backend.db.repositories.idempotency import IdempotencyRepository
from tenderos_backend.db.repositories.knowledge import KnowledgeRepository
from tenderos_backend.db.repositories.memberships import MembershipRepository
from tenderos_backend.db.repositories.organizations import OrganizationRepository
from tenderos_backend.db.repositories.outbox import OutboxRepository
from tenderos_backend.db.repositories.proposal import ProposalRepository
from tenderos_backend.db.repositories.readiness import ReadinessRepository
from tenderos_backend.db.repositories.reanalysis_claims import ReanalysisClaimRepository
from tenderos_backend.db.repositories.redteam import RedteamRepository
from tenderos_backend.db.repositories.refresh_tokens import RefreshTokenRepository
from tenderos_backend.db.repositories.requirements import RequirementRepository
from tenderos_backend.db.repositories.submission_packs import SubmissionPackRepository
from tenderos_backend.db.repositories.talent import TalentRepository
from tenderos_backend.db.repositories.tenders import TenderRepository
from tenderos_backend.db.repositories.users import UserRepository
from tenderos_backend.db.repositories.workflow import WorkflowRepository
from tenderos_backend.db.session import get_session


class UnitOfWork:
    """One session and its repositories.

    snapshot=True (PR 61, the submission pack's read): the session's first
    transaction is REPEATABLE READ READ ONLY, so every read in it sees one
    snapshot of the database, taken at its first statement, and any write
    in it is refused. Set through the connection's execution options, so
    asyncpg opens the transaction with BEGIN ISOLATION LEVEL REPEATABLE READ
    READ ONLY: nothing can run before the setting. It holds for that one
    transaction only: the connection goes back to the pool at its end, and
    SQLAlchemy resets both settings there, so a snapshot unit of work is
    read once and left.
    """

    def __init__(self, *, snapshot: bool = False) -> None:
        self._snapshot = snapshot
        self._session_cm = get_session()
        self.session: AsyncSession
        self.organizations: OrganizationRepository
        self.users: UserRepository
        self.memberships: MembershipRepository
        self.tenders: TenderRepository
        self.outbox: OutboxRepository
        self.idempotency: IdempotencyRepository
        self.refresh_tokens: RefreshTokenRepository
        self.operations: AsyncOperationRepository
        self.audit: AuditRepository
        self.history: HistoryRepository
        self.workflow: WorkflowRepository
        self.gates: GateRepository
        self.documents: DocumentRepository
        self.graph_projection: GraphProjectionRepository
        self.requirements: RequirementRepository
        self.agent_traces: AgentTraceRepository
        self.knowledge: KnowledgeRepository
        self.compliance: ComplianceRepository
        self.compliance_papers: CompliancePaperRepository
        self.talent: TalentRepository
        self.commercial: CommercialRepository
        self.proposal: ProposalRepository
        self.readiness: ReadinessRepository
        self.reanalysis_claims: ReanalysisClaimRepository
        self.redteam: RedteamRepository
        self.submission_packs: SubmissionPackRepository

    async def __aenter__(self) -> "UnitOfWork":
        self.session = await self._session_cm.__aenter__()
        if self._snapshot:
            # Begins the transaction now, with both settings in its BEGIN.
            await self.session.connection(
                execution_options={
                    "isolation_level": "REPEATABLE READ",
                    "postgresql_readonly": True,
                }
            )
        self.organizations = OrganizationRepository(self.session)
        self.users = UserRepository(self.session)
        self.memberships = MembershipRepository(self.session)
        self.tenders = TenderRepository(self.session)
        self.outbox = OutboxRepository(self.session)
        self.idempotency = IdempotencyRepository(self.session)
        self.refresh_tokens = RefreshTokenRepository(self.session)
        self.operations = AsyncOperationRepository(self.session)
        self.audit = AuditRepository(self.session)
        self.history = HistoryRepository(self.session)
        self.workflow = WorkflowRepository(self.session)
        self.gates = GateRepository(self.session)
        self.documents = DocumentRepository(self.session)
        self.graph_projection = GraphProjectionRepository(self.session)
        self.requirements = RequirementRepository(self.session)
        self.agent_traces = AgentTraceRepository(self.session)
        self.knowledge = KnowledgeRepository(self.session)
        self.compliance = ComplianceRepository(self.session)
        self.compliance_papers = CompliancePaperRepository(self.session)
        self.talent = TalentRepository(self.session)
        self.commercial = CommercialRepository(self.session)
        self.proposal = ProposalRepository(self.session)
        self.readiness = ReadinessRepository(self.session)
        self.reanalysis_claims = ReanalysisClaimRepository(self.session)
        self.redteam = RedteamRepository(self.session)
        self.submission_packs = SubmissionPackRepository(self.session)
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        if exc_type is not None:
            await self.session.rollback()
        await self._session_cm.__aexit__(exc_type, exc, tb)

    async def commit(self) -> None:
        # The bumps belonged to the transaction that just ended, committed or
        # not (a failed commit rolls back), so the next bump moves the version
        # again (plan item 95).
        try:
            await self.session.commit()
        finally:
            self.tenders.forget_bumps()

    async def rollback(self) -> None:
        try:
            await self.session.rollback()
        finally:
            self.tenders.forget_bumps()
