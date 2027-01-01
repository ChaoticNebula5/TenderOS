import type {
  ComplianceBlock,
  ComplianceDecisionKind,
  ComplianceLastDecision,
  ComplianceResponse,
  ComplianceTraceResponse,
  EvidenceTraceResponse,
  GateResponse,
  MoneyPaperRead,
  PermissionAction,
  RequirementDetailResponse,
  RolePermissionsResponse,
} from "../api/client";
import type { Actions } from "../home/bidState";
import {
  ASHA,
  VIEW,
  decidedReview,
  openReview,
  requirement,
  signOffSentBack,
} from "../requirements/testRequirements";
import { rowsOf } from "./answers";
import type { AnswerMode, AnswerRow } from "./answers";
import type { Reader } from "./answerWords";
import type { ComplianceGate } from "./pageMoment";

// Tests only: requirements with their answers, as the api serves the two. Every
// value is made up. What an answer needs and blocks goes with the rest of it as
// domain/compliance_look.py has it, so no test stands on an answer that cannot
// be. An answer is TenderOS's and nobody has confirmed it, unless a test says
// otherwise.

export { ASHA, NOW, VIEW, VIKRAM, some } from "../requirements/testRequirements";

// As the api writes a time, with its six decimals.
export const ANSWERED_AT = "2026-12-19T05:10:00.123456Z";
export const DECIDED_AT = "2026-12-19T09:00:00.654321Z";
export const CHANGED_AT = "2026-12-21T04:00:00.111222Z";

export interface Pair {
  one: RequirementDetailResponse;
  entry: ComplianceResponse | null;
}

// ------------------------------------------------------------ one answer

export type Status =
  | "fully_compliant"
  | "partially_compliant"
  | "non_compliant"
  | "evidence_unavailable"
  | "clarification_required";

const isMetInSomeWay = (status: string) =>
  status === "fully_compliant" || status === "partially_compliant";

function blockOf(status: string, mandatory: boolean): ComplianceBlock[] {
  if (!mandatory || isMetInSomeWay(status)) return [];
  return [
    status === "non_compliant"
      ? "mandatory_requirement_not_met"
      : "unresolved_mandatory_requirement",
  ];
}

export function answered(
  code: string,
  status: Status = "fully_compliant",
  entry: Partial<ComplianceResponse> = {},
  one: Partial<RequirementDetailResponse> = {},
): Pair {
  const its = requirement(code, { compliance_checked: true, ...one });
  const reason = `TenderOS says why of ${code}.`;
  return {
    one: its,
    entry: {
      id: `a-${code}`,
      requirement_id: its.id,
      status,
      reasoning_summary: reason,
      automated_status: status,
      automated_reasoning_summary: reason,
      automated_lowered_because: null,
      question: null,
      money_papers: [],
      answer_closed: false,
      latest_closed: false,
      question_closed: false,
      decided_by: "analysis",
      confidence: 0.9,
      human_approved: false,
      needs_look: status === "fully_compliant" ? null : "not_met",
      blocks: blockOf(status, its.mandatory),
      last_decision: null,
      requirement_changed_at: null,
      analysis_for_current_wording: true,
      last_evaluated_at: ANSWERED_AT,
      updated_at: ANSWERED_AT,
      ...entry,
    },
  };
}

export const unchecked = (code: string, one: Partial<RequirementDetailResponse> = {}): Pair => ({
  one: requirement(code, one),
  entry: null,
});

type Who = { id: string; name: string | null };

export const decision = (
  what: ComplianceDecisionKind = "confirmed",
  by: Who = ASHA,
  at = DECIDED_AT,
): ComplianceLastDecision => ({ what, user_id: by.id, display_name: by.name, at });

// Somebody said yes to it, so it needs nobody. What it blocks stays.
export const confirmed = ({ one, entry }: Pair, by: Who = ASHA): Pair => ({
  one,
  entry: {
    ...entry!,
    human_approved: true,
    needs_look: null,
    last_decision: decision("confirmed", by),
    updated_at: DECIDED_AT,
  },
});

interface Theirs {
  by?: Who;
  // Their own words.
  why?: string;
  // What TenderOS says beside it.
  tenderos?: Status;
  // No proof that counts stands behind it.
  noProof?: boolean;
}

const NO_VALID = "compliant_decision_without_valid_evidence";

// In the api's order: what the answer blocks with, that somebody has to look, and
// that no proof counts.
const withLook = (
  blocks: readonly ComplianceBlock[],
  look: "compliance_decision_predates_edit" | "reopened_compliance_decision",
): ComplianceBlock[] => {
  const own = blocks.filter((block) => block !== NO_VALID && !/predates|reopened/.test(block));
  return [...own, look, ...blocks.filter((block) => block === NO_VALID)];
};

function theirs(
  code: string,
  status: Status,
  { by = ASHA, why = `A person says why of ${code}.`, tenderos = "non_compliant" }: Theirs,
): Partial<ComplianceResponse> {
  return {
    status,
    reasoning_summary: why,
    decided_by: "reviewer",
    automated_status: tenderos,
    human_approved: true,
    needs_look: null,
    last_decision: decision("changed", by),
    updated_at: DECIDED_AT,
  };
}

// A person's own answer, in effect.
export function changed(
  code: string,
  status: Status,
  facts: Theirs = {},
  one: Partial<RequirementDetailResponse> = {},
): Pair {
  const before = answered(code, status, theirs(code, status, facts), one);
  return facts.noProof === true ? withoutProof(before) : before;
}

// TenderOS has answered again since a person did, and it is not what it said
// then.
export function openedAgain(
  code: string,
  status: Status,
  facts: Theirs = {},
  one: Partial<RequirementDetailResponse> = {},
): Pair {
  const before = changed(code, status, { tenderos: "partially_compliant", ...facts }, one);
  return {
    one: before.one,
    entry: {
      ...before.entry!,
      human_approved: false,
      needs_look: "opened_again",
      blocks: withLook(before.entry!.blocks, "reopened_compliance_decision"),
    },
  };
}

// The requirement's words changed after it was answered. `answers`: TenderOS
// has answered the new ones.
export function reworded(
  { one, entry }: Pair,
  { by = ASHA, answers = false }: { by?: Who | null; answers?: boolean } = {},
): Pair {
  return {
    one: {
      ...one,
      last_review:
        by === null
          ? null
          : { what: "changed", user_id: by.id, display_name: by.name, at: CHANGED_AT },
    },
    entry: {
      ...entry!,
      human_approved: false,
      needs_look: "wording_changed",
      blocks: withLook(entry!.blocks, "compliance_decision_predates_edit"),
      requirement_changed_at: CHANGED_AT,
      analysis_for_current_wording: answers,
    },
  };
}

// What an answer blocks once somebody has decided it, by what it rests on.
export function blocksOnce(
  status: string,
  mandatory: boolean,
  evidence: readonly EvidenceTraceResponse[],
): ComplianceBlock[] {
  const counts = evidence.some((one) => one.verified && one.validity_status === "valid");
  return isMetInSomeWay(status) && !counts ? [NO_VALID] : blockOf(status, mandatory);
}

// Met or partly met, and nothing behind it counts any more, or ever did.
export const withoutProof = ({ one, entry }: Pair): Pair => ({
  one,
  entry: { ...entry!, blocks: [...entry!.blocks, NO_VALID] },
});

// ------------------------------------------------------------ money papers

export const ACCOUNTS = "Audited accounts 2025-26";
export const GUARANTEE = "Bank guarantee 2026";

// One that was read for both of an answer's sides and named as proof of neither.
export const paper = (
  name = ACCOUNTS,
  facts: Partial<Omit<MoneyPaperRead, "name">> = {},
): MoneyPaperRead => ({
  document_id: `d-${name}`,
  name,
  kind: "audited_accounts",
  in_effect: true,
  read_for_latest: true,
  cited: false,
  cited_by_latest: false,
  ...facts,
});

export const CITED = { cited: true, cited_by_latest: true };
// TenderOS read it for its newer answer, after a person gave theirs.
export const LATEST_ONLY = { in_effect: false };
// It was read for what a person's answer goes by, and not since.
export const IN_EFFECT_ONLY = { read_for_latest: false };

// Written after reading them, as the api serves it to somebody who may open them.
export const wroteAfter = ({ one, entry }: Pair, ...papers: MoneyPaperRead[]): Pair => ({
  one,
  entry: { ...entry!, money_papers: papers.length === 0 ? [paper()] : papers },
});

// The same to somebody who may not (domain/services/closed_answers.py).
export const closedEntry = (entry: ComplianceResponse): ComplianceResponse => {
  const answer = entry.money_papers.some((each) => each.in_effect);
  const latest = entry.money_papers.some((each) => each.read_for_latest);
  return {
    ...entry,
    answer_closed: answer,
    latest_closed: latest,
    question_closed: latest && entry.question !== null,
    ...(answer && { reasoning_summary: null }),
    ...(latest && { automated_reasoning_summary: null, question: null }),
  };
};

export function closed(pair: Pair, ...papers: MoneyPaperRead[]): Pair {
  const { one, entry } = wroteAfter(pair, ...papers);
  return { one, entry: closedEntry(entry!) };
}

// ------------------------------------------------------------ many of them

export const met = (count: number, prefix = "TECH"): Pair[] =>
  Array.from({ length: count }, (_, at) =>
    answered(`${prefix}-${String(at + 1).padStart(3, "0")}`),
  );

export const rowsFrom = (pairs: readonly Pair[], mode: AnswerMode = "change"): AnswerRow[] =>
  rowsOf(
    pairs.map(({ one }) => one),
    pairs.flatMap(({ entry }) => (entry === null ? [] : [entry])),
    mode,
  );

export const rowOf = (pair: Pair, mode: AnswerMode = "change"): AnswerRow =>
  rowsFrom([pair], mode)[0];

// ------------------------------------------------------------ the proof

export const proof = (overrides: Partial<EvidenceTraceResponse> = {}): EvidenceTraceResponse => ({
  evidence_link_id: "link-1",
  source_kind: "capability",
  excerpt: "We have run interlocking works on two metro lines since 2019.",
  verified: true,
  validity_status: "valid",
  knowledge_item_id: "k-1",
  knowledge_item_title: "Signalling capability",
  document_id: "id-capability.pdf",
  document_filename: "Capability_statement.pdf",
  document_kind: "capability_statement",
  page_num: 3,
  page_count: 20,
  sheet_name: null,
  heading_path: [],
  valid_until: null,
  past_project: null,
  text_withheld: false,
  text_restricted_to: null,
  contact_details_masked: false,
  no_longer_in_file: false,
  document_superseded: false,
  ...overrides,
});

export const traceFor = (
  { one, entry }: Pick<AnswerRow, "one" | "entry">,
  evidence: EvidenceTraceResponse[] = [proof()],
  // TenderOS's latest, where that is another.
  automated: EvidenceTraceResponse[] = evidence,
): ComplianceTraceResponse => ({
  requirement_id: one.id,
  requirement_text: one.requirement_text,
  compliance_entry_id: entry!.id,
  status: entry!.status,
  reasoning_summary: entry!.reasoning_summary,
  human_approved: entry!.human_approved,
  evidence,
  automated_status: entry!.automated_status,
  automated_reasoning_summary: entry!.automated_reasoning_summary,
  decided_by: entry!.decided_by,
  automated_evidence: automated,
  money_papers: entry!.money_papers,
  answer_closed: entry!.answer_closed,
  latest_closed: entry!.latest_closed,
  updated_at: entry!.updated_at,
});

// ------------------------------------------------------------ the review

const ITS: Partial<GateResponse> = {
  gate_id: "g-compliance",
  gate_type: "compliance_review",
  summary: { compliance_entry_count: 0, pending_count: 0, high_risk_count: 0 },
};

export const openCompliance = (overrides: Partial<ComplianceGate> = {}): ComplianceGate =>
  openReview({ ...ITS, ...overrides } as never) as unknown as ComplianceGate;

export const decidedCompliance = (
  how?: Parameters<typeof decidedReview>[0],
  overrides: Omit<NonNullable<Parameters<typeof decidedReview>[1]>, "gate_type" | "summary"> = {},
): ComplianceGate =>
  decidedReview(how, { ...ITS, ...overrides } as never) as unknown as ComplianceGate;

export const signOffBackToCompliance = (
  notes = "Look at the certificates.",
  overrides: Partial<GateResponse> = {},
): GateResponse =>
  signOffSentBack(notes, {
    decision_payload: { decision: "request_changes", notes, send_back_to: "compliance" },
    ...overrides,
  } as never);

// ------------------------------------------------------------ people

export const READER: Reader = { myId: ASHA.id, view: VIEW };

// The api's role table, as far as this page reads it (domain/policies/rbac.py).
const ANSWERS: PermissionAction = "approve_compliance";
const REVIEWS: PermissionAction = "review_requirements";
const PEOPLES: PermissionAction = "manage_people_records";
const COMPANYS: PermissionAction = "manage_company_papers";
const MONEY: PermissionAction = "view_money_papers";
export const ROLES: RolePermissionsResponse[] = [
  { role: "bid_manager", actions: [REVIEWS, ANSWERS, PEOPLES, COMPANYS, MONEY] },
  { role: "solution_architect", actions: [REVIEWS, ANSWERS, PEOPLES, COMPANYS] },
  { role: "talent_reviewer", actions: [PEOPLES] },
  { role: "commercial_reviewer", actions: [MONEY] },
  { role: "proposal_writer", actions: [REVIEWS] },
  { role: "approver", actions: [ANSWERS, MONEY] },
  { role: "admin", actions: [REVIEWS, ANSWERS, PEOPLES, COMPANYS, MONEY] },
];
// Of a sentence about reading, and of one about answering.
export const WHO_READS = "A bid manager, a commercial reviewer, an approver or an admin";
export const WHO_ANSWERS = "A bid manager, an approver or an admin";
export const actionsOf = (role: string): PermissionAction[] =>
  ROLES.find((one) => one.role === role)!.actions;
export const can = (role: string): Actions => new Set(actionsOf(role));
