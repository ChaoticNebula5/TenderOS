import { describe, expect, it } from "vitest";

import {
  FAKE_PROVIDER_LIMITS,
  LIVE_PROVIDER_LIMITS,
  RunWaitError,
  isLiveProviderRun,
  newestRun,
  progressKey,
  runSnapshot,
  runWaitLimits,
  waitForRunGate,
} from "./runWait.js";
import type { RunSnapshot, RunWaitClock, RunWaitLimits } from "./runWait.js";

// Plan item 66, PR 46: the golden-path spec's gate wait, driven by a fake
// clock and scripted reads. No browser, no stack, no real time passes.

const LIMITS: RunWaitLimits = { stallMs: 60_000, ceilingMs: 300_000, intervalMs: 10_000 };

// A clock whose sleep only moves its own time forward.
function fakeClock(): RunWaitClock & { slept: number } {
  let now = 1_000_000;
  const clock = {
    slept: 0,
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
      clock.slept += ms;
    },
  };
  return clock;
}

function snapshot(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return {
    runStatus: "running",
    gateOpen: false,
    otherPendingGate: null,
    progress: "p0",
    ...overrides,
  };
}

// Answers the scripted snapshots in order, then repeats the last one.
function scripted(snapshots: RunSnapshot[]): {
  read: () => Promise<RunSnapshot>;
  reads: () => number;
} {
  let i = 0;
  return {
    read: async () => snapshots[Math.min(i++, snapshots.length - 1)],
    reads: () => i,
  };
}

async function failure(promise: Promise<unknown>): Promise<RunWaitError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof RunWaitError) return err;
    throw err;
  }
  throw new Error("expected the wait to fail");
}

describe("waitForRunGate", () => {
  it("returns how long it waited once the awaited gate is open", async () => {
    const clock = fakeClock();
    const reads = scripted([
      snapshot(),
      snapshot({ progress: "p1" }),
      snapshot({ gateOpen: true }),
    ]);

    const waited = await waitForRunGate(reads.read, "Requirement review gate", LIMITS, clock);

    expect(waited).toBe(2 * LIMITS.intervalMs);
    expect(reads.reads()).toBe(3);
  });

  it("fails at once on a cancelled run, without waiting out the stall window", async () => {
    const clock = fakeClock();
    const reads = scripted([snapshot({ runStatus: "cancelled" })]);

    const err = await failure(waitForRunGate(reads.read, "Compliance review gate", LIMITS, clock));

    expect(err.reason).toBe("run_ended");
    expect(err.message).toContain("cancelled");
    expect(clock.slept).toBe(0);
    expect(reads.reads()).toBe(1);
  });

  it("fails at once on a failed run and on one ended by Request changes", async () => {
    for (const status of ["failed", "changes_requested", "completed"]) {
      const clock = fakeClock();
      const reads = scripted([snapshot(), snapshot({ runStatus: status })]);

      const err = await failure(
        waitForRunGate(reads.read, "Resource selection gate", LIMITS, clock),
      );

      expect(err.reason).toBe("run_ended");
      expect(clock.slept).toBe(LIMITS.intervalMs);
    }
  });

  it("keeps waiting while the run has not started or is queued", async () => {
    const clock = fakeClock();
    const reads = scripted([
      snapshot({ runStatus: null, progress: "none" }),
      snapshot({ runStatus: "queued", progress: "queued" }),
      snapshot({ runStatus: "waiting_for_human", gateOpen: true }),
    ]);

    const waited = await waitForRunGate(reads.read, "Requirement review gate", LIMITS, clock);

    expect(waited).toBe(2 * LIMITS.intervalMs);
  });

  it("fails at once when the run waits at another gate", async () => {
    const clock = fakeClock();
    const reads = scripted([
      snapshot({ runStatus: "waiting_for_human", otherPendingGate: "cost_budget" }),
    ]);

    const err = await failure(waitForRunGate(reads.read, "Compliance review gate", LIMITS, clock));

    expect(err.reason).toBe("other_gate");
    expect(err.message).toContain("cost_budget");
    expect(clock.slept).toBe(0);
  });

  it("fails at the stall window when nothing in the run changes", async () => {
    const clock = fakeClock();
    const reads = scripted([snapshot({ progress: "stuck" })]);

    const err = await failure(waitForRunGate(reads.read, "Requirement review gate", LIMITS, clock));

    expect(err.reason).toBe("stalled");
    // The first read sets the baseline; the wait gives up on the first read
    // at or past the stall window, not one interval later or earlier.
    expect(clock.slept).toBe(LIMITS.stallMs);
  });

  it("keeps waiting past the stall window while the run makes progress", async () => {
    const clock = fakeClock();
    // A new progress key on every read, for longer than the stall window,
    // then the gate opens.
    const moving = Array.from({ length: 12 }, (_, i) => snapshot({ progress: `p${i}` }));
    const reads = scripted([...moving, snapshot({ gateOpen: true })]);

    const waited = await waitForRunGate(reads.read, "Requirement review gate", LIMITS, clock);

    expect(waited).toBe(12 * LIMITS.intervalMs);
    expect(waited).toBeGreaterThan(LIMITS.stallMs);
  });

  it("measures the stall from the last change, not from the start", async () => {
    const clock = fakeClock();
    // Changes for 3 reads, then nothing changes.
    const reads = scripted([
      snapshot({ progress: "a" }),
      snapshot({ progress: "b" }),
      snapshot({ progress: "c" }),
      snapshot({ progress: "c" }),
    ]);

    const err = await failure(
      waitForRunGate(reads.read, "Commercial approval gate", LIMITS, clock),
    );

    expect(err.reason).toBe("stalled");
    expect(clock.slept).toBe(2 * LIMITS.intervalMs + LIMITS.stallMs);
  });

  it("stops at the ceiling even while the run keeps moving", async () => {
    const clock = fakeClock();
    let n = 0;
    const read = async () => snapshot({ progress: `p${n++}` });

    const err = await failure(waitForRunGate(read, "Requirement review gate", LIMITS, clock));

    expect(err.reason).toBe("ceiling");
    expect(clock.slept).toBe(LIMITS.ceilingMs);
  });
});

describe("runSnapshot", () => {
  const run = { id: "r", status: "waiting_for_human", created_at: "2026-11-30T10:00:00Z" };

  it("sees the awaited gate open only while it is pending", () => {
    const pending = runSnapshot(
      run,
      [],
      [{ gate_type: "compliance_review", status: "pending" }],
      "compliance_review",
    );
    const decided = runSnapshot(
      run,
      [],
      [{ gate_type: "compliance_review", status: "approved" }],
      "compliance_review",
    );

    expect(pending.gateOpen).toBe(true);
    expect(pending.otherPendingGate).toBeNull();
    expect(decided.gateOpen).toBe(false);
  });

  it("names another pending gate, and ignores decided ones", () => {
    const snap = runSnapshot(
      run,
      [],
      [
        { gate_type: "requirement_review", status: "approved" },
        { gate_type: "cost_budget", status: "pending" },
      ],
      "compliance_review",
    );

    expect(snap.gateOpen).toBe(false);
    expect(snap.otherPendingGate).toBe("cost_budget");
  });

  it("reads a bid with no run as not started", () => {
    const snap = runSnapshot(null, [], [], "requirement_review");

    expect(snap.runStatus).toBeNull();
    expect(snap.progress).toBe("run:none");
  });
});

describe("progressKey", () => {
  const task = { task_key: "extract", status: "running", attempt_count: 1 };

  it("changes when a task retries, though its status does not", () => {
    const before = progressKey("running", [task], []);
    const retried = progressKey("running", [{ ...task, attempt_count: 2 }], []);
    const rescheduled = progressKey(
      "running",
      [{ ...task, retry_due_at: "2026-11-30T10:01:00Z" }],
      [],
    );
    const waiting = progressKey("running", [{ ...task, waiting_on_provider: true }], []);

    expect(retried).not.toBe(before);
    expect(rescheduled).not.toBe(before);
    expect(waiting).not.toBe(before);
  });

  it("changes with the run's status and a gate's status", () => {
    const base = progressKey(
      "running",
      [task],
      [{ gate_type: "requirement_review", status: "pending" }],
    );

    expect(
      progressKey(
        "waiting_for_human",
        [task],
        [{ gate_type: "requirement_review", status: "pending" }],
      ),
    ).not.toBe(base);
    expect(
      progressKey("running", [task], [{ gate_type: "requirement_review", status: "approved" }]),
    ).not.toBe(base);
  });

  it("does not change with the order the API lists rows in", () => {
    const other = { task_key: "verify", status: "pending", attempt_count: 0 };
    const gates = [
      { gate_type: "a", status: "approved" },
      { gate_type: "b", status: "pending" },
    ];

    expect(progressKey("running", [task, other], gates)).toBe(
      progressKey("running", [other, task], [...gates].reverse()),
    );
  });
});

describe("newestRun", () => {
  it("picks the newest run by created_at, whatever the order", () => {
    const older = { id: "old", status: "failed", created_at: "2026-11-30T09:00:00Z" };
    const newer = { id: "new", status: "running", created_at: "2026-11-30T10:00:00Z" };

    expect(newestRun([older, newer])?.id).toBe("new");
    expect(newestRun([newer, older])?.id).toBe("new");
    expect(newestRun([])).toBeNull();
  });
});

describe("limits", () => {
  it("uses the live limits only when E2E_LIVE_PROVIDER is 1", () => {
    expect(isLiveProviderRun({ E2E_LIVE_PROVIDER: "1" })).toBe(true);
    expect(isLiveProviderRun({ E2E_LIVE_PROVIDER: "true" })).toBe(false);
    expect(isLiveProviderRun({})).toBe(false);
    expect(runWaitLimits(true)).toBe(LIVE_PROVIDER_LIMITS);
    expect(runWaitLimits(false)).toBe(FAKE_PROVIDER_LIMITS);
  });

  it("keeps item 66's approved live numbers: a 10-minute stall window, a 25-minute ceiling", () => {
    expect(LIVE_PROVIDER_LIMITS.stallMs).toBe(10 * 60_000);
    expect(LIVE_PROVIDER_LIMITS.ceilingMs).toBe(25 * 60_000);
    expect(FAKE_PROVIDER_LIMITS.ceilingMs).toBe(5 * 60_000);
  });
});
