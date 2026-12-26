import { ApiError, getTender, listDocuments, listGates, listWorkflowTasks } from "../api/client";
import type {
  BidListItemResponse,
  DocumentResponse,
  GateResponse,
  WorkflowTaskResponse,
} from "../api/client";
import { isActiveRunStatus } from "../status/runStatuses";

// Every read the Bid page makes of the bid itself, and when. The api allows
// 100 requests a minute from one address (rate_limit.py), shared by every tab
// and every person behind it, so the page reads little and never in a burst.
//
// A round is one read of the bid (GET /tenders/{id}), then only what that
// answer gives a reason for:
// - the documents, when their counts changed or requirement extraction began
//   or ended (which changes what each file says), and for a stream message
//   while the requirements are taken: which files the run is reading then
//   changes with nothing on the bid to show it (the run records its list after
//   the step has begun, and while it waits to try again it reads none), and
//   the api sends a message each time;
// - the reviews, when the run, its step, its open review or its ending changed;
// - the tasks, for a stream message, when the bid read shows the run going or
//   waiting for a person. Every event on the stream is a change to the run or
//   to one of its tasks, so a message always means the tasks may have changed,
//   whatever the bid looked like before it and after it. A round that joins a
//   message with a poll, the window coming back or an opening is a message's
//   round. An opening's own round, and a person's press, read the tasks only
//   while TenderOS is working; a poll's round never does.
//
// Rounds are asked for by the run's stream, by the page's own poll (progress
// writes no event, so the stream alone would leave "12 of 30 parts" standing
// still), and by the window coming back. Whoever asks, at most one round
// starts every ROUND_GAP_MS. A round asked for inside the gap is not dropped:
// it runs when the gap ends, so the last change always reaches the page.
//
// Two things are not held by the gap. What a person presses (Check again,
// Start, Cancel) reads at once. And so does the read after a run's stream
// opens for the first time: it is the one that shows what changed between the
// page's first read and the stream's start, and held back it would leave a
// review that is already decided on the page for up to 5 seconds. The gap is
// counted from it. A reconnect's read is held like any other, so a stream
// that keeps dropping cannot add requests.
//
// Not a hook: the timing is plain code with a clock, so a test can drive it
// with fake timers and no rendering. useBidReads.ts holds one for the page.

export const ROUND_GAP_MS = 5_000;
// After a 429 with no Retry-After: the api's window is 60 seconds.
export const BUSY_WAIT_MS = 60_000;

// Why a round is asked for. "message" and "open" are the run's stream: a
// message came, or a connection opened (ask for that one through opened()).
// "now" is a person's press or the page opening.
export type Why = "message" | "open" | "poll" | "focus" | "now";

export interface BidReadsNow {
  // Null until the first answer.
  bid: BidListItemResponse | null;
  docs: DocumentResponse[] | null;
  // Null with no run, and until read.
  gates: GateResponse[] | null;
  tasks: WorkflowTaskResponse[] | null;
  // The first read failed: its status, or null when no answer came.
  failed: { status: number | null } | null;
  // The bid is not there, or is in an organisation this person is not in.
  gone: boolean;
  // A later read of the bid failed; the page shows the last one read.
  stale: boolean;
  // One part failed while the bid itself was read.
  docsFailed: boolean;
  gatesFailed: boolean;
}

const EMPTY: BidReadsNow = {
  bid: null,
  docs: null,
  gates: null,
  tasks: null,
  failed: null,
  gone: false,
  stale: false,
  docsFailed: false,
  gatesFailed: false,
};

export interface ReaderParts {
  getTender: typeof getTender;
  listDocuments: typeof listDocuments;
  listGates: typeof listGates;
  listWorkflowTasks: typeof listWorkflowTasks;
}

const REAL_PARTS: ReaderParts = { getTender, listDocuments, listGates, listWorkflowTasks };

// TenderOS has the bid: a run is going and no review is open. The same test
// as bidState.ts's "working", without the role.
export function isWorking(bid: BidListItemResponse): boolean {
  return (
    bid.status === "created" &&
    bid.outcome?.kind !== "signed_off" &&
    bid.open_gate === null &&
    bid.run !== null &&
    isActiveRunStatus(bid.run.status)
  );
}

const extracting = (bid: BidListItemResponse) => bid.run?.step === "extracting_requirements";

function docsMoved(before: BidListItemResponse, after: BidListItemResponse): boolean {
  const a = before.documents;
  const b = after.documents;
  return (
    a.total !== b.total ||
    a.parsed !== b.parsed ||
    a.failed !== b.failed ||
    extracting(before) !== extracting(after) ||
    before.run?.id !== after.run?.id
  );
}

function runMoved(before: BidListItemResponse, after: BidListItemResponse): boolean {
  return (
    before.status !== after.status ||
    before.run?.id !== after.run?.id ||
    before.run?.status !== after.run?.status ||
    before.run?.step !== after.run?.step ||
    before.open_gate?.gate_id !== after.open_gate?.gate_id ||
    before.outcome?.kind !== after.outcome?.kind
  );
}

function errorCode(err: ApiError): string | null {
  const code = (err.body as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof code === "string" ? code : null;
}

// The api answers 404 for a bid that is not there and 403 ORG_ACCESS_DENIED
// for one in an organisation this person is not in. To the person both are
// the same: this bid is not here. Edit details and the full history ask it too.
export function isGone(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  return err.status === 404 || (err.status === 403 && errorCode(err) === "ORG_ACCESS_DENIED");
}

export class BidReader {
  private readonly tenderId: string;
  private readonly parts: ReaderParts;
  private now: BidReadsNow = EMPTY;
  private readonly listeners = new Set<() => void>();
  private stopped = true;
  // What the next round is asked for, and who waits on it.
  private reasons = new Set<Why>();
  private waiting: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inRound = false;
  private lastStart = Number.NEGATIVE_INFINITY;
  // After a 429: no round by itself before this.
  private heldUntil = 0;
  // The run whose stream has opened once, and whether the next round is that
  // first opening's: it does not wait for the gap.
  private openedRun: string | null = null;
  private firstOpening = false;
  // Each part's reads are numbered, so an older answer never replaces a newer.
  private sent = { docs: 0, gates: 0, tasks: 0 };
  private shown = { docs: 0, gates: 0, tasks: 0 };

  constructor(tenderId: string, parts: ReaderParts = REAL_PARTS) {
    this.tenderId = tenderId;
    this.parts = parts;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): BidReadsNow => this.now;

  // The page opened. Reads everything the bid gives a reason for.
  start = () => {
    this.stopped = false;
    void this.ask("now");
  };

  // The page went. Nothing more is read, and no late answer is applied.
  stop = () => {
    this.stopped = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    for (const done of this.waiting.splice(0)) done();
  };

  // Asks for a round. The promise ends when a round that started after the
  // asking has read the bid, or the page went.
  ask = (why: Why): Promise<void> => {
    if (this.stopped) return Promise.resolve();
    return new Promise((resolve) => {
      this.reasons.add(why);
      this.waiting.push(resolve);
      this.schedule();
    });
  };

  // A connection of this run's stream opened. The first one's read runs at
  // once; a reconnect's waits for the gap.
  opened = (runId: string): Promise<void> => {
    if (this.stopped) return Promise.resolve();
    if (this.openedRun !== runId) {
      this.openedRun = runId;
      this.firstOpening = true;
    }
    return this.ask("open");
  };

  private schedule(): void {
    if (this.inRound) return;
    const pressed = this.reasons.has("now");
    const atOnce = pressed || this.firstOpening;
    if (this.timer !== null) {
      if (!atOnce) return;
      clearTimeout(this.timer);
      this.timer = null;
    }
    // A press skips the wait after a 429 as well; nothing the page does by
    // itself does.
    const at = pressed
      ? 0
      : Math.max(this.firstOpening ? 0 : this.lastStart + ROUND_GAP_MS, this.heldUntil);
    this.timer = setTimeout(
      () => {
        this.timer = null;
        void this.round();
      },
      Math.max(0, at - Date.now()),
    );
  }

  private async round(): Promise<void> {
    if (this.stopped) return;
    const reasons = this.reasons;
    const waiting = this.waiting;
    this.reasons = new Set();
    this.waiting = [];
    this.firstOpening = false;
    this.inRound = true;
    this.lastStart = Date.now();
    try {
      await this.read(reasons);
    } finally {
      this.inRound = false;
      for (const done of waiting) done();
      // Asked for while this one was being read: it may be about a change
      // this round did not see.
      if (this.reasons.size > 0 && !this.stopped) this.schedule();
    }
  }

  private async read(reasons: ReadonlySet<Why>): Promise<void> {
    const before = this.now.bid;
    let bid: BidListItemResponse;
    try {
      bid = await this.parts.getTender(this.tenderId);
    } catch (err) {
      if (!this.stopped) this.bidFailed(err);
      return;
    }
    if (this.stopped) return;

    // The first answer, or a person's press: read every part.
    const full = before === null || reasons.has("now");
    const run = bid.run;
    // With no run there are no reviews and no tasks, whatever was shown.
    this.put({
      bid,
      failed: null,
      gone: false,
      stale: false,
      ...(run === null || run.id !== before?.run?.id ? { gates: null, tasks: null } : {}),
    });

    // The parts are sent and not waited for: the round is over once the bid
    // is read, so one slow part never holds the next round back. Each part
    // deals with its own failure.
    //
    // A message is about the run or one of its tasks, so its round reads what
    // the tasks say while the run can still change: the tasks, and the files
    // being read while the requirements are taken. Not judged by what the bid
    // looked like before and after: work that starts and ends between two
    // reads leaves a review on both sides.
    const forMessage = reasons.has("message") && run !== null && isActiveRunStatus(run.status);
    if (before === null || full || docsMoved(before, bid) || (forMessage && extracting(bid))) {
      void this.readDocs();
    }
    if (run === null) return;
    // A window coming back reads an open review again: its live counts move
    // as answers are approved elsewhere, and no message says so.
    const reviewAgain = reasons.has("focus") && bid.open_gate !== null;
    if (before === null || full || reviewAgain || runMoved(before, bid)) {
      void this.readGates(run.id);
    }
    const forOpening = (full || reasons.has("open")) && isWorking(bid);
    if (forMessage || forOpening) void this.readTasks(run.id);
  }

  private bidFailed(err: unknown): void {
    if (isGone(err)) {
      this.put({ ...EMPTY, gone: true });
      return;
    }
    if (err instanceof ApiError && err.status === 429) {
      const wait = err.retryAfterSeconds === null ? BUSY_WAIT_MS : err.retryAfterSeconds * 1000;
      this.heldUntil = Date.now() + wait;
    }
    const status = err instanceof ApiError ? err.status : null;
    this.put(this.now.bid === null ? { failed: { status } } : { stale: true });
  }

  private async readDocs(): Promise<void> {
    const number = ++this.sent.docs;
    try {
      const docs = await this.parts.listDocuments(this.tenderId);
      if (this.stopped || number < this.shown.docs) return;
      this.shown.docs = number;
      this.put({ docs, docsFailed: false });
    } catch {
      if (this.stopped || number < this.shown.docs) return;
      this.put({ docsFailed: true });
    }
  }

  // A late answer for a run the bid no longer shows is dropped.
  private current(runId: string): boolean {
    return !this.stopped && this.now.bid?.run?.id === runId;
  }

  private async readGates(runId: string): Promise<void> {
    const number = ++this.sent.gates;
    try {
      const gates = await this.parts.listGates(runId);
      if (!this.current(runId) || number < this.shown.gates) return;
      this.shown.gates = number;
      this.put({ gates, gatesFailed: false });
    } catch {
      if (!this.current(runId) || number < this.shown.gates) return;
      this.put({ gatesFailed: true });
    }
  }

  private async readTasks(runId: string): Promise<void> {
    const number = ++this.sent.tasks;
    try {
      const tasks = await this.parts.listWorkflowTasks(runId);
      if (!this.current(runId) || number < this.shown.tasks) return;
      this.shown.tasks = number;
      this.put({ tasks });
    } catch {
      // The tasks only add the words about a retry. Without them the page
      // says what the bid's own read says.
    }
  }

  private put(change: Partial<BidReadsNow>): void {
    this.now = { ...this.now, ...change };
    for (const listener of [...this.listeners]) listener();
  }
}
