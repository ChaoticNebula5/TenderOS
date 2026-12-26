import { istAt } from "./madeUpBids.js";
import type { MadeUpBidPage, Person } from "./madeUpBid.js";

// A made-up bid's history (GET /tenders/{id}/history), for madeUpBid.ts to
// answer with. Most of it is worked out from the bid itself: made, its files
// added, its run started and ended, each review decided, and each time it was
// marked. So the history cannot say something else than the page beside it.
// What the bid does not hold, an edited section for one, a state adds as
// `history`.

export type HistoryKey =
  | "bid_created"
  | "bid_details_edited"
  | "bid_marked_lost"
  | "bid_marked_submitted"
  | "bid_marked_withdrawn"
  | "bid_marked_won"
  | "bid_reopened"
  | "candidate_selected"
  | "compliance_approved"
  | "compliance_overridden"
  | "document_added"
  | "knowledge_deselected"
  | "pricing_finding_resolved"
  | "proposal_section_edited"
  | "redteam_finding_resolved"
  | "requirement_confirmed"
  | "requirement_edited"
  | "review_decided"
  | "review_sent_back"
  | "run_cancelled"
  | "run_started"
  | "run_stopped_timed_out"
  | "run_stopped_worker_lost"
  | "submission_pack_built"
  | "submission_pack_requested"
  | "work_finished";

// What an action was done to, as the api labels it.
type Label = { code?: string; name?: string; detail?: string };
// [days ago, "HH:MM" IST].
type Moment = [number, string];

export type MadeUpEntry = {
  by: Person | "TenderOS";
  // How many rows of each action.
  did: Partial<Record<HistoryKey, number>>;
  // The newest row, and the oldest when it is another one.
  when: Moment;
  from?: Moment;
  labels?: Partial<Record<HistoryKey, Label[]>>;
  // Only people who see pricing get it.
  pricing?: true;
};

export type BidStatus = "created" | "submitted" | "won" | "lost" | "withdrawn";

// The bid was marked submitted, won, lost or withdrawn, or opened again.
export type MadeUpMark = { as: BidStatus; by: Person; when: Moment };

const MARKED: Record<BidStatus, HistoryKey> = {
  created: "bid_reopened",
  submitted: "bid_marked_submitted",
  won: "bid_marked_won",
  lost: "bid_marked_lost",
  withdrawn: "bid_marked_withdrawn",
};

const names = (all: readonly string[]): Label[] => all.slice(0, 3).map((name) => ({ name }));

function entriesOf(made: MadeUpBidPage, me: Person): MadeUpEntry[] {
  const { bid, files = [], reviews = [], marked = [], history = [] } = made;
  const decided = reviews.filter((one) => one.when !== undefined && !one.closedByCancel);
  // The run started the day before its first review was decided, and the bid
  // was made that morning, or the day before for a run started at night.
  const first = decided.length === 0 ? 0 : Math.max(...decided.map((one) => one.when![0])) + 1;
  const started = made.startedAt ?? "09:30";
  const created = started < "09:20" ? first + 1 : first;
  const ended: Moment = Array.isArray(made.endedAt) ? made.endedAt : [0, made.endedAt ?? "11:40"];

  return [
    ...history,
    ...marked.map(({ as, by, when }): MadeUpEntry => ({ by, did: { [MARKED[as]]: 1 }, when })),
    ...decided.map((review): MadeUpEntry => {
      const key = review.sendBackTo === undefined ? "review_decided" : "review_sent_back";
      return {
        by: review.by ?? me,
        did: { [key]: 1 },
        when: review.when!,
        labels: { [key]: [{ name: review.type, detail: review.status }] },
      };
    }),
    ...(bid.outcome?.kind === "cancelled"
      ? [{ by: me, did: { run_cancelled: 1 }, when: ended }]
      : []),
    ...(bid.outcome?.kind === "failed"
      ? [{ by: "TenderOS" as const, did: { run_stopped_timed_out: 1 }, when: ended }]
      : []),
    ...(bid.run ? [{ by: me, did: { run_started: 1 }, when: [first, started] as Moment }] : []),
    ...(files.length === 0
      ? []
      : [
          {
            by: me,
            did: { document_added: files.length },
            when: [created, "09:12"] as Moment,
            labels: { document_added: names(files.map((file) => file.name)) },
          },
        ]),
    { by: me, did: { bid_created: 1 }, when: [created, "09:05"] },
  ];
}

const PAGE = 20;

// One page of it, newest first. `cursor` is where the page starts.
export function historyPage(
  made: MadeUpBidPage,
  cursor: string | null,
  { today, me, seesPrices }: { today: Date; me: Person & { id: string }; seesPrices: boolean },
) {
  const all = entriesOf(made, me)
    .filter((one) => seesPrices || !one.pricing)
    .map((one, n) => ({
      id: `made-up-entry-${n}`,
      family: one.pricing ? "pricing" : "bid",
      actor:
        one.by === "TenderOS"
          ? { kind: "tenderos", user_id: null, display_name: null }
          : {
              kind: "person",
              user_id: one.by.me ? me.id : `made-up-${one.by.name}`,
              display_name: one.by.name,
            },
      at: istAt(today, -one.when[0], one.when[1]),
      first_at: istAt(today, -(one.from ?? one.when)[0], (one.from ?? one.when)[1]),
      count: Object.values(one.did).reduce((sum, rows) => sum + rows, 0),
      counts: one.did,
      labels: Object.fromEntries(
        Object.entries(one.labels ?? {}).map(([key, labels]) => [
          key,
          labels.map((label, at) => ({
            kind: "requirement",
            id: `made-up-target-${n}-${at}`,
            name: null,
            code: null,
            detail: null,
            ...label,
          })),
        ]),
      ),
    }))
    // Sorting keeps the order above for two of the same minute.
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const from = Number(cursor ?? 0);
  const next = from + PAGE;
  return {
    entries: all.slice(from, next),
    next_cursor: next < all.length ? String(next) : null,
  };
}
