import { useEffect, useState } from "react";
import {
  getRequirement,
  listCompliance,
  listPricingFindings,
  listRedteamFindings,
  listRequirements,
} from "../api/client";
import type {
  ComplianceBlock,
  ComplianceNeedsLook,
  ComplianceResponse,
  GateResponse,
  GateType,
  PricingFindingResponse,
  RedteamFindingResponse,
  RequirementNeedsLook,
  RequirementResponse,
  SourceCitation,
} from "../api/client";
import { closedToStart } from "../compliance/closedAnswerWords";
import { isClosed } from "../compliance/closedAnswers";
import type { PillTone } from "../components/ui/Pill";
import { countWord } from "../home/homeWords";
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
// - That an answer can stop the sign-off is said only when the api says that
//   it blocks (ComplianceResponse.blocks), and of a mandatory requirement
//   with no answer at all, which nothing can say it of but this file.
// - The compliance panel never says the sign-off is clear: the answers are
//   only a part of what the sign-off looks at.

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
      // The answer is closed to this person, and a colleague can do this with it.
      // The panel says who, from the role table.
      colleague?: "answer" | "change";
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

const NO_PROOF: ComplianceBlock = "compliant_decision_without_valid_evidence";

// The blocks that come before every other reason. The other two, a change of
// the words and an answer opened again, are reasons to look as well, and have
// their own heading below.
const FIRST: ReadonlySet<ComplianceBlock> = new Set<ComplianceBlock>([
  "unresolved_mandatory_requirement",
  "mandatory_requirement_not_met",
  NO_PROOF,
]);

const MET = "fully_compliant";

type Why = "blocks" | "blocks_approved" | "no_proof" | "changed" | "reviewer" | "not_met";

// Why an answer needs a person, in the order the api puts them.
const LOOKS: readonly (readonly [ComplianceNeedsLook, Why])[] = [
  ["wording_changed", "changed"],
  ["opened_again", "reviewer"],
  ["not_met", "not_met"],
];

export interface CompliancePick {
  requirement: RequirementResponse;
  entry: ComplianceResponse | null;
  why: Why;
}

// The answer to start with, in the order the api lists the requirements: one
// that blocks the sign-off (one not approved first); then one whose
// requirement changed after it was answered; then a reviewer's that was opened
// again; then the first that is not met and not approved. What blocks and what
// needs a look is the api's to say. Null when there is none. A requirement set
// aside is not looked at.
//
// Nobody is sent to an answer that is closed to them: one of those is picked only
// when there is nothing else, and its words say who can answer it.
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
  return firstOf(pairs.filter(({ entry }) => !isClosed(entry))) ?? firstOf(pairs);
}

function firstOf(pairs: readonly Omit<CompliancePick, "why">[]): CompliancePick | null {
  const blocking = pairs.filter(({ requirement, entry }) =>
    entry === null ? requirement.mandatory : entry.blocks.some((one) => FIRST.has(one)),
  );
  const open = blocking.find(({ entry }) => entry === null || !entry.human_approved);
  const first = open ?? blocking.at(0);
  if (first !== undefined) {
    if (first.entry?.blocks.includes(NO_PROOF)) return { ...first, why: "no_proof" };
    return { ...first, why: open === undefined ? "blocks_approved" : "blocks" };
  }

  for (const [look, why] of LOOKS) {
    const found = pairs.find(({ entry }) => entry?.needs_look === look);
    if (found !== undefined) return { ...found, why };
  }
  return null;
}

const WAITS = "This one waits for somebody else.";

const COMPLIANCE_HEADING: Readonly<Record<Why, string>> = {
  blocks: `${HEADING} It can stop the sign-off.`,
  blocks_approved: "This one can still stop the sign-off. It is approved as it stands.",
  // Met or partly met by its own words, so the heading says what is wrong.
  no_proof: `${HEADING} None of its proof counts now, and that can stop the sign-off.`,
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
  const start: StartWith & { kind: "requirement" } = {
    kind: "requirement",
    heading: COMPLIANCE_HEADING[why],
    requirementId: requirement.id,
    pill:
      status === null
        ? { tone: "neutral", label: "No answer" }
        : { tone: TONE_COLOUR[status.tone], label: status.label },
    words: requirementWords(requirement, entry?.reasoning_summary ?? null),
  };
  if (entry === null || !isClosed(entry)) return start;
  const words = requirementWords(requirement, closedToStart(entry));
  // One that needs nobody has its answer already, and its heading is true as it is.
  if (entry.needs_look === null) return { ...start, words, colleague: "change" };
  const stops = entry.blocks.length > 0 ? " It can stop the sign-off." : "";
  return { ...start, heading: `${WAITS}${stops}`, words, colleague: "answer" };
}

// Why a requirement needs a look, in words. The api says which.
const NEEDS_LOOK_WORDS: Readonly<Record<RequirementNeedsLook, string>> = {
  not_on_page: "The page says something else.",
  not_mandatory_on_page: "The page does not say you must.",
  did_not_match: "TenderOS could not match it to its page.",
  not_checked: "TenderOS could not check it.",
  source_changed: "What it was read from has changed.",
};

// The first requirement that needs a look, in the order the api lists them.
// The api decides which do (needs_look), so one a person has looked at since
// is passed over here exactly when the count beside it leaves it out.
export function requirementsStart(requirements: readonly RequirementResponse[]): StartWith {
  for (const one of requirements) {
    if (one.needs_look == null) continue;
    return {
      kind: "requirement",
      heading: `${HEADING} ${NEEDS_LOOK_WORDS[one.needs_look]}`,
      requirementId: one.id,
      pill: null,
      words: requirementWords(one, null),
    };
  }
  return { kind: "clear", words: "No requirement needs a look." };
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
