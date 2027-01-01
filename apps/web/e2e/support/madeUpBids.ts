import type { Page, Route } from "@playwright/test";

import type { Role } from "./people.js";

// The bids of an organisation, made up in this browser, so that a state of
// Home or Bids does not need runs and reviews on the server. Who is signed in,
// the roles and everything else are the real api's, unless a state says
// otherwise. home.spec.ts uses no made-up answer.
//
// Deadlines are days from `today`, at an IST time. The browser's clock is held
// at `today` (its timers still run), so the words on a row, and the Tab stops
// that read them, are the same on any day the harness runs. By default it is
// the canvas's own afternoon, so its data comes back on its own dates (12 days
// to 12 Dec).
export const CANVAS_DAY = new Date("2026-11-30T14:00:00+05:30");

type Gate = {
  gate_type: "compliance_review";
  status_counts: Record<string, number>;
  requestedAt: string;
  deciders: { name: string; me?: true }[];
  // How many that need a person are closed to this one. Left out: none.
  closed?: number;
};

export type MadeUpBid = {
  name: string;
  client?: string;
  // INR, as the api writes it ("960000000.00").
  value?: string;
  // [days from today, "HH:MM" IST], or null for no deadline.
  due: [number, string] | null;
  status?: "created" | "submitted" | "won" | "lost" | "withdrawn";
  phase?: 1 | 2 | 3;
  documents?: { total: number; parsed: number; failed: number };
  run?: { status: string; step: string | null; extraction?: { done: number; total: number } };
  gate?: Gate;
  outcome?: { kind: string; by?: string; daysAgo?: number; code?: string };
};

const LABELS = { 1: "The tender", 2: "Our response", 3: "Submission" } as const;

// The canvas's five open bids, closest deadline first.
export const CANVAS_BIDS: MadeUpBid[] = [
  {
    name: "Port operations platform",
    client: "Coastal Ports Authority",
    value: "384000000.00",
    due: [12, "15:00"],
    phase: 3,
    documents: { total: 4, parsed: 4, failed: 0 },
    run: { status: "completed", step: "awaiting_final_approval" },
    outcome: { kind: "signed_off", by: "Meera Iyer", daysAgo: 1 },
  },
  {
    name: "Signalling and telecom works, Phase 2",
    client: "Kaveri Metro Rail Corporation",
    value: "960000000.00",
    due: [18, "15:00"],
    phase: 2,
    documents: { total: 6, parsed: 6, failed: 0 },
    run: { status: "waiting_for_human", step: "awaiting_compliance_review" },
    gate: {
      gate_type: "compliance_review",
      status_counts: {
        fully_compliant: 34,
        partially_compliant: 2,
        evidence_unavailable: 1,
        clarification_required: 1,
      },
      requestedAt: "10:12",
      deciders: [{ name: "Asha Rao", me: true }, { name: "Vikram Menon" }, { name: "Meera Iyer" }],
    },
  },
  {
    name: "Canal automation and SCADA",
    client: "Godavari Irrigation Department",
    value: "140000000.00",
    due: [26, "17:00"],
    documents: { total: 3, parsed: 3, failed: 0 },
    run: { status: "failed", step: "extracting_requirements" },
    outcome: { kind: "failed", code: "TIMED_OUT" },
  },
  {
    name: "Patient records digitisation",
    client: "Sahyadri Health Mission",
    value: "210000000.00",
    due: [39, "17:00"],
    documents: { total: 5, parsed: 5, failed: 0 },
    run: {
      status: "running",
      step: "extracting_requirements",
      extraction: { done: 12, total: 30 },
    },
  },
  {
    name: "Billing platform renewal",
    client: "Narmada Water Board",
    due: [53, "15:00"],
  },
];

// One bid each way a deadline can read.
export const DEADLINE_BIDS: MadeUpBid[] = [
  {
    name: "Ring road toll system",
    client: "Highways Authority",
    value: "52000000.00",
    due: [-2, "15:00"],
  },
  { name: "Depot energy audit", client: "City Transport", due: [0, "23:30"] },
  {
    name: "Harbour crane telemetry",
    client: "Coastal Ports Authority",
    value: "8500000.00",
    due: [1, "11:00"],
    phase: 3,
    run: { status: "completed", step: "awaiting_final_approval" },
    outcome: { kind: "signed_off", by: "Meera Iyer", daysAgo: 0 },
  },
  {
    name: "School meals logistics",
    client: "Education Department",
    due: [3, "17:00"],
    documents: { total: 2, parsed: 2, failed: 0 },
  },
  { name: "Museum ticketing", due: null, documents: { total: 3, parsed: 2, failed: 1 } },
];

// Closed bids, for the Bids page's chips.
export const CLOSED_BIDS: MadeUpBid[] = [
  // Signed off, then won: every phase done.
  {
    name: "Water meter rollout",
    client: "Narmada Water Board",
    value: "61000000.00",
    due: [-20, "15:00"],
    status: "won",
    phase: 3,
    documents: { total: 3, parsed: 3, failed: 0 },
    run: { status: "completed", step: "awaiting_final_approval" },
    outcome: { kind: "signed_off", by: "Meera Iyer", daysAgo: 25 },
  },
  // Submitted elsewhere, with no run here: no phase done.
  {
    name: "Bus shelter displays",
    client: "City Transport",
    due: [-6, "17:00"],
    status: "submitted",
  },
  // Withdrawn while its run was in the response: the tender done, no more.
  {
    name: "Bridge inspection drones",
    client: "Public Works Department",
    due: [-2, "12:00"],
    status: "withdrawn",
    phase: 2,
    documents: { total: 2, parsed: 2, failed: 0 },
    run: { status: "cancelled", step: "running_specialists" },
    outcome: { kind: "cancelled" },
  },
];

// Names as long as people type them, one with no space to break at.
export const LONG_NAME_BIDS: MadeUpBid[] = [
  {
    name: "Design, supply, installation, testing and commissioning of the integrated signalling, telecom and passenger information systems for Phase 2",
    client: "Kaveri Metro Rail Corporation Limited, Signalling and Telecommunications Directorate",
    value: "12345678901.00",
    due: [5, "15:00"],
  },
  {
    name: "ஒருங்கிணைந்தகுடிநீர்விநியோகக்கண்காணிப்புமற்றும்கட்டுப்பாட்டுஅமைப்பு",
    client: "தமிழ்நாடுகுடிநீர்வடிகால்வாரியம்",
    due: [9, "17:00"],
  },
];

// An IST wall-clock time some days from `today`, with its offset.
export function istAt(today: Date, days: number, time: string): string {
  const ist = new Date(today.getTime() + 330 * 60_000);
  ist.setUTCDate(ist.getUTCDate() + days);
  return `${ist.toISOString().slice(0, 10)}T${time}:00+05:30`;
}

// How often a run may be sent back, as the api has it by default.
export const MOST_SEND_BACKS = 3;

// The list's item for one made-up bid. The Bid page's read of one bid answers
// with the same item (madeUpBid.ts builds on this one).
export function bidItem(bid: MadeUpBid, i: number, me: { id: string }, today: Date) {
  const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`;
  const due = bid.due === null ? null : istAt(today, bid.due[0], bid.due[1]);
  const phase = bid.phase ?? 1;
  const outcome = bid.outcome && {
    kind: bid.outcome.kind,
    gate_type: bid.outcome.kind === "signed_off" ? "final_readiness" : null,
    decided_by: bid.outcome.by ? `made-up-${bid.outcome.by}` : null,
    decided_by_name: bid.outcome.by ?? null,
    decided_at:
      bid.outcome.daysAgo === undefined ? null : istAt(today, -bid.outcome.daysAgo, "11:40"),
    reason: bid.outcome.code
      ? { code: bid.outcome.code, message: "Timed out taking requirements" }
      : null,
  };
  const gate = bid.gate && {
    gate_id: `${id}-gate`,
    gate_type: bid.gate.gate_type,
    requested_at: istAt(today, 0, bid.gate.requestedAt),
    deciders: bid.gate.deciders.map((one, n) => ({
      user_id: one.me ? me.id : `made-up-${n}`,
      display_name: one.name,
      role: "approver",
    })),
    can_decide: bid.gate.deciders.some((one) => one.me),
    summary: {
      compliance_entry_count: Object.values(bid.gate.status_counts).reduce((a, b) => a + b, 0),
      pending_count: 0,
      high_risk_count: 1,
      status_counts: bid.gate.status_counts,
    },
    closed_needs_judgement_count: bid.gate.closed ?? 0,
  };
  return {
    id,
    organization_id: "made-up",
    name: bid.name,
    client_name: bid.client ?? null,
    tender_number: null,
    estimated_value: bid.value ?? null,
    submission_due_at: due,
    submission_due_date: due?.slice(0, 10) ?? null,
    due_time_set: due !== null,
    status: bid.status ?? "created",
    state_version: 1,
    created_by: me.id,
    created_by_name: "Asha Rao",
    created_at: istAt(today, 0, "09:00"),
    updated_at: istAt(today, 0, "09:00"),
    phase: { number: phase, label: LABELS[phase] },
    documents: bid.documents ?? { total: 0, parsed: 0, failed: 0 },
    run: bid.run
      ? {
          id: `${id}-run`,
          status: bid.run.status,
          step: bid.run.step,
          revision_count: 0,
          max_revisions: 2,
          send_back_count: 0,
          max_send_backs: MOST_SEND_BACKS,
          started_at: istAt(today, 0, "09:30"),
          completed_at: null,
          extraction: bid.run.extraction ?? null,
        }
      : null,
    open_gate: gate ?? null,
    outcome: outcome ?? null,
  };
}

type Me = { user: { id: string }; memberships: { role: Role; actions: string[] }[] };

// Opens the page again with these bids. `role` changes Asha's role in the
// organisation shown, with no action at all unless `actions` names some.
export async function showBids(
  page: Page,
  {
    open = CANVAS_BIDS,
    closed = [],
    answers = "bids",
    role,
    actions,
    members,
    inNone = false,
    today = CANVAS_DAY,
  }: {
    open?: MadeUpBid[];
    closed?: MadeUpBid[];
    // What reading the list comes to. "never" leaves it loading.
    answers?: "bids" | "never" | "fails";
    role?: Role;
    actions?: string[];
    // How many people the organisation has, for First time's team part.
    members?: number;
    inNone?: boolean;
    today?: Date;
  } = {},
): Promise<void> {
  let me: Me["user"] = { id: "made-up-me" };
  await page.route("**/api/auth/me", async (route) => {
    const response = await route.fetch();
    const json = (await response.json()) as Me;
    me = json.user;
    const [here, ...more] = json.memberships;
    const mine = role === undefined ? here : { ...here, role, actions: actions ?? [] };
    await route.fulfill({
      response,
      json: { ...json, memberships: inNone ? [] : [mine, ...more] },
    });
  });
  await page.route(
    (url) => /\/api\/organizations\/[^/]+\/tenders$/.test(url.pathname),
    async (route: Route) => {
      if (route.request().method() !== "GET") return route.fallback();
      if (answers === "never") return;
      if (answers === "fails") return route.fulfill({ status: 500, json: {} });
      const state = new URL(route.request().url()).searchParams.get("state") ?? "open";
      const chosen = state === "closed" ? closed : state === "all" ? [...open, ...closed] : open;
      await route.fulfill({ json: chosen.map((bid, i) => bidItem(bid, i, me, today)) });
    },
  );
  if (members !== undefined) {
    await page.route("**/api/organizations/*/members", async (route) => {
      const json = Array.from({ length: members }, (_, i) => ({
        user_id: i === 0 ? me.id : `made-up-${i}`,
        display_name: i === 0 ? "Asha Rao" : `Colleague ${i}`,
        role: i === 0 ? "admin" : "approver",
        email: null,
      }));
      await route.fulfill({ json });
    });
  }
  await page.clock.setFixedTime(today);
  await page.reload();
}
