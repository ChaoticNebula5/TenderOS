"""The proof a bid's compliance answers rest on, judged as it is today.

One read for everything that asks whether an answer has proof that counts:
the readiness report, the compliance review's counts, the compliance
responses and confirming many at once. Two statements however many answers,
and what counts is domain/compliance_look.py's link_counts.
"""

import uuid
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from datetime import date

from tenderos_backend.core.evidence_validity import ItemValidity, today_utc
from tenderos_backend.db.repositories.compliance import ProofLink
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.compliance_look import link_counts


@dataclass(frozen=True)
class AnswersProof:
    """What each answer in effect rests on, with every library item among it
    judged for one day."""

    links: Mapping[uuid.UUID, list[ProofLink]]
    live: Mapping[uuid.UUID, ItemValidity]

    def has_valid(self, compliance_entry_id: uuid.UUID) -> bool:
        """Whether anything this answer rests on counts. One that was not
        asked for rests on nothing here."""
        return any(link_counts(link, self.live) for link in self.links.get(compliance_entry_id, []))


async def proof_in_effect(
    uow: UnitOfWork, compliance_entry_ids: Collection[uuid.UUID], today: date | None = None
) -> AnswersProof:
    """The proof these answers rest on now.

    A link's stored signals are as of the last evaluation that cited it, and
    nothing rewrites them when its item is archived, its date passes or its
    profile review changes. So a link with a library item counts only if the
    item does today (core/evidence_validity.py); a document excerpt has no
    item and keeps its stored values (plan items 89 and 91)."""
    links = await uow.compliance.list_proof_in_effect(compliance_entry_ids)
    live = await uow.knowledge.item_validity(
        (
            link.knowledge_item_id
            for proof in links.values()
            for link in proof
            if link.knowledge_item_id is not None
        ),
        today or today_utc(),
    )
    return AnswersProof(links=links, live=live)
