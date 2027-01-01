import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import type {
  BidOpenGate,
  ComplianceBlock,
  ComplianceResponse,
  GateResponse,
  GateType,
  MoneyPaperRead,
  PricingFindingResponse,
  RedteamFindingResponse,
  RequirementDetailResponse,
  RequirementNeedsLook,
  RequirementResponse,
  ResourceSelectionGateResponse,
  ResourceSelectionSummary,
  SourceCitation,
} from "../api/client";
import type { SignOffNow } from "./signOffNow";
import { NO_COUNTS, blockers } from "./testSignOff";
import {
  complianceStart,
  finalCheckStart,
  pickCompliance,
  pricingStart,
  requirementsStart,
  signOffStart,
  teamStart,
  useStartWithThisOne,
} from "./useStartWithThisOne";

// "Start with this one": which item each review's panel picks and what it says
// of it (the pure functions), then how many reads the hook makes for each
// review, when it reads again, and what a failed read leaves.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    listRequirements: vi.fn(),
    listCompliance: vi.fn(),
    getRequirement: vi.fn(),
    listPricingFindings: vi.fn(),
    listRedteamFindings: vi.fn(),
  };
});

const listRequirements = vi.mocked(apiClient.listRequirements);
const listCompliance = vi.mocked(apiClient.listCompliance);
const getRequirement = vi.mocked(apiClient.getRequirement);
const listPricingFindings = vi.mocked(apiClient.listPricingFindings);
const listRedteamFindings = vi.mocked(apiClient.listRedteamFindings);

const WHEN = "2026-12-01T06:00:00Z";

// Requirement n has the code REQ-00n, so the order given is the code's order,
// which is the order the api lists them in.
function req(n: number, over: Partial<RequirementResponse> = {}): RequirementResponse {
  return {
    id: `req-${n}`,
    tender_id: "bid-1",
    display_code: `REQ-00${n}`,
    requirement_text: `Requirement ${n} of the tender.`,
    category: "technical",
    mandatory: true,
    source_chunk_id: `chunk-${n}`,
    confidence: 0.9,
    verified: true,
    verification_checked_at: WHEN,
    human_reviewed: true,
    rejected_at: null,
    created_at: WHEN,
    updated_at: WHEN,
    ...over,
  };
}

const optional = (n: number, over: Partial<RequirementResponse> = {}) =>
  req(n, { mandatory: false, ...over });

// The answer to requirement n. What it blocks and why it needs a look are the
// api's to say, so a test gives them: with neither, it needs nobody.
function answer(
  n: number,
  status: string,
  over: Partial<ComplianceResponse> = {},
): ComplianceResponse {
  return {
    id: `ans-${n}`,
    requirement_id: `req-${n}`,
    status,
    reasoning_summary: null,
    automated_status: status,
    automated_reasoning_summary: null,
    automated_lowered_because: null,
    question: null,
    money_papers: [],
    answer_closed: false,
    latest_closed: false,
    question_closed: false,
    decided_by: "analysis",
    confidence: 0.8,
    human_approved: false,
    needs_look: null,
    blocks: [],
    last_decision: null,
    requirement_changed_at: null,
    last_evaluated_at: WHEN,
    updated_at: WHEN,
    ...over,
  };
}

const met = (n: number, over: Partial<ComplianceResponse> = {}) =>
  answer(n, "fully_compliant", over);

// Not met, and nobody has approved it: on a requirement that blocks nothing.
const notMet = (n: number, status: string, over: Partial<ComplianceResponse> = {}) =>
  answer(n, status, { needs_look: "not_met", ...over });

// The answers that block the sign-off on a mandatory requirement, with the
// api's name for it. No answer at all is the fifth case.
const BLOCKING: [status: string, block: ComplianceBlock][] = [
  ["not_reviewed", "unresolved_mandatory_requirement"],
  ["clarification_required", "unresolved_mandatory_requirement"],
  ["evidence_unavailable", "unresolved_mandatory_requirement"],
  ["non_compliant", "mandatory_requirement_not_met"],
];
const BLOCKING_STATUSES = BLOCKING.map(([status]) => status);

// One of those, not approved; and approved as it stands, when it needs nobody
// and still blocks.
const stops = (n: number, status: string, over: Partial<ComplianceResponse> = {}) =>
  notMet(n, status, { blocks: [new Map(BLOCKING).get(status)!], ...over });
const approvedStop = (n: number, status: string) =>
  stops(n, status, { human_approved: true, needs_look: null });

// Given for the words the requirement had before.
const changed = (n: number) =>
  met(n, {
    requirement_changed_at: WHEN,
    needs_look: "wording_changed",
    blocks: ["compliance_decision_predates_edit"],
  });

// A person's answer that TenderOS opened again.
const openedAgain = (n: number) =>
  met(n, {
    decided_by: "reviewer",
    needs_look: "opened_again",
    blocks: ["reopened_compliance_decision"],
  });

// Met, or partly, and none of its proof counts now: it needs nobody, and
// blocks.
const noProof = (n: number, over: Partial<ComplianceResponse> = {}) =>
  met(n, { blocks: ["compliant_decision_without_valid_evidence"], ...over });

// Written after TenderOS read a money paper, as somebody is served it whose role may
// not open that paper.
const moneyPaper = (name: string): MoneyPaperRead => ({
  document_id: `doc-${name}`,
  name,
  kind: "audited_accounts",
  in_effect: true,
  read_for_latest: true,
  cited: false,
  cited_by_latest: false,
});
const closed = (entry: ComplianceResponse, over: Partial<ComplianceResponse> = {}) => ({
  ...entry,
  reasoning_summary: null,
  automated_reasoning_summary: null,
  money_papers: [moneyPaper("Audited accounts 2025-26")],
  answer_closed: true,
  latest_closed: true,
  ...over,
});

const STOPS = "It can stop the sign-off";
const FALSE_ALL_CLEAR = "Nothing here stops the sign-off";

describe("pickCompliance", () => {
  it("starts with a mandatory requirement that has no answer", () => {
    const pick = pickCompliance([req(1), req(2)], [met(1)]);
    expect(pick).toMatchObject({ requirement: { id: "req-2" }, entry: null, why: "blocks" });
  });

  it.each(BLOCKING_STATUSES)("starts with a mandatory requirement answered %s", (status) => {
    const pick = pickCompliance([req(1), req(2)], [met(1), stops(2, status)]);
    expect(pick).toMatchObject({
      requirement: { id: "req-2" },
      entry: { id: "ans-2" },
      why: "blocks",
    });
  });

  it("takes the first of several that block, by the requirement's code", () => {
    const requirements = [req(1), req(2), req(3), req(4)];
    const entries = [met(1), stops(2, "non_compliant"), stops(4, "not_reviewed")];
    // REQ-002 is not met, REQ-003 has no answer, REQ-004 is not reviewed.
    expect(pickCompliance(requirements, entries)?.requirement.display_code).toBe("REQ-002");
  });

  it("puts one that blocks before every other reason, wherever it is in the list", () => {
    const requirements = [optional(1), req(2), req(3), req(4)];
    const entries = [
      notMet(1, "partially_compliant"),
      changed(2),
      openedAgain(3),
      stops(4, "evidence_unavailable"),
    ];
    expect(pickCompliance(requirements, entries)).toMatchObject({
      requirement: { id: "req-4" },
      why: "blocks",
    });
  });

  it("puts one whose proof no longer counts there too, optional or not, and says so", () => {
    const pick = (one: ComplianceResponse) =>
      pickCompliance([req(1), optional(2)], [changed(1), one]);
    for (const over of [{}, { human_approved: true }, { status: "partially_compliant" }]) {
      expect(pick(noProof(2, over))).toMatchObject({
        requirement: { id: "req-2" },
        why: "no_proof",
      });
    }
  });

  // What the api says decides, not what this file could work out from the
  // status, the approval or the day the words changed.
  it("goes by what the api says of an answer, and not by its other fields", () => {
    const quiet = [
      answer(1, "non_compliant"),
      met(2, { requirement_changed_at: WHEN }),
      met(3, { decided_by: "reviewer" }),
    ];
    expect(pickCompliance([req(1), req(2), req(3)], quiet)).toBeNull();
  });

  // The api blocks on a mandatory answer that is not met whether or not it is
  // approved. A person starts with one nobody has looked at yet.
  it("takes one that blocks and is not approved before an earlier one that is approved", () => {
    const requirements = [req(1), req(2)];
    const entries = [approvedStop(1, "non_compliant"), stops(2, "not_reviewed")];
    expect(pickCompliance(requirements, entries)).toMatchObject({
      requirement: { id: "req-2" },
      why: "blocks",
    });
  });

  it("takes an approved one that blocks when every one that blocks is approved, before any other reason", () => {
    const requirements = [req(1), req(2), req(3)];
    const entries = [
      changed(1),
      approvedStop(2, "non_compliant"),
      approvedStop(3, "evidence_unavailable"),
    ];
    expect(pickCompliance(requirements, entries)).toMatchObject({
      requirement: { id: "req-2" },
      why: "blocks_approved",
    });
  });

  it("then takes an answer whose requirement changed since it was answered", () => {
    const requirements = [optional(1), req(2), req(3)];
    const entries = [notMet(1, "partially_compliant"), openedAgain(2), changed(3)];
    expect(pickCompliance(requirements, entries)).toMatchObject({
      requirement: { id: "req-3" },
      why: "changed",
    });
  });

  it("then a reviewer's answer that was opened again", () => {
    const requirements = [optional(1), req(2), req(3)];
    const entries = [
      notMet(1, "partially_compliant"),
      // A reviewer's decision that is approved is settled.
      met(2, { decided_by: "reviewer", human_approved: true }),
      openedAgain(3),
    ];
    expect(pickCompliance(requirements, entries)).toMatchObject({
      requirement: { id: "req-3" },
      why: "reviewer",
    });
  });

  it("then the first answer that is not met", () => {
    const requirements = [req(1), req(2), optional(3)];
    const entries = [met(1), notMet(2, "partially_compliant"), notMet(3, "non_compliant")];
    expect(pickCompliance(requirements, entries)).toMatchObject({
      requirement: { id: "req-2" },
      why: "not_met",
    });
  });

  it("does not call a partly met answer whose proof counts one that blocks, mandatory or not", () => {
    expect(pickCompliance([req(1)], [notMet(1, "partially_compliant")])?.why).toBe("not_met");
    expect(pickCompliance([optional(1)], [notMet(1, "partially_compliant")])?.why).toBe("not_met");
  });

  it.each(BLOCKING_STATUSES)(
    "never calls an optional requirement answered %s one that blocks",
    (status) => {
      expect(pickCompliance([optional(1)], [notMet(1, status)])?.why).toBe("not_met");
    },
  );

  it("picks nothing for an optional requirement with no answer", () => {
    expect(pickCompliance([optional(1), req(2)], [met(2)])).toBeNull();
  });

  it("picks nothing when every answer is met, or not met and approved", () => {
    expect(pickCompliance([req(1), optional(2)], [met(1), met(2)])).toBeNull();
    expect(
      pickCompliance(
        [req(1), optional(2)],
        [met(1), answer(2, "partially_compliant", { human_approved: true })],
      ),
    ).toBeNull();
  });

  describe("when an answer is closed to this person", () => {
    it("takes the first of their own, also over one that blocks", () => {
      const requirements = [req(1), optional(2), req(3)];
      const entries = [closed(stops(1, "non_compliant")), notMet(2, "partially_compliant"), met(3)];
      expect(pickCompliance(requirements, entries)).toMatchObject({
        requirement: { id: "req-2" },
        why: "not_met",
      });
      // One side closed is enough: to choose between the two answers takes both.
      const latest = closed(openedAgain(1), { answer_closed: false });
      expect(pickCompliance(requirements, [latest, ...entries.slice(1)])).toMatchObject({
        requirement: { id: "req-2" },
      });
    });

    it("counts one with no answer among their own", () => {
      const pick = pickCompliance([req(1), req(2)], [closed(stops(1, "non_compliant"))]);
      expect(pick).toMatchObject({ requirement: { id: "req-2" }, entry: null });
    });

    it("takes a closed one when nothing else is left, in the same order", () => {
      const requirements = [optional(1), req(2), req(3)];
      const entries = [
        closed(notMet(1, "partially_compliant")),
        closed(stops(2, "non_compliant")),
        met(3),
      ];
      expect(pickCompliance(requirements, entries)).toMatchObject({
        requirement: { id: "req-2" },
        why: "blocks",
      });
    });
  });

  // The api's rule reads live requirements only.
  it("does not look at a requirement that was set aside", () => {
    const aside = req(1, { rejected_at: WHEN });
    expect(pickCompliance([aside, req(2)], [met(2)])).toBeNull();
    // Even one read a moment before it was set aside.
    expect(pickCompliance([aside, req(2)], [stops(1, "non_compliant"), met(2)])).toBeNull();
  });
});

describe("complianceStart", () => {
  it("says it can stop the sign-off of a mandatory requirement that blocks", () => {
    const start = complianceStart(
      [req(1), req(2)],
      [
        met(1),
        stops(2, "non_compliant", {
          reasoning_summary: "Nothing in your library names a subcontractor.",
        }),
      ],
    );
    expect(start).toEqual({
      kind: "requirement",
      heading: "Start with this one. It can stop the sign-off.",
      requirementId: "req-2",
      pill: { tone: "alarm", label: "Not met" },
      words: "REQ-002, mandatory. Nothing in your library names a subcontractor.",
    });
  });

  it("gives a requirement with no answer a pill that says so, and its code alone", () => {
    expect(complianceStart([req(1)], [])).toEqual({
      kind: "requirement",
      heading: "Start with this one. It can stop the sign-off.",
      requirementId: "req-1",
      pill: { tone: "neutral", label: "No answer" },
      words: "REQ-001, mandatory.",
    });
  });

  it("says the requirement changed, and not that it can stop the sign-off", () => {
    const start = complianceStart([req(1)], [changed(1)]);
    expect(start).toMatchObject({
      heading: "Start with this one. Its requirement changed after it was answered.",
      requirementId: "req-1",
      pill: { tone: "amber", label: "Met" },
    });
  });

  it("says a reviewer changed it and it is not approved, and not that it can stop the sign-off", () => {
    const start = complianceStart([req(1)], [openedAgain(1)]);
    expect(start).toMatchObject({
      heading: "Start with this one. A reviewer changed it, and it is not approved yet.",
      requirementId: "req-1",
    });
  });

  it("says that the proof of a met answer no longer counts, beside a pill that says Met", () => {
    const entries = [noProof(1, { reasoning_summary: "The ISO 9001 certificate covers it." })];
    expect(complianceStart([req(1)], entries)).toEqual({
      kind: "requirement",
      heading: "Start with this one. None of its proof counts now, and that can stop the sign-off.",
      requirementId: "req-1",
      pill: { tone: "amber", label: "Met" },
      words: "REQ-001, mandatory. The ISO 9001 certificate covers it.",
    });
  });

  it("has the plain heading for an answer that is only not met", () => {
    const start = complianceStart(
      [req(1), optional(2)],
      [met(1), notMet(2, "non_compliant", { reasoning_summary: "  No such certificate.  " })],
    );
    expect(start).toEqual({
      kind: "requirement",
      heading: "Start with this one.",
      requirementId: "req-2",
      pill: { tone: "alarm", label: "Not met" },
      words: "REQ-002, optional. No such certificate.",
    });
  });

  it("leaves a reason of spaces out of the words", () => {
    const start = complianceStart([req(1)], [stops(1, "not_reviewed", { reasoning_summary: " " })]);
    expect(start).toMatchObject({ words: "REQ-001, mandatory." });
  });

  it("does not say an answer that blocks nothing can stop the sign-off", () => {
    const cases: [RequirementResponse, ComplianceResponse][] = [
      [req(1), notMet(1, "partially_compliant")],
      [optional(1), notMet(1, "partially_compliant")],
      ...BLOCKING_STATUSES.map((status): [RequirementResponse, ComplianceResponse] => [
        optional(1),
        notMet(1, status),
      ]),
    ];
    for (const [requirement, entry] of cases) {
      const start = complianceStart([requirement], [entry]);
      expect(start).toMatchObject({ kind: "requirement", heading: "Start with this one." });
      expect(JSON.stringify(start)).not.toContain(STOPS);
    }
  });

  describe("when the only one left is closed to this person", () => {
    it("does not say to start with it, and says what TenderOS read and that it can stop the sign-off", () => {
      expect(complianceStart([req(1)], [closed(stops(1, "non_compliant"))])).toEqual({
        kind: "requirement",
        heading: "This one waits for somebody else. It can stop the sign-off.",
        requirementId: "req-1",
        pill: { tone: "alarm", label: "Not met" },
        words:
          "REQ-001, mandatory. TenderOS read Audited accounts 2025-26 for it, and your role cannot open it.",
        colleague: "answer",
      });
    });

    it("says nothing of the sign-off where it does not stop it", () => {
      const start = complianceStart([optional(1)], [closed(notMet(1, "non_compliant"))]);
      expect(start).toMatchObject({
        heading: "This one waits for somebody else.",
        words:
          "REQ-001, optional. TenderOS read Audited accounts 2025-26 for it, and your role cannot open it.",
      });
    });

    it("names several papers", () => {
      const two = closed(stops(1, "non_compliant"), {
        money_papers: [moneyPaper("Audited accounts 2025-26"), moneyPaper("Bank guarantee 2026")],
      });
      expect(complianceStart([req(1)], [two])).toMatchObject({
        words:
          "REQ-001, mandatory. TenderOS read Audited accounts 2025-26 and Bank guarantee 2026 for it, and your role cannot open them.",
      });
    });

    it("keeps the heading of one that is approved already, which a colleague can change", () => {
      const start = complianceStart([req(1)], [closed(approvedStop(1, "non_compliant"))]);
      expect(start).toMatchObject({
        heading: "This one can still stop the sign-off. It is approved as it stands.",
        words:
          "REQ-001, mandatory. TenderOS read Audited accounts 2025-26 for it, and your role cannot open it.",
        colleague: "change",
      });
    });

    it("asks no colleague for one that this person can answer", () => {
      const start = complianceStart([req(1)], [stops(1, "non_compliant")]);
      expect(start).not.toHaveProperty("colleague");
    });
  });

  it("says every answer is met when nothing is picked and each one is", () => {
    expect(complianceStart([req(1), optional(2)], [met(1), met(2)])).toEqual({
      kind: "clear",
      words: "Every answer is met.",
    });
  });

  it("says an approved answer that blocks can still stop the sign-off, in its own words", () => {
    const start = complianceStart([req(1)], [approvedStop(1, "non_compliant")]);
    expect(start).toMatchObject({
      kind: "requirement",
      heading: "This one can still stop the sign-off. It is approved as it stands.",
      requirementId: "req-1",
    });
    // Not "Start with this one": a person has already looked at it.
    expect(JSON.stringify(start)).not.toContain("Start with this one");
  });

  it("does not speak for the answer of a requirement that was set aside", () => {
    const aside = req(2, { rejected_at: WHEN });
    // The pick does not look at it, so "met or approved" would be untrue of it.
    expect(complianceStart([req(1), aside], [met(1), stops(2, "non_compliant")])).toEqual({
      kind: "clear",
      words: "Every answer is met.",
    });
  });

  it("says met or approved when an answer that is not met has been approved", () => {
    const entries = [met(1), answer(2, "partially_compliant", { human_approved: true })];
    expect(complianceStart([req(1), optional(2)], entries)).toEqual({
      kind: "clear",
      words: "Every answer is met or approved.",
    });
  });

  // The sign-off looks at more than the answers, so the panel never says that
  // it is clear.
  it.each<[string, RequirementResponse[], ComplianceResponse[]]>([
    ["every answer met", [req(1), req(2)], [met(1), met(2)]],
    [
      "met or approved",
      [req(1), optional(2)],
      [met(1), answer(2, "partially_compliant", { human_approved: true })],
    ],
    ["an optional requirement with no answer", [optional(1)], []],
    ["no requirements at all", [], []],
    ["one that blocks", [req(1)], [stops(1, "non_compliant")]],
    ["one with no proof that counts", [req(1)], [noProof(1)]],
    ["one that changed", [req(1)], [changed(1)]],
    ["a reviewer's", [req(1)], [openedAgain(1)]],
    ["one not met", [optional(1)], [notMet(1, "non_compliant")]],
  ])("never says the sign-off is clear: %s", (_case, requirements, entries) => {
    expect(JSON.stringify(complianceStart(requirements, entries))).not.toContain(FALSE_ALL_CLEAR);
  });
});

describe("requirementsStart", () => {
  it.each<[RequirementNeedsLook, string]>([
    ["not_on_page", "The page says something else."],
    ["not_mandatory_on_page", "The page does not say you must."],
    ["did_not_match", "TenderOS could not match it to its page."],
    ["not_checked", "TenderOS could not check it."],
    ["source_changed", "What it was read from has changed."],
  ])("says why it needs a look: %s", (needs_look, why) => {
    expect(requirementsStart([req(1), req(2, { needs_look })])).toEqual({
      kind: "requirement",
      heading: `Start with this one. ${why}`,
      requirementId: "req-2",
      pill: null,
      words: "REQ-002, mandatory.",
    });
  });

  it("takes the first in the api's order, whatever the reason and mandatory or not", () => {
    const start = requirementsStart([
      req(1),
      optional(2, { needs_look: "source_changed" }),
      req(3, { needs_look: "not_on_page" }),
    ]);
    expect(start).toMatchObject({ requirementId: "req-2", words: "REQ-002, optional." });
  });

  // The api says which need a look. A failed check a person has looked at
  // since is not one of them, and the page does not work it out again.
  it("goes by the api's answer and not by the check", () => {
    const failed = { verified: false, verification_checked_at: WHEN };
    expect(requirementsStart([req(1, { ...failed, needs_look: null }), req(2, failed)])).toEqual({
      kind: "clear",
      words: "No requirement needs a look.",
    });
  });

  it("says none needs a look when the bid has no requirement", () => {
    expect(requirementsStart([])).toEqual({
      kind: "clear",
      words: "No requirement needs a look.",
    });
  });
});

function pricingFinding(
  n: number,
  severity: string,
  over: Partial<PricingFindingResponse> = {},
): PricingFindingResponse {
  return {
    id: `price-${n}`,
    tender_id: "bid-1",
    pricing_document_id: "sheet-1",
    finding_type: "arithmetic_error",
    item_a_ref: null,
    item_b_ref: null,
    delta: null,
    severity,
    note: `Pricing finding ${n}.`,
    resolved: false,
    created_at: WHEN,
    ...over,
  };
}

describe("pricingStart", () => {
  it("starts with the first open critical finding, past earlier open ones", () => {
    const findings = [
      pricingFinding(1, "critical", { resolved: true }),
      pricingFinding(2, "major"),
      pricingFinding(3, "critical"),
      pricingFinding(4, "critical"),
    ];
    expect(pricingStart(findings)).toEqual({
      kind: "finding",
      heading: "Start with this one.",
      pill: { tone: "alarm", label: "Critical" },
      words: "Pricing finding 3.",
    });
  });

  it("starts with the first open finding when none is critical", () => {
    const findings = [
      pricingFinding(1, "major", { resolved: true }),
      pricingFinding(2, "minor"),
      pricingFinding(3, "major"),
    ];
    expect(pricingStart(findings)).toEqual({
      kind: "finding",
      heading: "Start with this one.",
      pill: { tone: "neutral", label: "Minor" },
      words: "Pricing finding 2.",
    });
  });

  it("says there are no open findings when every one is resolved, or there is none", () => {
    const clear = { kind: "clear", words: "No open findings." };
    expect(pricingStart([pricingFinding(1, "critical", { resolved: true })])).toEqual(clear);
    expect(pricingStart([])).toEqual(clear);
  });
});

function redteamFinding(
  n: number,
  severity: string,
  over: Partial<RedteamFindingResponse> = {},
): RedteamFindingResponse {
  return {
    id: `find-${n}`,
    tender_id: "bid-1",
    target_type: "proposal_section",
    target_id: null,
    finding_category: "unsupported_claim",
    severity,
    finding_text: `Final check finding ${n}.`,
    rebuttal: null,
    evidence_refs: [],
    violated_condition: "A claim needs evidence.",
    resolved: false,
    resolution_note: null,
    created_at: WHEN,
    ...over,
  };
}

describe("finalCheckStart", () => {
  it("starts with the first open critical finding, past an earlier major", () => {
    const findings = [
      redteamFinding(1, "critical", { resolved: true }),
      redteamFinding(2, "major"),
      redteamFinding(3, "critical"),
    ];
    expect(finalCheckStart(findings)).toEqual({
      kind: "finding",
      heading: "Start with this one.",
      pill: { tone: "alarm", label: "Critical" },
      words: "Final check finding 3.",
    });
  });

  it("starts with the first open major when none is critical, past an earlier minor", () => {
    const findings = [
      redteamFinding(1, "minor"),
      redteamFinding(2, "major", { resolved: true }),
      redteamFinding(3, "major"),
    ];
    expect(finalCheckStart(findings)).toEqual({
      kind: "finding",
      heading: "Start with this one.",
      pill: { tone: "alarm", label: "Major" },
      words: "Final check finding 3.",
    });
  });

  it("says there are no open findings when every one is resolved, or there is none", () => {
    const clear = { kind: "clear", words: "No open findings." };
    expect(finalCheckStart([redteamFinding(1, "critical", { resolved: true })])).toEqual(clear);
    expect(finalCheckStart([])).toEqual(clear);
  });

  it("does not say no findings are open when only a minor one is", () => {
    expect(finalCheckStart([redteamFinding(1, "minor")])).toEqual({
      kind: "clear",
      words: "No critical or major finding is open.",
    });
  });
});

const GATE = {
  workflow_run_id: "run-1",
  status: "pending",
  targets: [],
  allowed_decisions: ["approve", "request_changes"],
  decision_payload: null,
  decided_by: null,
  decided_at: null,
};

// An open sign-off whose blockers have these sentences, as the api wrote them.
const signOff = (messages: string[]): SignOffNow => ({
  kind: "current",
  blockers: blockers(messages.length).map((one, i) => ({ ...one, message: messages[i] })),
  counts: NO_COUNTS,
  mayBeOld: false,
});

function teamReview(
  summary: ResourceSelectionSummary,
  live?: ResourceSelectionSummary,
): ResourceSelectionGateResponse {
  return {
    ...GATE,
    gate_id: "team-1",
    gate_type: "resource_selection",
    requested_at: WHEN,
    summary,
    live_summary: live,
  };
}

describe("signOffStart", () => {
  it("has nothing to show while what blocks the sign-off now is not known", () => {
    expect(signOffStart(null)).toBeNull();
    expect(signOffStart({ kind: "reading" })).toBeNull();
    expect(signOffStart({ kind: "changed", checked: true })).toBeNull();
    expect(signOffStart({ kind: "opened", blocked: 0, failed: false })).toBeNull();
  });

  it("says nothing blocks the sign-off when it has no blockers", () => {
    expect(signOffStart(signOff([]))).toEqual({
      kind: "clear",
      words: "Nothing blocks the sign-off.",
    });
  });

  it("gives the first blocker in the api's own words, alone when it is the only one", () => {
    expect(signOffStart(signOff(["REQ-014 has no answer yet."]))).toEqual({
      kind: "blocker",
      heading: "Start with this one.",
      words: "REQ-014 has no answer yet.",
      more: null,
    });
  });

  it("counts the others in words", () => {
    const three = signOff([
      "REQ-014 has no answer yet.",
      "REQ-020 is not met.",
      "A file is unread.",
    ]);
    expect(signOffStart(three)).toMatchObject({
      words: "REQ-014 has no answer yet.",
      more: "And two more on the sign-off page",
    });
    const two = signOff(["REQ-014 has no answer yet.", "REQ-020 is not met."]);
    expect(signOffStart(two)).toMatchObject({ more: "And one more on the sign-off page" });
  });
});

describe("teamStart", () => {
  const opened = {
    role_count: 9,
    candidate_count: 20,
    unselected_count: 6,
    unselected_role_count: 4,
    archived_selected_count: 0,
  };
  const live = {
    role_count: 9,
    candidate_count: 20,
    unselected_count: 3,
    unselected_role_count: 2,
    archived_selected_count: 1,
  };

  it("shows the review's counts as they are now, and no role", () => {
    const start = teamStart([teamReview(opened, live)], null);
    expect(start).toEqual({
      kind: "counts",
      heading: "The team as it stands",
      rows: [
        { label: "Roles", value: "9" },
        { label: "Roles with nobody", value: "2" },
        { label: "People selected who are now archived", value: "1" },
      ],
    });
    expect(start).not.toHaveProperty("requirementId");
  });

  it("leaves out a count the review does not carry", () => {
    const old = { role_count: 9, candidate_count: 20, unselected_count: 6 };
    expect(teamStart([teamReview(old)], null)).toMatchObject({
      rows: [{ label: "Roles", value: "9" }],
    });
  });

  it("uses the bid's own open review while the reviews are not read", () => {
    const open: BidOpenGate = {
      gate_id: "team-1",
      gate_type: "resource_selection",
      requested_at: WHEN,
      deciders: [],
      can_decide: true,
      summary: opened,
    };
    expect(teamStart([], open)).toMatchObject({
      kind: "counts",
      rows: [
        { label: "Roles", value: "9" },
        { label: "Roles with nobody", value: "4" },
        { label: "People selected who are now archived", value: "0" },
      ],
    });
  });

  it("has nothing to show with no team review at all", () => {
    expect(teamStart([], null)).toBeNull();
  });
});

const citation = (n: number): SourceCitation => ({
  chunk_id: `chunk-${n}`,
  document_id: "doc-1",
  document_filename: "KMRC_RFP.pdf",
  document_kind: "tender",
  page_num: 60 + n,
  page_count: 240,
  sheet_name: null,
  heading_path: [],
  text_withheld: false,
  text_restricted_to: null,
  contact_details_masked: false,
  text: `The tender's sentence ${n}.`,
});

const detail = (n: number, citations?: SourceCitation[]): RequirementDetailResponse => ({
  ...req(n),
  citations,
});

// Every read the panel can make, counted together.
const reads = () =>
  listRequirements.mock.calls.length +
  listCompliance.mock.calls.length +
  getRequirement.mock.calls.length +
  listPricingFindings.mock.calls.length +
  listRedteamFindings.mock.calls.length;

const NO_GATES: readonly GateResponse[] = [];

function renderStart(
  gateType: GateType,
  gates: readonly GateResponse[] | null = NO_GATES,
  open: BidOpenGate | null = null,
  signOff: SignOffNow | null = null,
) {
  return renderHook(
    ({ counts }: { counts: string }) =>
      useStartWithThisOne("bid-1", gateType, gates, open, counts, signOff),
    { initialProps: { counts: "first" } },
  );
}

// Lets every answer already given land.
const settle = () => act(async () => {});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("useStartWithThisOne, the reads each review makes", () => {
  it("compliance: three when a requirement is picked, the third for its sentence", async () => {
    listRequirements.mockResolvedValue([req(1), req(2)]);
    listCompliance.mockResolvedValue([met(1), stops(2, "non_compliant")]);
    getRequirement.mockResolvedValue(detail(2, [citation(1), citation(2)]));

    const { result } = renderStart("compliance_review");
    expect(result.current).toMatchObject({ start: null, citation: null, failed: false });
    await waitFor(() => expect(result.current.start).not.toBeNull());

    expect(result.current.start).toMatchObject({
      heading: "Start with this one. It can stop the sign-off.",
      requirementId: "req-2",
    });
    // The tender's sentence is the requirement's first citation.
    expect(result.current.citation).toEqual(citation(1));
    expect(listRequirements).toHaveBeenCalledWith("bid-1");
    expect(listCompliance).toHaveBeenCalledWith("bid-1");
    expect(getRequirement).toHaveBeenCalledWith("req-2");
    expect(reads()).toBe(3);
  });

  it("compliance: two when nothing is picked", async () => {
    listRequirements.mockResolvedValue([req(1)]);
    listCompliance.mockResolvedValue([met(1)]);

    const { result } = renderStart("compliance_review");
    await waitFor(() => expect(result.current.start).not.toBeNull());

    expect(result.current.start).toEqual({ kind: "clear", words: "Every answer is met." });
    expect(result.current.citation).toBeNull();
    expect(getRequirement).not.toHaveBeenCalled();
    expect(reads()).toBe(2);
  });

  it("requirements: two when one needs a look", async () => {
    listRequirements.mockResolvedValue([req(1), req(2, { needs_look: "not_on_page" })]);
    getRequirement.mockResolvedValue(detail(2));

    const { result } = renderStart("requirement_review");
    await waitFor(() => expect(result.current.start).not.toBeNull());

    expect(result.current.start).toMatchObject({ requirementId: "req-2" });
    // A requirement with no citation has no sentence to show.
    expect(result.current.citation).toBeNull();
    expect(getRequirement).toHaveBeenCalledWith("req-2");
    expect(listCompliance).not.toHaveBeenCalled();
    expect(reads()).toBe(2);
  });

  it("requirements: one when none needs a look", async () => {
    listRequirements.mockResolvedValue([req(1), req(2)]);

    const { result } = renderStart("requirement_review");
    await waitFor(() => expect(result.current.start).not.toBeNull());

    expect(result.current.start).toEqual({
      kind: "clear",
      words: "No requirement needs a look.",
    });
    expect(reads()).toBe(1);
  });

  it("pricing: one", async () => {
    listPricingFindings.mockResolvedValue([pricingFinding(1, "critical")]);

    const { result } = renderStart("commercial_approval");
    await waitFor(() => expect(result.current.start).not.toBeNull());

    expect(result.current.start).toMatchObject({ kind: "finding", words: "Pricing finding 1." });
    expect(listPricingFindings).toHaveBeenCalledWith("bid-1");
    expect(reads()).toBe(1);
  });

  it("the final check: one", async () => {
    listRedteamFindings.mockResolvedValue([redteamFinding(1, "major")]);

    const { result } = renderStart("finding_resolution");
    await waitFor(() => expect(result.current.start).not.toBeNull());

    expect(result.current.start).toMatchObject({
      kind: "finding",
      words: "Final check finding 1.",
    });
    expect(listRedteamFindings).toHaveBeenCalledWith("bid-1");
    expect(reads()).toBe(1);
  });

  it("the sign-off: none, from what the page has read already", async () => {
    const two = signOff(["REQ-014 has no answer yet.", "REQ-020 is not met."]);
    const { result } = renderStart("final_readiness", NO_GATES, null, two);

    expect(result.current).toMatchObject({
      start: {
        kind: "blocker",
        words: "REQ-014 has no answer yet.",
        more: "And one more on the sign-off page",
      },
      citation: null,
      failed: false,
    });
    act(() => result.current.readAgain());
    await settle();
    expect(reads()).toBe(0);
  });

  it("the sign-off: nothing to show, and still no read, while that is not known", async () => {
    const { result } = renderStart("final_readiness", NO_GATES, null, {
      kind: "changed",
      checked: true,
    });
    await settle();
    expect(result.current).toMatchObject({ start: null, failed: false });
    expect(reads()).toBe(0);
  });

  it("the team: none, from the review's counts", async () => {
    const gates = [teamReview({ role_count: 9, candidate_count: 20, unselected_count: 2 })];
    const { result } = renderStart("resource_selection", gates);

    expect(result.current).toMatchObject({
      start: { kind: "counts", rows: [{ label: "Roles", value: "9" }] },
      failed: false,
    });
    act(() => result.current.readAgain());
    await settle();
    expect(reads()).toBe(0);
  });
});

describe("useStartWithThisOne, reading again", () => {
  it("does not read on a draw with the same counts, and reads once more when they change", async () => {
    listPricingFindings.mockResolvedValue([pricingFinding(1, "critical")]);
    const { result, rerender } = renderStart("commercial_approval");
    await waitFor(() => expect(result.current.start).not.toBeNull());
    expect(reads()).toBe(1);

    rerender({ counts: "first" });
    rerender({ counts: "first" });
    await settle();
    expect(reads()).toBe(1);

    rerender({ counts: "second" });
    await waitFor(() => expect(reads()).toBe(2));
    rerender({ counts: "second" });
    await settle();
    expect(reads()).toBe(2);
  });

  it("makes all three compliance reads again when the counts change", async () => {
    listRequirements.mockResolvedValue([req(1)]);
    listCompliance.mockResolvedValue([stops(1, "non_compliant")]);
    getRequirement.mockResolvedValue(detail(1, [citation(1)]));
    const { result, rerender } = renderStart("compliance_review");
    await waitFor(() => expect(result.current.start).not.toBeNull());
    expect(reads()).toBe(3);

    rerender({ counts: "second" });
    await waitFor(() => expect(reads()).toBe(6));
    await waitFor(() => expect(result.current.start).not.toBeNull());
  });

  it("shows nothing while it reads again, then the new answer", async () => {
    let answerSecond: (findings: PricingFindingResponse[]) => void = () => {};
    listPricingFindings.mockResolvedValueOnce([pricingFinding(1, "critical")]).mockReturnValueOnce(
      new Promise((resolve) => {
        answerSecond = resolve;
      }),
    );
    const { result, rerender } = renderStart("commercial_approval");
    await waitFor(() => expect(result.current.start).not.toBeNull());

    rerender({ counts: "second" });
    expect(result.current).toMatchObject({ start: null, failed: false });

    await act(async () => answerSecond([]));
    expect(result.current.start).toEqual({ kind: "clear", words: "No open findings." });
  });

  it("drops an answer that comes after the counts have changed", async () => {
    let answerFirst: (findings: PricingFindingResponse[]) => void = () => {};
    listPricingFindings
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answerFirst = resolve;
        }),
      )
      .mockResolvedValueOnce([pricingFinding(2, "major")]);
    const { result, rerender } = renderStart("commercial_approval");

    rerender({ counts: "second" });
    await waitFor(() => expect(result.current.start).not.toBeNull());
    expect(result.current.start).toMatchObject({ words: "Pricing finding 2." });

    await act(async () => answerFirst([pricingFinding(1, "critical")]));
    expect(result.current.start).toMatchObject({ words: "Pricing finding 2." });
  });
});

describe("useStartWithThisOne, a read that fails", () => {
  it("says so, shows no item, and reads again when asked", async () => {
    listPricingFindings
      .mockRejectedValueOnce(new Error("no answer"))
      .mockResolvedValueOnce([pricingFinding(1, "critical")]);
    const { result } = renderStart("commercial_approval");
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current).toMatchObject({ start: null, citation: null });
    expect(reads()).toBe(1);

    act(() => result.current.readAgain());
    await waitFor(() => expect(result.current.start).not.toBeNull());
    expect(result.current.failed).toBe(false);
    expect(result.current.start).toMatchObject({ words: "Pricing finding 1." });
    expect(reads()).toBe(2);
  });

  it("shows the item without the tender's sentence when only the requirement's own read fails", async () => {
    listRequirements.mockResolvedValue([req(1)]);
    listCompliance.mockResolvedValue([stops(1, "non_compliant")]);
    getRequirement.mockRejectedValue(new Error("no answer"));
    const { result } = renderStart("compliance_review");
    await waitFor(() => expect(result.current.start).not.toBeNull());
    // The item was read; only its sentence is missing.
    expect(result.current).toMatchObject({
      failed: false,
      citation: null,
      start: { requirementId: "req-1", heading: "Start with this one. It can stop the sign-off." },
    });
    expect(reads()).toBe(3);
  });

  it("fails as one when a list read does", async () => {
    listRequirements.mockResolvedValue([req(1)]);
    listCompliance.mockRejectedValue(new Error("no answer"));
    const { result } = renderStart("compliance_review");
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.start).toBeNull();
    expect(getRequirement).not.toHaveBeenCalled();
  });
});
