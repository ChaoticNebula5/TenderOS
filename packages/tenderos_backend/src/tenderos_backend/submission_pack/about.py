"""internal-about-this-pack.txt: what the pack is, for the bid team only.

People may send the zip on as it is, so the file says on its first line
that it is internal and is to be left out. It holds, in this order (plan
section 3): that line; the bid; the state against the sign-off (D6, D7);
the sign-off's readiness, as "Ready" or a count of waived blockers; each
section and whether a person edited it (D8); the gaps; every other entry
with its size and SHA-256; and, when the pack holds a résumé, that résumés
are as uploaded, contact details included.

What it never holds: the waiver's reason (it stays in TenderOS, where the
sign-off records it), the build's time and who built it (the API and the
download's file name carry those, and leaving them out keeps the same bid
state giving the same bytes, D16). UTF-8, LF line endings.
"""

import uuid

from tenderos_backend.core.ist import ist_date
from tenderos_backend.db.models.submission_pack import (
    PACK_CHANGED_SINCE_SIGN_OFF,
    PACK_NOT_SIGNED_OFF,
    PACK_SIGN_OFF_UNRECORDED,
    PACK_SIGNED_OFF,
)
from tenderos_backend.submission_pack import names, words
from tenderos_backend.submission_pack.basis import PackState
from tenderos_backend.submission_pack.documents import left_out_note
from tenderos_backend.submission_pack.inputs import PackInputs, SignOff
from tenderos_backend.submission_pack.reader import SECTION_ORDER
from tenderos_backend.submission_pack.text import Cleaner

FIRST_LINE = "For your team. This file is not part of the submission: leave it out when you submit."
RESUMES_AS_UPLOADED = "Résumés are included as uploaded, with their contact details."
NOT_RECORDED = "Not recorded"
FORMER_USER = "a person no longer in TenderOS"


def _when_and_who(sign_off: SignOff) -> str:
    who = sign_off.decided_by_name or FORMER_USER
    if sign_off.decided_at is None:
        return f"by {who}"
    return f"on {words.day_text(ist_date(sign_off.decided_at))} by {who}"


def state_line(state: PackState, inputs: PackInputs) -> list[str]:
    sign_off = inputs.sign_off
    if state.state == PACK_NOT_SIGNED_OFF or sign_off is None:
        lines = ["NOT SIGNED OFF: built before the sign-off."]
        if inputs.earlier_sign_off:
            lines.append("An earlier run was signed off.")
        return lines
    signed = f"Signed off {_when_and_who(sign_off)}."
    if state.state == PACK_SIGNED_OFF:
        return [f"{signed} Nothing in this pack has changed since."]
    if state.state == PACK_CHANGED_SINCE_SIGN_OFF:
        return [
            f"CHANGED SINCE THE SIGN-OFF. {signed} These differ from what was signed off: "
            f"{', '.join(state.changed_files)}."
        ]
    assert state.state == PACK_SIGN_OFF_UNRECORDED
    if sign_off.basis is None:
        return [
            f"{signed} TenderOS did not yet record what a sign-off covers, so this pack "
            "cannot say whether anything changed since."
        ]
    return [
        f"{signed} An earlier version of TenderOS recorded what was signed off, in a form "
        "this version cannot compare."
    ]


def readiness_line(sign_off: SignOff | None) -> str | None:
    if sign_off is None:
        return None
    if not sign_off.waived:
        return "Readiness at sign-off: Ready."
    count = sign_off.waived_count
    return f"Readiness at sign-off: {count} blocker{'' if count == 1 else 's'} waived at sign-off."


def about_file(
    inputs: PackInputs,
    state: PackState,
    entries: list[tuple[str, int, str]],
    stripped: int,
) -> bytes:
    """The file's bytes. `entries` is every other entry as (name, bytes,
    sha256) in the zip's order; `stripped` the build's Cleaner count."""
    clean = Cleaner().text  # its own: the pack's count is already final
    tender = inputs.tender
    lines = [FIRST_LINE, ""]
    lines += [
        f"Bid: {clean(tender.name)}",
        f"Tender number: {clean(tender.tender_number or NOT_RECORDED)}",
        f"Client: {clean(tender.client_name or NOT_RECORDED)}",
        "",
    ]
    lines += state_line(state, inputs)
    readiness = readiness_line(inputs.sign_off)
    if readiness:
        lines.append(readiness)
    lines.append("")

    lines.append("Proposal sections:")
    drafted = {section.section_name for section in inputs.sections}
    for section in inputs.sections:
        if not section.content.strip():
            how = "left out of proposal.docx: it has no text"
        elif section.status == "draft":
            how = "as TenderOS drafted it; no person has edited it"
        else:
            how = "edited by a person"
        lines.append(f"- {clean(section.section_name)}: {how}")
    if not inputs.sections:
        lines.append("- None drafted.")
    lines.append("")

    gaps = []
    for name in SECTION_ORDER:
        if name not in drafted:
            gaps.append(f"Section not drafted: {name}")
    listed: set[uuid.UUID] = set()
    for role in inputs.roles:
        for person in role.people:
            if person.resume is None and person.knowledge_item_id not in listed:
                listed.add(person.knowledge_item_id)
                gaps.append(f"No résumé on file for {clean(person.name)} ({clean(role.role_name)})")
    for item in inputs.items:
        if item.match is not None:
            note = left_out_note(item.match.on_this_bid, item.match.current)
            if note:
                gaps.append(f"{clean(item.name)}: {note}")
    if not inputs.workbooks:
        gaps.append(f"No current pricing workbook, so there is no {names.PRICING}/ folder")
    if stripped:
        gaps.append(
            f"Characters a document cannot hold were removed from {stripped} "
            f"text{'' if stripped == 1 else 's'}"
        )
    lines.append("Gaps:")
    lines += [f"- {gap}" for gap in gaps] or ["- None."]
    lines.append("")

    lines.append("Files in this pack (size in bytes, SHA-256):")
    lines += [f"- {name}  {size}  {sha256}" for name, size, sha256 in entries]
    # Not a gap: a fact about the résumés, said only when the pack has one.
    if any(name.startswith(f"{names.RESUMES}/") for name, _, _ in entries):
        lines += ["", RESUMES_AS_UPLOADED]
    return ("\n".join(lines) + "\n").encode("utf-8")
