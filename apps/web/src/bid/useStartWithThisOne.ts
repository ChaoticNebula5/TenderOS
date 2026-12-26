import { useEffect, useState } from "react";
import {
  getRequirement,
  listCompliance,
  listPricingFindings,
  listRedteamFindings,
  listRequirements,
} from "../api/client";
import type {
  ComplianceResponse,
  GateResponse,
  GateType,
  PricingFindingResponse,
  RedteamFindingResponse,
  RequirementResponse,
  SourceCitation,
} from "../api/client";
import type { PillTone } from "../components/ui/Pill";
import { capital, countWord } from "../home/homeWords";
import { TONE_COLOUR, describeStatus } from "../status/statusMap";
import type { Row } from "./bidWords";
import type { SignOffNow } from "./signOffNow";
import { liveSummary } from "./trail";

// "Start with this one": the item a person who can decide the open review
// should look at first. Which item, and what is said of it, is worked out by
// the pure functions below; the hook only makes the reads (none to three,
// by the review) and drops an answer that comes late.
//
// The words never promise more than the reads show:
// - "It can stop the sign-off" is said only of a mandatory requirement whose
//   answer blocks the sign-off by the api's own rule (readiness_service.py):
//   no answer, not reviewed, clarification needed, no evidence, or not met.
//   A partly met answer and an optional requirement do not block.
// - The compliance panel never says the sign-off is clear. A met answer with
//   no valid evidence also blocks, and the page does not read that.

interface Pilled {
  tone: PillTone;
  label: string;
}

export type StartWith =
  // The tender's own sentence, then the answer or the check.
  | {
      kind: "requirement";
      heading: string;
      requirementId: string;
      pill: Pilled | null;
      // "REQ-014, mandatory. Nothing in your library names a subcontractor."
      words: string;
    }
  | { kind: "finding"; heading: string; pill: Pilled | null; words: string }
  // The sign-off's first blocker, in the api's words. more: "And two more on
  // the sign-off page", a link to it.
  | { kind: "blocker"; heading: string; words: string; more: string | null }
  // The team: counts, not a role.
  | { kind: "counts"; heading: string; rows: Row[] }
  // No such item: what is known instead.
  | { kind: "clear"; words: string };

const HEADING = "Start with this one.";

// The answers that block the sign-off on a mandatory requirement, beside
// "no answer at all".
const BLOCKING: ReadonlySet<string> = new Set([
  "not_reviewed",
  "clarification_required",
  "evidence_unavailable",
  "non_compliant",
]);

const MET = "fully_compliant";

type Why = "blocks" | "blocks_approved" | "changed" | "reviewer" | "not_met";

export interface CompliancePick {
  requirement: RequirementResponse;
  entry: ComplianceResponse | null;
  why: Why;
}

// The answer to start with, in the order the api lists the requirements: a
// mandatory one that blocks the sign-off (one not approved first); then one
// whose requirement changed after it was answered; then one a reviewer
// decided that is not approved; then the first that is not met and not
// approved. Null when there is none. A requirement set aside is not looked at.
export function pickCompliance(
  requirements: readonly RequirementResponse[],
  entries: readonly ComplianceResponse[],
): CompliancePick | null {
  const live = requirements.filter((one) => one.rejected_at === null);
  const entryOf = new Map(entries.map((entry) => [entry.requirement_id, entry]));
  const pairs = live.map((requirement) => ({
    requirement,
    entry: entryOf.get(requirement.id) ?? null,
  }));

  const blocking = pairs.filter(
    ({ requirement, entry }) =>
      requirement.mandatory && (entry === null || BLOCKING.has(entry.status)),
  );
  const open = blocking.find(({ entry }) => entry === null || !entry.human_approved);
  if (open !== undefined) return { ...open, why: "blocks" };
  if (blocking.length > 0) return { ...blocking[0], why: "blocks_approved" };

  const changed = pairs.find(
    ({ entry }) => entry !== null && entry.requirement_changed_at !== null,
  );
  if (changed !== undefined) return { ...changed, why: "changed" };

  const reviewer = pairs.find(
    ({ entry }) => entry !== null && entry.decided_by === "reviewer" && !entry.human_approved,
  );
  if (reviewer !== undefined) return { ...reviewer, why: "reviewer" };

  const notMet = pairs.find(
    ({ entry }) => entry !== null && entry.status !== MET && !entry.human_approved,
  );
  return notMet === undefined ? null : { ...notMet, why: "not_met" };
}

const COMPLIANCE_HEADING: Readonly<Record<Why, string>> = {
  blocks: `${HEADING} It can stop the sign-off.`,
  blocks_approved: "This one can still stop the sign-off. It is approved as it stands.",
  changed: `${HEADING} Its requirement changed after it was answered.`,
  reviewer: `${HEADING} A reviewer changed it, and it is not approved yet.`,
  not_met: HEADING,
};

function requirementWords(requirement: RequirementResponse, more: string | null): string {
  const which = `${requirement.display_code}, ${requirement.mandatory ? "mandatory" : "optional"}.`;
  return more === null || more.trim() === "" ? which : `${which} ${more.trim()}`;
}

export function complianceStart(
  requirements: readonly RequirementResponse[],
  entries: readonly ComplianceResponse[],
): StartWith {
  const pick = pickCompliance(requirements, entries);
  if (pick === null) {
    // Of the answers the pick looked at: one whose requirement was set aside
    // is not among them, and is not spoken for here.
    const live = new Set(requirements.filter((one) => one.rejected_at === null).map((r) => r.id));
    const allMet = entries
      .filter((entry) => live.has(entry.requirement_id))
      .every((entry) => entry.status === MET);
    return {
      kind: "clear",
      words: allMet ? "Every answer is met." : "Every answer is met or approved.",
    };
  }
  const { requirement, entry, why } = pick;
  const status = entry === null ? null : describeStatus("compliance", entry.status);
  return {
    kind: "requirement",
    heading: COMPLIANCE_HEADING[why],
    requirementId: requirement.id,
    pill:
      status === null
        ? { tone: "neutral", label: "No answer" }
        : { tone: TONE_COLOUR[status.tone], label: status.label },
    words: requirementWords(requirement, entry?.reasoning_summary ?? null),
  };
}

// The first mandatory requirement that failed its check against the page.
// With none: every one passed, unless some are not checked yet (an edited
// requirement goes back to not checked).
export function requirementsStart(requirements: readonly RequirementResponse[]): StartWith {
  const mandatory = requirements.filter((one) => one.rejected_at === null && one.mandatory);
  const failed = mandatory.find((one) => !one.verified && one.verification_checked_at !== null);
  if (failed !== undefined) {
    return {
      kind: "requirement",
      heading: `${HEADING} TenderOS could not match it to its page.`,
      requirementId: failed.id,
      pill: null,
      words: requirementWords(failed, null),
    };
  }
  const unchecked = mandatory.filter(
    (one) => !one.verified && one.verification_checked_at === null,
  ).length;
  if (unchecked === 0)
    return { kind: "clear", words: "Every mandatory requirement passed its check." };
  return {
    kind: "clear",
    words:
      unchecked === 1
        ? "One mandatory requirement is not checked against its page yet."
        : `${capital(countWord(unchecked))} mandatory requirements are not checked against their page yet.`,
  };
}

const severityPill = (severity: string): Pilled => {
  const { tone, label } = describeStatus("severity", severity);
  return { tone: TONE_COLOUR[tone], label };
};

// The first open critical finding, else the first open one.
export function pricingStart(findings: readonly PricingFindingResponse[]): StartWith {
  const open = findings.filter((one) => !one.resolved);
  const first = open.find((one) => one.severity === "critical") ?? open[0];
  if (first === undefined) return { kind: "clear", words: "No open findings." };
  return {
    kind: "finding",
    heading: HEADING,
    pill: severityPill(first.severity),
    words: first.note,
  };
}

// The first open critical finding, else the first major.
export function finalCheckStart(findings: readonly RedteamFindingResponse[]): StartWith {
  const open = findings.filter((one) => !one.resolved);
  const first =
    open.find((one) => one.severity === "critical") ?? open.find((one) => one.severity === "major");
  if (first === undefined) {
    return {
      kind: "clear",
      words: open.length === 0 ? "No open findings." : "No critical or major finding is open.",
    };
  }
  return {
    kind: "finding",
    heading: HEADING,
    pill: severityPill(first.severity),
    words: first.finding_text,
  };
}

// From the page's own answer about the sign-off: no read here. The panel is
// shown only for a report about the bid as it is (bidWords.ts).
export function signOffStart(signOff: SignOffNow | null): StartWith | null {
  if (signOff?.kind !== "current") return null;
  const { blockers } = signOff;
  if (blockers.length === 0) return { kind: "clear", words: "Nothing blocks the sign-off." };
  const others = blockers.length - 1;
  return {
    kind: "blocker",
    heading: HEADING,
    words: blockers[0].message,
    more: others === 0 ? null : `And ${countWord(others)} more on the sign-off page`,
  };
}

// The team: finding the first role with nobody would take a read for each
// role, so the panel has the review's counts, as they are now.
export function teamStart(
  gates: readonly GateResponse[],
  open: Parameters<typeof liveSummary>[2],
): StartWith | null {
  const now = liveSummary("resource_selection", gates, open);
  if (now === null) return null;
  const rows: Row[] = [{ label: "Roles", value: String(now.role_count) }];
  if (now.unselected_role_count != null) {
    rows.push({ label: "Roles with nobody", value: String(now.unselected_role_count) });
  }
  if (now.archived_selected_count != null) {
    rows.push({
      label: "People selected who are now archived",
      value: String(now.archived_selected_count),
    });
  }
  return { kind: "counts", heading: "The team as it stands", rows };
}

export interface StartWithNow {
  // Null while it is read, and when the read failed.
  start: StartWith | null;
  // The tender's sentence for a requirement: its first citation.
  citation: SourceCitation | null;
  failed: boolean;
  readAgain: () => void;
}

interface Read {
  start: StartWith | null;
  citation: SourceCitation | null;
  failed: boolean;
}

const WAITING: Read = { start: null, citation: null, failed: false };

async function readFor(bidId: string, gateType: GateType): Promise<StartWith | null> {
  switch (gateType) {
    case "compliance_review": {
      const [requirements, entries] = await Promise.all([
        listRequirements(bidId),
        listCompliance(bidId),
      ]);
      return complianceStart(requirements, entries);
    }
    case "requirement_review":
      return requirementsStart(await listRequirements(bidId));
    case "commercial_approval":
      return pricingStart(await listPricingFindings(bidId));
    case "finding_resolution":
      return finalCheckStart(await listRedteamFindings(bidId));
    default:
      return null;
  }
}

// `counts`: the review's live counts as text. The panel is read when the
// review shows, and again only when these change.
export function useStartWithThisOne(
  bidId: string,
  gateType: GateType,
  gates: readonly GateResponse[] | null,
  open: Parameters<typeof liveSummary>[2],
  counts: string,
  signOff: SignOffNow | null,
): StartWithNow {
  const [read, setRead] = useState<Read>(WAITING);
  const [again, setAgain] = useState(0);
  // The two that need no read are worked out as the page draws.
  const local =
    gateType === "final_readiness"
      ? signOffStart(signOff)
      : gateType === "resource_selection"
        ? teamStart(gates ?? [], open)
        : undefined;

  useEffect(() => {
    if (local !== undefined) return;
    let here = true;
    setRead(WAITING);
    void (async () => {
      try {
        const start = await readFor(bidId, gateType);
        if (!here) return;
        if (start?.kind !== "requirement") return setRead({ start, citation: null, failed: false });
        // The item is known already. If only the tender's sentence cannot be
        // read, the panel shows the item without it.
        const citation = await getRequirement(start.requirementId).then(
          (detail) => detail.citations?.[0] ?? null,
          () => null,
        );
        if (here) setRead({ start, citation, failed: false });
      } catch {
        if (here) setRead({ start: null, citation: null, failed: true });
      }
    })();
    return () => {
      here = false;
    };
    // `local` is undefined or not for the whole life of one review's panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bidId, gateType, counts, again]);

  if (local !== undefined) {
    return { start: local, citation: null, failed: false, readAgain: () => {} };
  }
  return { ...read, readAgain: () => setAgain((n) => n + 1) };
}
