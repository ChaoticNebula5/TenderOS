// Plan item 66, PR 46 (decision 0141): the golden-path spec's wait for a
// gate to open, on the run's own state instead of a fixed budget per gate.
//
// The frozen spec gave each gate a fixed budget (450 s for the requirement
// review gate) and reloaded the screen until the panel's Approve showed. On
// the live provider that was too short while the run was healthy: the
// requirement gate opened after 14.6 and 10.5 minutes on the first Gemini
// run and after 7.9 minutes on the second, each time working through the
// provider's 503s.
//
// This waits as long as the run makes progress, and no longer:
// - it returns as soon as the awaited gate is open;
// - it fails at once when the run has ended, or waits at another gate;
// - it fails when nothing in the run has changed for the stall window;
// - it stops at a ceiling even while the run moves.
//
// Everything here is pure: the reads and the clock come in as arguments, so
// runWait.test.ts drives it without a browser or a stack. The spec supplies
// reads that call the API and a clock on the real time.

// The backend's active run statuses (db/models/workflow.py,
// ACTIVE_RUN_STATUSES). Any other status is an ended run: completed,
// failed, cancelled, or ended by a reviewer's Request changes.
const ACTIVE_RUN_STATUSES = new Set(["queued", "running", "waiting_for_human"]);

const MINUTE_MS = 60_000;

export type RunWaitLimits = {
  // How long the run may go with no change at all before the wait fails.
  stallMs: number;
  // The longest the wait lasts, even while the run makes progress.
  ceilingMs: number;
  // The pause between two reads.
  intervalMs: number;
};

// Fake provider (CI and local): every model answer is immediate, so a gate
// that has not opened in 5 minutes is a failure. The stall window is longer
// than the ceiling, so the ceiling decides.
export const FAKE_PROVIDER_LIMITS: RunWaitLimits = {
  stallMs: 10 * MINUTE_MS,
  ceilingMs: 5 * MINUTE_MS,
  intervalMs: 2_000,
};

// Live provider (item 66's Q3 a): a 10-minute stall window and a 25-minute
// ceiling per gate, about 1.7 times the slowest gate measured so far (14.6
// minutes). Both are estimates, to be sized again from the next live run's
// own measured waits.
export const LIVE_PROVIDER_LIMITS: RunWaitLimits = {
  stallMs: 10 * MINUTE_MS,
  ceilingMs: 25 * MINUTE_MS,
  intervalMs: 5_000,
};

// The spec's live mode: set E2E_LIVE_PROVIDER=1 for a run against the live
// provider. Anything else is the fake provider's limits.
export function isLiveProviderRun(env: Record<string, string | undefined>): boolean {
  return env.E2E_LIVE_PROVIDER === "1";
}

export function runWaitLimits(live: boolean): RunWaitLimits {
  return live ? LIVE_PROVIDER_LIMITS : FAKE_PROVIDER_LIMITS;
}

// What one read of the run says, in the terms the wait decides on.
export type RunSnapshot = {
  // The newest run's status, or null before the bid has a run.
  runStatus: string | null;
  // The awaited gate is open (pending).
  gateOpen: boolean;
  // The type of another gate the run waits at, or null.
  otherPendingGate: string | null;
  // Changes whenever the run makes progress (see progressKey).
  progress: string;
};

// The API's shapes, only the fields the wait reads.
export type RunRow = { id: string; status: string; created_at: string };
export type GateRow = { gate_type: string; status: string };
export type TaskRow = {
  task_key: string;
  status: string;
  attempt_count: number;
  retry_due_at?: string | null;
  waiting_on_provider?: boolean;
};

// The bid's newest run, by created_at; null when it has none.
export function newestRun<T extends RunRow>(runs: readonly T[]): T | null {
  let newest: T | null = null;
  for (const run of runs) {
    if (newest === null || Date.parse(run.created_at) > Date.parse(newest.created_at)) {
      newest = run;
    }
  }
  return newest;
}

// Progress is any change in the run's status, a task's status, attempts or
// next retry time, or a gate's status. A task retrying after a provider
// error changes its attempts or retry time, so a run working through 503s
// counts as moving; a run where nothing changes does not.
export function progressKey(
  runStatus: string | null,
  tasks: readonly TaskRow[],
  gates: readonly GateRow[],
): string {
  const taskParts = tasks
    .map(
      (t) =>
        `${t.task_key}:${t.status}:${t.attempt_count}:${t.retry_due_at ?? ""}:${t.waiting_on_provider ? 1 : 0}`,
    )
    .sort();
  const gateParts = gates.map((g) => `${g.gate_type}:${g.status}`).sort();
  return [`run:${runStatus ?? "none"}`, ...taskParts, ...gateParts].join("|");
}

export function runSnapshot(
  run: RunRow | null,
  tasks: readonly TaskRow[],
  gates: readonly GateRow[],
  awaitedGateType: string,
): RunSnapshot {
  const pending = gates.filter((g) => g.status === "pending");
  const other = pending.find((g) => g.gate_type !== awaitedGateType);
  return {
    runStatus: run?.status ?? null,
    gateOpen: pending.some((g) => g.gate_type === awaitedGateType),
    otherPendingGate: other?.gate_type ?? null,
    progress: progressKey(run?.status ?? null, tasks, gates),
  };
}

export type RunWaitClock = {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

export type RunWaitFailure = "run_ended" | "other_gate" | "stalled" | "ceiling";

export class RunWaitError extends Error {
  readonly reason: RunWaitFailure;

  constructor(reason: RunWaitFailure, message: string) {
    super(message);
    this.name = "RunWaitError";
    this.reason = reason;
  }
}

function minutes(ms: number): string {
  return `${(ms / MINUTE_MS).toFixed(1)} min`;
}

// Reads until the awaited gate is open and returns how long that took, in
// milliseconds. Throws RunWaitError with the reason the wait gave up.
export async function waitForRunGate(
  read: () => Promise<RunSnapshot>,
  gateLabel: string,
  limits: RunWaitLimits,
  clock: RunWaitClock,
): Promise<number> {
  const started = clock.now();
  let lastProgress: string | null = null;
  let lastProgressAt = started;
  for (;;) {
    const snapshot = await read();
    const now = clock.now();
    const elapsed = now - started;
    if (snapshot.gateOpen) return elapsed;
    if (snapshot.runStatus !== null && !ACTIVE_RUN_STATUSES.has(snapshot.runStatus)) {
      throw new RunWaitError(
        "run_ended",
        `the run ended (${snapshot.runStatus}) before the ${gateLabel} opened, after ${minutes(elapsed)}`,
      );
    }
    if (snapshot.otherPendingGate !== null) {
      throw new RunWaitError(
        "other_gate",
        `the run waits at the ${snapshot.otherPendingGate} gate, not the ${gateLabel}, after ${minutes(elapsed)}`,
      );
    }
    if (snapshot.progress !== lastProgress) {
      lastProgress = snapshot.progress;
      lastProgressAt = now;
    }
    if (now - lastProgressAt >= limits.stallMs) {
      throw new RunWaitError(
        "stalled",
        `nothing in the run changed for ${minutes(now - lastProgressAt)} while waiting for the ${gateLabel}`,
      );
    }
    if (elapsed >= limits.ceilingMs) {
      throw new RunWaitError(
        "ceiling",
        `the ${gateLabel} did not open within the ${minutes(limits.ceilingMs)} ceiling, though the run was still moving`,
      );
    }
    await clock.sleep(limits.intervalMs);
  }
}
