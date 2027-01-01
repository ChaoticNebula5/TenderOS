import { render } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { vi } from "vitest";

import * as apiClient from "../api/client";
import type {
  ComplianceDecisionKind,
  ComplianceLeftOutBecause,
  ComplianceResponse,
  ConfirmComplianceItem,
  ConfirmComplianceResponse,
  EvidenceTraceResponse,
  MoneyPaperRead,
  OperationResponse,
  PatchComplianceRequest,
} from "../api/client";
import { AuthContext } from "../auth/authContextValue";
import { membership, person } from "../auth/testPeople";
import { GateDecisions } from "../gates/GateDecisions";
import { run } from "../home/testBids";
import { said, served, settle, startPage } from "../requirements/testPage";
import { Compliance } from "../routes/Compliance";
import { AnnounceContext } from "../shell/announce";
import {
  ASHA,
  ROLES,
  actionsOf,
  answered,
  blocksOnce,
  closedEntry,
  met,
  openCompliance,
  proof,
  traceFor,
} from "./testCompliance";
import type { Pair, Status } from "./testCompliance";
import { TestElsewhere } from "./TestElsewhere";

// Tests only: the real Compliance page in front of an api that answers from what
// is served here, and takes each act as the real one does. The clock, the stream,
// the requirements and what a person does and sees are requirements/testPage.tsx's;
// this adds the answers and their proof. A test file has to stand in for the api's
// calls itself.

export const WAITING = run({
  status: "waiting_for_human",
  step: "awaiting_compliance_review",
  started_at: "2026-12-19T04:00:00Z",
});

// What the api would answer now, beside `served`. The entries are whole, as somebody
// reads them who may open money papers.
export const answers: {
  entries: ComplianceResponse[];
  // By the answer's id: what it rests on, and what TenderOS's latest cites.
  proofs: Map<string, [EvidenceTraceResponse[], EvidenceTraceResponse[]?]>;
  // Whoever is on the screen may open money papers.
  opens: boolean;
} = { entries: [], proofs: new Map(), opens: true };

// As the api serves one to whoever is on the screen.
const asServed = (entry: ComplianceResponse) => (answers.opens ? entry : closedEntry(entry));

const api = vi.mocked(apiClient);

export function serve(...pairs: Pair[]) {
  served.all = pairs.map(({ one }) => one);
  answers.entries = pairs.flatMap(({ entry }) => (entry === null ? [] : [entry]));
}

// Another answer to the same requirement, as a colleague or a check would write.
export function put({ one, entry }: Pair) {
  served.all = served.all.map((each) => (each.id === one.id ? one : each));
  const isThere = answers.entries.some(({ id }) => id === entry!.id);
  answers.entries = isThere
    ? answers.entries.map((each) => (each.id === entry!.id ? entry! : each))
    : [...answers.entries, entry!];
}

// Somebody corrects the kind of papers that were read for it: they are money papers
// now, or none of them is one any more. The answer's own time stays as it was.
export function papersAre(id: string, ...papers: MoneyPaperRead[]) {
  const entry = entryNow(id);
  answers.entries = answers.entries.map((each) =>
    each.id === id ? { ...entry, money_papers: papers } : each,
  );
}

export const checkIs = (
  requirementId: string,
  status: OperationResponse["status"],
  more: Partial<OperationResponse> = {},
) => {
  served.operations = served.operations.map((each) =>
    each.target_id === requirementId ? { ...each, status, ...more } : each,
  );
};

const refused = () => {
  throw new apiClient.ApiError(404, {});
};
const refuse = (status: number, code: string, details: object = {}) => {
  throw new apiClient.ApiError(status, { error: { code, message: "no", details } });
};

const entryNow = (id: string) => answers.entries.find((each) => each.id === id) ?? refused();
const requirementOf = ({ requirement_id }: ComplianceResponse) =>
  served.all.find((each) => each.id === requirement_id)!;

// What an answer rests on, and what TenderOS's latest cites.
function proofsOf({ id, status }: ComplianceResponse) {
  const isMet = status === "fully_compliant" || status === "partially_compliant";
  const [own, latest = own] = answers.proofs.get(id) ?? [isMet ? [proof()] : []];
  return { own, latest };
}

// A later time than any before it, with the api's six decimals.
let count = 0;
const nextTime = () =>
  new Date().toISOString().replace("Z", `${String(++count % 1000).padStart(3, "0")}Z`);

type Who = { id: string; name: string | null };
type Did = Partial<ComplianceResponse> & { what: ComplianceDecisionKind };

// What the api makes of each act (services/compliance_service.py), as far as the page
// shows it. The time is compared first, in all of them.
function decide(
  entry: ComplianceResponse,
  { what, ...now }: Did,
  by: Who,
  rests = proofsOf(entry).own,
) {
  const at = nextTime();
  const after: ComplianceResponse = {
    ...entry,
    ...now,
    human_approved: true,
    needs_look: null,
    requirement_changed_at: null,
    last_decision: { what, user_id: by.id, display_name: by.name, at },
    updated_at: at,
  };
  answers.proofs.set(entry.id, [rests, proofsOf(entry).latest]);
  after.blocks = blocksOnce(after.status, requirementOf(entry).mandatory, rests);
  answers.entries = answers.entries.map((each) => (each.id === entry.id ? after : each));
  return after;
}

// Which of the answer's two sides an act is about: it is refused when that one is
// closed to whoever presses, after the time was compared.
type Side = "in_effect" | "read_for_latest";

const shownIs = (id: string, updatedAt: string, ...sides: Side[]) => {
  const entry = entryNow(id);
  if (entry.updated_at !== updatedAt) refuse(409, apiClient.COMPLIANCE_ENTRY_CHANGED);
  const closing = entry.money_papers.filter((each) => sides.some((side) => each[side]));
  if (!answers.opens && closing.length > 0) {
    refuse(403, apiClient.ANSWER_RESTRICTED, {
      restricted_to: "money_papers",
      papers: closing.map(({ name }) => name),
    });
  }
  return entry;
};

export const approve = (id: string, by: Who = ASHA) =>
  decide(entryNow(id), { what: "confirmed" }, by);

export function take(id: string, by: Who = ASHA) {
  const entry = entryNow(id);
  const not = (reason: string) => refuse(409, apiClient.COMPLIANCE_ANSWER_NOT_OFFERED, { reason });
  if (entry.decided_by === "analysis") not("already_tenderos_answer");
  if (entry.analysis_for_current_wording === false) not("for_older_words");
  return decide(
    entry,
    {
      what: "took_tenderos_answer",
      status: entry.automated_status,
      reasoning_summary: entry.automated_reasoning_summary,
      decided_by: "analysis",
      // The papers move with the answer.
      money_papers: entry.money_papers
        .filter((each) => each.read_for_latest)
        .map((each) => ({ ...each, in_effect: true, cited: each.cited_by_latest })),
    },
    by,
    proofsOf(entry).latest,
  );
}

export function patch(
  id: string,
  body: Omit<PatchComplianceRequest, "updated_at">,
  by: Who = ASHA,
) {
  const entry = entryNow(id);
  const { reasoning_summary: reason } = body;
  const status = body.status ?? entry.status;
  const isNew = status !== entry.status;
  if (isNew && !reason) refuse(422, apiClient.COMPLIANCE_REASON_REQUIRED);
  if (!isNew && !reason) refuse(422, apiClient.COMPLIANCE_NOTHING_TO_CHANGE);
  const wasOpened =
    entry.decided_by === "reviewer" &&
    !entry.human_approved &&
    entry.analysis_for_current_wording !== false;
  const { own, latest } = proofsOf(entry);
  return decide(
    entry,
    {
      what: "changed",
      status,
      reasoning_summary: reason!,
      decided_by: "reviewer",
      // Whoever writes a reason could read both of the answer's sides.
      money_papers: entry.money_papers.map((each) => ({ ...each, in_effect: true })),
    },
    by,
    (isNew || wasOpened) && latest.length > 0 ? latest : own,
  );
}

// In the api's order of reasons.
function whyNot(
  entry: ComplianceResponse | undefined,
  updatedAt: string,
): ComplianceLeftOutBecause | null {
  if (entry === undefined) return "gone";
  if (entry.status === "fully_compliant" && entry.human_approved) return "already_confirmed";
  if (entry.updated_at !== updatedAt) return "changed";
  if (asServed(entry).answer_closed) return "proof_is_closed";
  if (entry.needs_look === "wording_changed") return "wording_changed";
  if (entry.needs_look === "opened_again") return "opened_again";
  if (entry.status !== "fully_compliant") return "not_met";
  return entry.blocks.length > 0 ? "proof_does_not_count" : null;
}

export function confirmMany(
  items: readonly ConfirmComplianceItem[],
  by: Who = ASHA,
): ConfirmComplianceResponse {
  const why = items.map(({ id, updated_at }) => {
    const entry = answers.entries.find((each) => each.id === id);
    return { id, reason: whyNot(entry, updated_at) };
  });
  return {
    confirmed: why
      .filter(({ reason }) => reason === null)
      .map(({ id }) => decide(entryNow(id), { what: "confirmed_with_others" }, by)),
    left_out: why.flatMap(({ id, reason }) => (reason === null ? [] : [{ id, reason }])),
  };
}

// TenderOS checks one again and gives this answer, with this proof. A person's own
// stays in effect, and is opened again when TenderOS says something else than before.
export function checkedAgain(id: string, status: Status, evidence: EvidenceTraceResponse[] = []) {
  const entry = entryNow(id);
  const { own } = proofsOf(entry);
  const isTheirs = entry.decided_by === "reviewer";
  const isOther = status !== entry.automated_status;
  const reason = `TenderOS says why again of ${id}.`;
  const at = nextTime();
  const rests = isTheirs ? own : evidence;
  const approved = entry.human_approved && !isOther;
  const inEffect = isTheirs ? entry.status : status;
  const its = { automated_status: status, automated_reasoning_summary: reason };
  const after: ComplianceResponse = {
    ...entry,
    ...its,
    ...(!isTheirs && { status, reasoning_summary: reason }),
    human_approved: approved,
    needs_look: approved || (!isTheirs && status === "fully_compliant") ? null : "not_met",
    analysis_for_current_wording: true,
    last_evaluated_at: at,
    updated_at: at,
    blocks: blocksOnce(inEffect, requirementOf(entry).mandatory, rests),
  };
  if (isTheirs && !approved) {
    const [first, ...rest] = after.blocks;
    const isProof = first === "compliant_decision_without_valid_evidence";
    after.needs_look = "opened_again";
    after.blocks = isProof
      ? ["reopened_compliance_decision", first, ...rest]
      : [...after.blocks, "reopened_compliance_decision"];
  }
  answers.proofs.set(id, [rests, evidence]);
  answers.entries = answers.entries.map((each) => (each.id === id ? after : each));
  return after;
}

export function startCompliance() {
  startPage();
  served.bid = { ...served.bid, run: WAITING };
  served.gates = [openCompliance()];
  serve(...met(2), answered("SEC-001", "non_compliant"));
  answers.proofs = new Map();
  answers.opens = true;
  api.listCompliance.mockImplementation(async () => answers.entries.map(asServed));
  api.getCompliance.mockImplementation(async (id) => asServed(entryNow(id)));
  api.getComplianceTrace.mockImplementation(async (id) => {
    const entry = entryNow(id);
    const { own, latest } = proofsOf(entry);
    return traceFor({ one: requirementOf(entry), entry: asServed(entry) }, own, latest);
  });
  api.listRolePermissions.mockResolvedValue(ROLES);
  // Only the files that change answers stand in for these.
  if (vi.isMockFunction(api.approveCompliance)) {
    api.approveCompliance.mockImplementation(async (id, at) =>
      asServed(approve(shownIs(id, at, "in_effect").id)),
    );
    api.takeTenderosAnswer.mockImplementation(async (id, at) =>
      asServed(take(shownIs(id, at, "read_for_latest").id)),
    );
    api.patchCompliance.mockImplementation(async (id, { updated_at, ...body }) =>
      asServed(patch(shownIs(id, updated_at, "in_effect", "read_for_latest").id, body)),
    );
    api.confirmCompliance.mockImplementation(async (_bid, items) => {
      const { confirmed, left_out } = confirmMany(items);
      return { confirmed: confirmed.map(asServed), left_out };
    });
  }
}

// How often each act was sent.
export const acts = () => ({
  approve: api.approveCompliance.mock.calls.length,
  take: api.takeTenderosAnswer.mock.calls.length,
  change: api.patchCompliance.mock.calls.length,
  many: api.confirmCompliance.mock.calls.length,
  check: api.checkCompliance.mock.calls.length,
});

export async function show({
  role = "bid_manager",
  name = ASHA.name,
  id = ASHA.id,
  // The end of the address: "#ELIG-005".
  at = "",
}: { role?: string; name?: string; id?: string; at?: string } = {}) {
  const actions = actionsOf(role);
  answers.opens = actions.includes("view_money_papers");
  const me = person({ id, display_name: name }, [membership({ role, actions })]);
  render(
    <AuthContext.Provider
      value={{
        meResponse: me,
        organizationId: "org-1",
        selectOrganization: () => {},
        refresh: async () => {},
        logout: async () => {},
        loggedOut: false,
      }}
    >
      <AnnounceContext.Provider value={(words) => void said.push(words)}>
        <GateDecisions>
          <MemoryRouter initialEntries={[`/tenders/b1/compliance${at}`]}>
            <Routes>
              <Route path="/tenders/:tenderId/compliance" element={<Compliance />} />
              <Route path="*" element={<TestElsewhere />} />
            </Routes>
          </MemoryRouter>
        </GateDecisions>
      </AnnounceContext.Provider>
    </AuthContext.Provider>,
  );
  await settle();
}

// ------------------------------------------------------------ what is on the page

const codesIn = (section: Element) =>
  [...section.querySelectorAll(".requirement__row")].map(
    (each) => /[A-Z]+-\d+/.exec(each.querySelector(".requirement__meta")!.textContent!)![0],
  );

// Each heading with the codes under it, in the page's order. The met ones stand
// in groups under one heading, which has none itself.
export const list = () =>
  [...document.querySelectorAll(".requirement-list section")].map((section) => {
    const heading = section.querySelector("h2, h3")!.textContent!;
    const isOverGroups = section.querySelector("section") !== null;
    return [heading, ...(isOverGroups ? [] : codesIn(section))];
  });
