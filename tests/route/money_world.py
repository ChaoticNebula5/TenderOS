"""The read world (read_world.py) with two of the company's money papers in its
library, and with everything TenderOS and a person wrote after reading them.

Each place their words can go holds a figure of its own (Planted), so a
response says by itself which of them it let out:

- the accounts: a PDF. A figure in the file, one in the page's text and one
  in the heading above it.
- the turnover certificate: a sheet. A figure in its text and one in the
  sheet's name.
- the cited answer: TenderOS cited both, wrote a sentence and asked the
  client a question. A person then changed it and gave their own reason, so
  the sentence and the reason are in the audit's rows too.
- the read answer: TenderOS was given the accounts and cited nothing, and
  wrote a sentence and a question all the same.
- the read world's claim rests on the same two pieces of proof.

SERVES and SERVES_ALWAYS say, by hand, which figures each read gives a role
that opens money papers. test_read_access_matrix.py holds its own calls to
them, and test_money_paper_text.py asks the same reads for the rows above.

Not a test module. Every company, paper and figure is made up.
"""

import uuid
from dataclasses import dataclass, replace

from company_papers import Paper, check_reading, paper
from compliance_acts import change
from fastapi.testclient import TestClient
from proof_world import MET, NOT_MET, Bid, requirement
from read_world import ReadWorld, build_read_world
from readiness_facts import mark_chunks_read, project_and_review
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import readiness_service


class Planted:
    """One figure for each place. None of them is anywhere else."""

    FILE = "Rs 31,00,00,101"
    TEXT = "Rs 31,00,00,202"
    HEADING = "Rs 31,00,00,303"
    SHEET_TEXT = "Rs 31,00,00,404"
    SHEET_NAME = "Rs 31,00,00,505"
    SENTENCE = "Rs 31,00,00,606"
    QUESTION = "Rs 31,00,00,707"
    REASON = "Rs 31,00,00,808"
    READ_SENTENCE = "Rs 31,00,00,909"
    READ_QUESTION = "Rs 31,00,01,010"


PLANTED: dict[str, str] = {name: fig for name, fig in vars(Planted).items() if name.isupper()}
ACCOUNTS_NAME = "Audited accounts 2025-26"
CERTIFICATE_NAME = "Turnover certificate 2025-26"


# The roles that open money papers, written out by hand, never read from
# rbac.py.
OPENS_MONEY = frozenset({"bid_manager", "commercial_reviewer", "approver", "admin"})

# The rows a read is asked for (MoneyWorld.views).
OWN = "the read world's own rows"
CITED = "the cited answer"
READ = "the read answer"
ACCOUNTS = "the accounts"
CERTIFICATE = "the certificate"

THE_LIST = "/tenders/{tender_id}/compliance"
ONE_ANSWER = "/compliance/{compliance_id}"
ITS_TRACE = "/compliance/{compliance_id}/trace"
A_CLAIMS_TRACE = "/proposal/claims/{claim_id}/trace"
A_FILE = "/documents/{document_id}/file"

OF_THE_CITED_ANSWER = {"SENTENCE", "QUESTION", "REASON"}
OF_THE_READ_ANSWER = {"READ_SENTENCE", "READ_QUESTION"}
OF_THE_TWO_PAPERS = {"TEXT", "HEADING", "SHEET_TEXT", "SHEET_NAME"}

# Which figures each read gives a role that opens money papers, by the rows
# it is asked for. A read that is not here gives none, to them either.
SERVES: dict[tuple[str, str], set[str]] = {
    (ONE_ANSWER, CITED): OF_THE_CITED_ANSWER,
    (ONE_ANSWER, READ): OF_THE_READ_ANSWER,
    # A trace carries no question.
    (ITS_TRACE, CITED): {"SENTENCE", "REASON"} | OF_THE_TWO_PAPERS,
    (ITS_TRACE, READ): {"READ_SENTENCE"},
    (A_FILE, ACCOUNTS): {"FILE"},
}
# The same whichever row the rest of the world is asked for.
SERVES_ALWAYS: dict[str, set[str]] = {
    THE_LIST: OF_THE_CITED_ANSWER | OF_THE_READ_ANSWER,
    A_CLAIMS_TRACE: OF_THE_TWO_PAPERS,
}


def planted_in(body: str) -> set[str]:
    """The places whose figure this response holds."""
    return {name for name, figure in PLANTED.items() if figure in body}


def figures_for(template: str, view: str, role: str) -> set[str]:
    """The figures this read may give this role, and does give it."""
    if role not in OPENS_MONEY:
        return set()
    return SERVES_ALWAYS.get(template) or SERVES.get((template, view), set())


@dataclass(frozen=True)
class MoneyWorld:
    read: ReadWorld
    accounts: Paper
    certificate: Paper
    cited_answer: str
    cited_requirement: str
    read_answer: str
    read_requirement: str

    @property
    def headers(self) -> dict[str, dict[str, str]]:
        return self.read.headers

    def views(self) -> dict[str, ReadWorld]:
        """The read world as it is, and with a money paper's rows in the
        place of its own: every read route is asked for each of them."""
        return {
            OWN: self.read,
            CITED: replace(
                self.read,
                compliance_id=self.cited_answer,
                requirement_id=self.cited_requirement,
            ),
            READ: replace(
                self.read,
                compliance_id=self.read_answer,
                requirement_id=self.read_requirement,
            ),
            ACCOUNTS: replace(
                self.read,
                document_id=str(self.accounts.document),
                accounts_document_id=str(self.accounts.document),
                capability_id=str(self.accounts.item),
            ),
            CERTIFICATE: replace(
                self.read,
                document_id=str(self.certificate.document),
                capability_id=str(self.certificate.item),
            ),
        }


async def build_money_world(client: TestClient, register_actor, add_member_with_role) -> MoneyWorld:
    read = await build_read_world(client, register_actor, add_member_with_role)
    org_id, tender_id = uuid.UUID(read.org_id), uuid.UUID(read.tender_id)
    async with UnitOfWork() as uow:
        first = await uow.requirements.get(uuid.UUID(read.requirement_id))
        assert first is not None and first.source_chunk_id is not None
        bid = Bid(org_id, tender_id, first.source_chunk_id)

    accounts = await paper(
        org_id,
        "audited_accounts",
        ACCOUNTS_NAME,
        words=f"Revenue from operations for the year was {Planted.TEXT}.",
        heading=f"Note 24: revenue of {Planted.HEADING}",
        file=f"%PDF-1.7\nRevenue {Planted.FILE}\n%%EOF\n".encode(),
    )
    certificate = await paper(
        org_id,
        "turnover_certificate",
        CERTIFICATE_NAME,
        words=f"Turnover, average of three years: {Planted.SHEET_TEXT}.",
        sheet=f"Average {Planted.SHEET_NAME}",
        page=None,
    )

    cited_requirement = await requirement(bid, "MON-001")
    cited = await check_reading(
        bid,
        cited_requirement,
        MET,
        cites=[accounts, certificate],
        says=f"TenderOS: turnover averaged {Planted.SENTENCE}.",
        asks=f"Is {Planted.QUESTION} counted before tax?",
    )
    await change(
        cited, uuid.UUID(read.admin_user_id), reason=f"The three years add to {Planted.REASON}."
    )
    read_requirement = await requirement(bid, "MON-002", mandatory=False)
    only_read = await check_reading(
        bid,
        read_requirement,
        NOT_MET,
        read=[accounts],
        says=f"TenderOS: nothing shows it, though turnover was {Planted.READ_SENTENCE}.",
        asks=f"Would {Planted.READ_QUESTION} do instead?",
    )

    async with UnitOfWork() as uow:
        for link_id in await uow.compliance.list_evidence_link_ids_for_compliance_entry(cited):
            await uow.proposal.link_claim_evidence(uuid.UUID(read.claim_id), link_id)
        await uow.commit()
    # Projected and evaluated again with the new rows in, so the graph and
    # readiness reads answer over them too.
    await mark_chunks_read(tender_id)
    await project_and_review(tender_id)
    await readiness_service.evaluate_readiness(tender_id)

    return MoneyWorld(
        read=read,
        accounts=accounts,
        certificate=certificate,
        cited_answer=str(cited),
        cited_requirement=str(cited_requirement),
        read_answer=str(only_read),
        read_requirement=str(read_requirement),
    )
