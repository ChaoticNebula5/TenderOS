import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../api/client";
import type {
  BidListItemResponse,
  DocumentResponse,
  GateResponse,
  WorkflowTaskResponse,
} from "../api/client";
import { bid, complianceGate, outcome, run } from "../home/testBids";
import { BUSY_WAIT_MS, BidReader, ROUND_GAP_MS } from "./bidReader";
import type { ReaderParts } from "./bidReader";

// What the Bid page reads, and when: every case counts the requests made.
// The clock is a fake one, so "5 seconds" costs nothing.

interface Served {
  bid: BidListItemResponse | Error;
  docs: DocumentResponse[] | Error;
  gates: GateResponse[] | Error;
  tasks: WorkflowTaskResponse[] | Error;
}

let served: Served;
let asked: string[];
let parts: ReaderParts;

const give = async <T>(what: T | Error): Promise<T> => {
  if (what instanceof Error) throw what;
  return what;
};

const working = (overrides: Partial<BidListItemResponse> = {}) =>
  bid({ id: "b1", documents: { total: 3, parsed: 3, failed: 0 }, run: run(), ...overrides });
const atReview = (overrides: Partial<BidListItemResponse> = {}) =>
  bid({
    id: "b1",
    documents: { total: 3, parsed: 3, failed: 0 },
    run: run({ status: "waiting_for_human", step: "awaiting_compliance_review" }),
    open_gate: complianceGate(),
    ...overrides,
  });

const refused = (status: number, code?: string, retryAfter: number | null = null) =>
  new ApiError(status, code === undefined ? null : { error: { code } }, retryAfter);

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const settle = () => wait(0);
const count = (what: string) => asked.filter((one) => one === what).length;

async function opened(): Promise<BidReader> {
  const reader = new BidReader("b1", parts);
  reader.start();
  await settle();
  asked.length = 0;
  return reader;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-18T06:30:00Z"));
  asked = [];
  served = { bid: bid({ id: "b1" }), docs: [], gates: [], tasks: [] };
  parts = {
    getTender: async () => {
      asked.push("bid");
      return give(served.bid);
    },
    listDocuments: async () => {
      asked.push("docs");
      return give(served.docs);
    },
    listGates: async (runId: string) => {
      asked.push(`gates:${runId}`);
      return give(served.gates);
    },
    listWorkflowTasks: async (runId: string) => {
      asked.push(`tasks:${runId}`);
      return give(served.tasks);
    },
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("BidReader: opening the page", () => {
  it("reads the bid and its documents when there is no run", async () => {
    const reader = new BidReader("b1", parts);
    reader.start();
    await settle();
    expect(asked).toEqual(["bid", "docs"]);
    expect(reader.getSnapshot().bid?.id).toBe("b1");
    expect(reader.getSnapshot().docs).toEqual([]);
  });

  it("also reads the reviews at a review, and no tasks", async () => {
    served.bid = atReview();
    const reader = new BidReader("b1", parts);
    reader.start();
    await settle();
    expect(asked.sort()).toEqual(["bid", "docs", "gates:run-1"]);
  });

  it("also reads the tasks while TenderOS works", async () => {
    served.bid = working();
    const reader = new BidReader("b1", parts);
    reader.start();
    await settle();
    expect(asked.sort()).toEqual(["bid", "docs", "gates:run-1", "tasks:run-1"]);
  });

  it("reads nothing before it starts and nothing after it stops", async () => {
    const reader = new BidReader("b1", parts);
    await reader.ask("message");
    expect(asked).toEqual([]);
    reader.start();
    await settle();
    reader.stop();
    asked.length = 0;
    void reader.ask("message");
    await wait(ROUND_GAP_MS * 3);
    expect(asked).toEqual([]);
  });
});

describe("BidReader: the gap between rounds", () => {
  it("makes one round of ten messages inside the gap, when the gap ends", async () => {
    served.bid = working();
    const reader = await opened();
    for (let i = 0; i < 10; i += 1) {
      void reader.ask("message");
      await wait(400);
    }
    // 4 seconds in: nothing yet.
    expect(count("bid")).toBe(0);
    await wait(ROUND_GAP_MS - 4_000);
    expect(count("bid")).toBe(1);
  });

  it("follows the last message with a read", async () => {
    served.bid = working();
    const reader = await opened();
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    expect(count("bid")).toBe(1);
    // After that round began: it may be about a change the round did not see.
    void reader.ask("message");
    await wait(ROUND_GAP_MS - 1);
    expect(count("bid")).toBe(1);
    await wait(1);
    expect(count("bid")).toBe(2);
  });

  it("never makes more than twelve rounds in a minute, whoever asks", async () => {
    served.bid = working();
    const reader = await opened();
    for (let ms = 0; ms < 60_000; ms += 250) {
      void reader.ask(ms % 500 === 0 ? "message" : "poll");
      await wait(250);
    }
    expect(count("bid")).toBe(12);
  });

  it("reads at once for a person's press, inside the gap", async () => {
    served.bid = working();
    const reader = await opened();
    void reader.ask("now");
    await settle();
    expect(count("bid")).toBe(1);
  });

  it("answers the one who asked only once a round that began after the asking has ended", async () => {
    const reader = await opened();
    let done = false;
    void reader.ask("message").then(() => {
      done = true;
    });
    await wait(ROUND_GAP_MS - 1);
    expect(done).toBe(false);
    await wait(1);
    expect(done).toBe(true);
  });
});

describe("BidReader: what a round reads", () => {
  it("reads the tasks for a message at a review too, though nothing moved", async () => {
    served.bid = atReview();
    const reader = await opened();
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    expect(asked).toEqual(["bid", "tasks:run-1"]);
  });

  it("reads no tasks for a message once the run has ended", async () => {
    served.bid = bid({
      id: "b1",
      documents: { total: 3, parsed: 3, failed: 0 },
      run: run({ status: "failed", completed_at: "2026-12-18T06:00:00Z" }),
      outcome: outcome("failed"),
    });
    const reader = await opened();
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    expect(asked).toEqual(["bid"]);
  });

  it("reads the tasks for a message while the run is working", async () => {
    served.bid = working({ run: run({ step: "running_specialists" }) });
    const reader = await opened();
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    expect(asked).toEqual(["bid", "tasks:run-1"]);
  });

  // Which files the run is reading changes with no change to the bid: the
  // list is frozen after the step has begun, and a retry waits with no file
  // being read. Both send a message.
  it("reads the documents too for a message while the requirements are taken", async () => {
    served.bid = working();
    const reader = await opened();
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    expect(asked.sort()).toEqual(["bid", "docs", "tasks:run-1"]);
  });

  it("reads no documents for a message once a run that was taking the requirements has ended", async () => {
    served.bid = bid({
      id: "b1",
      documents: { total: 3, parsed: 3, failed: 0 },
      run: run({ status: "cancelled", completed_at: "2026-12-18T06:00:00Z" }),
      outcome: outcome("cancelled"),
    });
    const reader = await opened();
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    expect(asked).toEqual(["bid"]);
  });

  it("reads no tasks for the page's own poll", async () => {
    served.bid = working();
    const reader = await opened();
    void reader.ask("poll");
    await wait(ROUND_GAP_MS);
    expect(asked).toEqual(["bid"]);
  });

  it("brings progress to the page with no message at all", async () => {
    served.bid = working({ run: run({ extraction: { done: 12, total: 30 } }) });
    const reader = await opened();
    served.bid = working({ run: run({ extraction: { done: 13, total: 30 } }) });
    void reader.ask("poll");
    await wait(ROUND_GAP_MS);
    expect(reader.getSnapshot().bid?.run?.extraction).toEqual({ done: 13, total: 30 });
  });

  it("reads the tasks for a message when the work ended inside the gap", async () => {
    served.bid = working({ run: run({ step: "running_specialists" }) });
    const reader = await opened();
    // Working when last read, at a review now.
    served.bid = atReview();
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    expect(asked.sort()).toEqual(["bid", "gates:run-1", "tasks:run-1"]);
  });

  it("reads the tasks for a message when the work began inside the gap", async () => {
    served.bid = atReview();
    const reader = await opened();
    served.bid = working({ run: run({ step: "drafting" }) });
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    expect(asked.sort()).toEqual(["bid", "gates:run-1", "tasks:run-1"]);
  });

  it("reads the reviews again only when the run, its step, its review or its ending changed", async () => {
    served.bid = working();
    const reader = await opened();
    void reader.ask("poll");
    await wait(ROUND_GAP_MS);
    expect(count("gates:run-1")).toBe(0);

    served.bid = working({ run: run({ step: "running_specialists" }) });
    void reader.ask("poll");
    await wait(ROUND_GAP_MS);
    expect(count("gates:run-1")).toBe(1);

    served.bid = atReview();
    void reader.ask("poll");
    await wait(ROUND_GAP_MS);
    expect(count("gates:run-1")).toBe(2);
  });

  it("reads the documents again when their counts change, or extraction begins or ends", async () => {
    served.bid = bid({ id: "b1", documents: { total: 3, parsed: 1, failed: 0 } });
    const reader = await opened();
    void reader.ask("poll");
    await wait(ROUND_GAP_MS);
    expect(count("docs")).toBe(0);

    served.bid = bid({ id: "b1", documents: { total: 3, parsed: 2, failed: 0 } });
    void reader.ask("poll");
    await wait(ROUND_GAP_MS);
    expect(count("docs")).toBe(1);

    served.bid = working();
    void reader.ask("now");
    await settle();
    asked.length = 0;
    served.bid = working({ run: run({ step: "running_specialists" }) });
    void reader.ask("poll");
    await wait(ROUND_GAP_MS);
    expect(count("docs")).toBe(1);
  });

  it("reads an open review again when the window comes back, and nothing more otherwise", async () => {
    served.bid = atReview();
    const reader = await opened();
    void reader.ask("focus");
    await wait(ROUND_GAP_MS);
    expect(asked.sort()).toEqual(["bid", "gates:run-1"]);

    served.bid = working();
    void reader.ask("now");
    await settle();
    asked.length = 0;
    void reader.ask("focus");
    await wait(ROUND_GAP_MS);
    expect(asked).toEqual(["bid"]);
  });

  it("drops a late answer for a run the bid no longer shows", async () => {
    served.bid = atReview();
    let release: (gates: GateResponse[]) => void = () => {};
    parts.listGates = (runId: string) => {
      asked.push(`gates:${runId}`);
      return new Promise((resolve) => {
        release = resolve;
      });
    };
    const reader = new BidReader("b1", parts);
    reader.start();
    await settle();
    const slow = release;
    // A new run, before the old run's reviews answered.
    parts.listGates = async (runId: string) => {
      asked.push(`gates:${runId}`);
      return [];
    };
    served.bid = working({ run: run({ id: "run-2" }) });
    void reader.ask("now");
    await settle();
    expect(reader.getSnapshot().gates).toEqual([]);
    slow([{ gate_id: "old" } as GateResponse]);
    await settle();
    expect(reader.getSnapshot().gates).toEqual([]);
  });

  it("forgets the reviews and the tasks when the bid has a new run", async () => {
    served.bid = working();
    served.tasks = [{ id: "t1" } as WorkflowTaskResponse];
    const reader = await opened();
    expect(reader.getSnapshot().tasks).toHaveLength(1);
    parts.listWorkflowTasks = () => new Promise(() => {});
    parts.listGates = () => new Promise(() => {});
    served.bid = working({ run: run({ id: "run-2" }) });
    void reader.ask("now");
    await settle();
    expect(reader.getSnapshot().tasks).toBeNull();
    expect(reader.getSnapshot().gates).toBeNull();
  });
});

describe("BidReader: the run's stream", () => {
  it("reads at once when the run's stream first opens, and counts the gap from that read", async () => {
    served.bid = atReview();
    const reader = await opened();
    await wait(1_000);
    void reader.opened("run-1");
    await settle();
    expect(asked).toEqual(["bid"]);

    void reader.ask("message");
    await wait(ROUND_GAP_MS - 1);
    expect(count("bid")).toBe(1);
    await wait(1);
    expect(count("bid")).toBe(2);
  });

  it("holds a reconnect's read to the gap", async () => {
    served.bid = atReview();
    const reader = await opened();
    void reader.opened("run-1");
    await settle();
    expect(count("bid")).toBe(1);

    // The same run's stream dropped and opened again, three times.
    for (let i = 0; i < 3; i += 1) void reader.opened("run-1");
    await wait(ROUND_GAP_MS - 1);
    expect(count("bid")).toBe(1);
    await wait(1);
    expect(count("bid")).toBe(2);
  });

  it("reads at once again for the first opening of a new run's stream", async () => {
    served.bid = atReview();
    const reader = await opened();
    void reader.opened("run-1");
    await settle();
    served.bid = working({ run: run({ id: "run-2" }) });
    void reader.opened("run-2");
    await settle();
    expect(count("bid")).toBe(2);
  });

  it("runs the first opening's read once the round in hand has ended, not 5 seconds later", async () => {
    served.bid = atReview();
    let answer: (bid: BidListItemResponse) => void = () => {};
    const reader = await opened();
    parts.getTender = () => {
      asked.push("bid");
      return new Promise((resolve) => {
        answer = resolve;
      });
    };
    void reader.ask("now");
    await settle();
    void reader.opened("run-1");
    await settle();
    expect(count("bid")).toBe(1);
    answer(atReview());
    await settle();
    expect(count("bid")).toBe(2);
  });

  it("still waits out a 429 before the first opening's read", async () => {
    served.bid = atReview();
    const reader = await opened();
    served.bid = refused(429);
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    served.bid = atReview();
    void reader.opened("run-1");
    await wait(BUSY_WAIT_MS - 1);
    expect(count("bid")).toBe(1);
    await wait(1);
    expect(count("bid")).toBe(2);
  });

  it("reads the tasks on an opening's round only while TenderOS works", async () => {
    served.bid = atReview();
    let reader = await opened();
    void reader.opened("run-1");
    await settle();
    expect(asked).toEqual(["bid"]);

    served.bid = working();
    reader = await opened();
    void reader.opened("run-1");
    await settle();
    expect(asked).toEqual(["bid", "tasks:run-1"]);
  });

  it("makes one round of a message and a poll in one gap, and it reads the tasks", async () => {
    served.bid = atReview();
    const reader = await opened();
    void reader.ask("poll");
    await wait(1_000);
    void reader.ask("message");
    await wait(1_000);
    void reader.ask("focus");
    await wait(ROUND_GAP_MS);
    expect(asked.sort()).toEqual(["bid", "gates:run-1", "tasks:run-1"]);
  });

  it("makes one more round, a message's, for a message that lands while a round is being read", async () => {
    served.bid = atReview();
    let answer: (bid: BidListItemResponse) => void = () => {};
    const reader = await opened();
    parts.getTender = () => {
      asked.push("bid");
      return new Promise((resolve) => {
        answer = resolve;
      });
    };
    void reader.ask("poll");
    await wait(ROUND_GAP_MS);
    expect(asked).toEqual(["bid"]);
    // The poll's round is waiting for the bid. A message comes.
    void reader.ask("message");
    answer(atReview());
    await settle();
    expect(asked).toEqual(["bid"]);
    await wait(ROUND_GAP_MS);
    answer(atReview());
    await settle();
    expect(asked).toEqual(["bid", "bid", "tasks:run-1"]);
  });

  it("reads the tasks when the work started and ended inside one gap", async () => {
    // A review before and a review after: the bid alone shows no work.
    served.bid = atReview({ open_gate: complianceGate(undefined, { gate_id: "before" }) });
    const reader = await opened();
    served.bid = atReview({
      run: run({ status: "waiting_for_human", step: "awaiting_finding_resolution" }),
      open_gate: complianceGate(undefined, { gate_id: "after" }),
    });
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    expect(asked.sort()).toEqual(["bid", "gates:run-1", "tasks:run-1"]);
  });
});

// The golden path's live tab, replayed. A second tab opens the Bid page while
// the pricing review is open; pricing is approved in the first tab; the run
// works and stops at the final check. The end-to-end proof wants a stream
// message for an event written after the approval, then a tasks read.
//
// These are the four runs measured on 24 Dec 2026 (fake provider), in
// milliseconds after the approval: when each event was written, and when the
// final check opened. The fourth run is the one whose proof failed under the
// earlier rule: its work was over inside one gap.
const MEASURED = [
  {
    name: "the first run",
    events: [3100, 3130, 3150, 3340, 4490, 4690, 4850, 5150, 5300],
    finalCheck: 5290,
  },
  {
    name: "the second run",
    events: [6350, 6370, 6380, 6510, 6800, 7040, 7240, 7370, 7460],
    finalCheck: 7450,
  },
  {
    name: "the third run",
    events: [6650, 6660, 6670, 6790, 6980, 7450, 7580, 7760, 7840],
    finalCheck: 7830,
  },
  {
    name: "the fourth run",
    events: [2610, 2630, 2640, 2800, 3170, 3310, 3480, 3610, 3680],
    finalCheck: 3670,
  },
];
// From the failed run's trace: the tab read the bid 170 ms before the
// approval, and its stream opened about 65 ms after that read.
const FIRST_READ = -170;
const STREAM_OPEN = -105;
// The server looks for new events about once a second, so a message reaches
// the tab up to a second after its event was written.
const DELIVERY = [0, 500, 1_000];

type Measured = (typeof MEASURED)[number];

// The bid as the api would serve it at one moment. The reader looks only at
// whether a review is open and which one, so both reviews are built from the
// one made-up gate.
function bidAt(measured: Measured, ms: number): BidListItemResponse {
  const base = { id: "b1", documents: { total: 3, parsed: 3, failed: 0 } };
  const waiting = (step: "awaiting_commercial_approval" | "awaiting_finding_resolution") =>
    run({ status: "waiting_for_human", step });
  if (ms < 0) {
    return bid({
      ...base,
      run: waiting("awaiting_commercial_approval"),
      open_gate: complianceGate(undefined, { gate_id: "pricing" }),
    });
  }
  // Decided, and the next step has not begun.
  if (ms < measured.events[0])
    return bid({ ...base, run: waiting("awaiting_commercial_approval") });
  if (ms < measured.finalCheck) return bid({ ...base, run: run({ step: "drafting" }) });
  return bid({
    ...base,
    run: waiting("awaiting_finding_resolution"),
    open_gate: complianceGate(undefined, { gate_id: "final-check" }),
  });
}

interface Replayed {
  // Each read, in milliseconds after the approval.
  reads: { at: number; what: "bid" | "tasks" }[];
  firstMessage: number;
}

async function replay(
  measured: Measured,
  delivery: number,
  page: { hearsMessages: boolean; polls: boolean },
): Promise<Replayed> {
  const approval = Date.now() + 10_000;
  const since = () => Date.now() - approval;
  const reads: Replayed["reads"] = [];
  const reader = new BidReader("b1", {
    getTender: async () => {
      reads.push({ at: since(), what: "bid" });
      return bidAt(measured, since());
    },
    listDocuments: async () => [],
    listGates: async () => [],
    listWorkflowTasks: async () => {
      reads.push({ at: since(), what: "tasks" });
      return [];
    },
  });

  await wait(10_000 + FIRST_READ);
  reader.start();
  await wait(STREAM_OPEN - FIRST_READ);
  void reader.opened("run-1");

  // What happens after the approval, in order: each message as it arrives,
  // and, for a page that polls, a poll every second.
  const messages = measured.events.map((written) => ({ at: written + delivery, what: "message" }));
  const polls = page.polls
    ? Array.from({ length: 15 }, (_, i) => ({ at: (i + 1) * 1_000, what: "poll" }))
    : [];
  let now = STREAM_OPEN;
  for (const next of [...messages, ...polls].sort((a, b) => a.at - b.at)) {
    await wait(next.at - now);
    now = next.at;
    if (next.what === "poll") void reader.ask("poll");
    else if (page.hearsMessages) void reader.ask("message");
  }
  await wait(15_000);
  reader.stop();
  return { reads, firstMessage: measured.events[0] + delivery };
}

describe("BidReader: the golden path's live tab, replayed from four measured runs", () => {
  for (const measured of MEASURED) {
    for (const delivery of DELIVERY) {
      const when = `${measured.name}, messages ${delivery} ms after their events`;

      it(`reads the tasks after the first message (${when})`, async () => {
        const { reads, firstMessage } = await replay(measured, delivery, {
          hearsMessages: true,
          polls: false,
        });
        const tasks = reads.filter((read) => read.what === "tasks").map((read) => read.at);
        expect(tasks.some((at) => at >= firstMessage)).toBe(true);
        // And never between the approval and the first message: a tasks read
        // there would look like a push and be none.
        expect(tasks.filter((at) => at >= 0 && at < firstMessage)).toEqual([]);
        // The opening's read ran at once, before the approval.
        expect(reads.filter((read) => read.what === "bid" && read.at < 0)).toHaveLength(2);
      });

      it(`reads no tasks after the approval on a page that ignores messages (${when})`, async () => {
        const { reads } = await replay(measured, delivery, { hearsMessages: false, polls: true });
        expect(reads.filter((read) => read.what === "tasks" && read.at >= 0)).toEqual([]);
        // It did read the bid, through its poll: the tasks are what a message brings.
        expect(reads.filter((read) => read.what === "bid" && read.at >= 0).length).toBeGreaterThan(
          0,
        );
      });
    }
  }
});

describe("BidReader: a read that fails", () => {
  it("says the bid is not here for a 404", async () => {
    served.bid = refused(404);
    const reader = new BidReader("b1", parts);
    reader.start();
    await settle();
    expect(reader.getSnapshot()).toMatchObject({ gone: true, failed: null, bid: null });
  });

  it("says the same for a bid in an organisation this person is not in", async () => {
    served.bid = refused(403, "ORG_ACCESS_DENIED");
    const reader = new BidReader("b1", parts);
    reader.start();
    await settle();
    expect(reader.getSnapshot()).toMatchObject({ gone: true, failed: null });
  });

  it("says the read failed for any other refusal, and for no answer", async () => {
    // A member whose role may not: the bid is there.
    served.bid = refused(403, "ROLE_NOT_PERMITTED");
    let reader = new BidReader("b1", parts);
    reader.start();
    await settle();
    expect(reader.getSnapshot()).toMatchObject({ gone: false, failed: { status: 403 } });

    served.bid = new TypeError("Failed to fetch");
    reader = new BidReader("b1", parts);
    reader.start();
    await settle();
    expect(reader.getSnapshot()).toMatchObject({ gone: false, failed: { status: null } });
  });

  it("keeps what it shows when a later read fails, and says it may be out of date", async () => {
    served.bid = working();
    const reader = await opened();
    served.bid = refused(500);
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    expect(reader.getSnapshot()).toMatchObject({ stale: true, failed: null });
    expect(reader.getSnapshot().bid?.id).toBe("b1");

    served.bid = working();
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    expect(reader.getSnapshot().stale).toBe(false);
  });

  it("holds the next round for a minute after a 429 with no wait given", async () => {
    served.bid = working();
    const reader = await opened();
    served.bid = refused(429);
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    expect(count("bid")).toBe(1);

    served.bid = working();
    void reader.ask("message");
    await wait(BUSY_WAIT_MS - 1);
    expect(count("bid")).toBe(1);
    await wait(1);
    expect(count("bid")).toBe(2);
  });

  it("holds it for as long as the 429 says", async () => {
    served.bid = working();
    const reader = await opened();
    served.bid = refused(429, undefined, 20);
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    served.bid = working();
    void reader.ask("poll");
    await wait(20_000 - 1);
    expect(count("bid")).toBe(1);
    await wait(1);
    expect(count("bid")).toBe(2);
  });

  it("still reads at once for a person's press while held", async () => {
    served.bid = working();
    const reader = await opened();
    served.bid = refused(429);
    void reader.ask("message");
    await wait(ROUND_GAP_MS);
    served.bid = working();
    void reader.ask("now");
    await settle();
    expect(count("bid")).toBe(2);
    expect(reader.getSnapshot().stale).toBe(false);
  });

  it("shows the bid when only its documents or its reviews could not be read", async () => {
    served.bid = atReview();
    served.docs = refused(500);
    served.gates = refused(500);
    const reader = new BidReader("b1", parts);
    reader.start();
    await settle();
    expect(reader.getSnapshot()).toMatchObject({
      docsFailed: true,
      gatesFailed: true,
      failed: null,
      stale: false,
    });
    expect(reader.getSnapshot().bid?.id).toBe("b1");

    served.docs = [];
    served.gates = [];
    void reader.ask("now");
    await settle();
    expect(reader.getSnapshot()).toMatchObject({ docsFailed: false, gatesFailed: false });
  });

  it("carries on when the tasks cannot be read", async () => {
    served.bid = working();
    served.tasks = refused(500);
    const reader = new BidReader("b1", parts);
    reader.start();
    await settle();
    expect(reader.getSnapshot()).toMatchObject({ tasks: null, stale: false, failed: null });
  });
});

describe("BidReader: telling the page", () => {
  it("tells its listeners of each change, and not after they leave", async () => {
    const reader = new BidReader("b1", parts);
    const heard = vi.fn();
    const leave = reader.subscribe(heard);
    reader.start();
    await settle();
    expect(heard).toHaveBeenCalled();
    leave();
    heard.mockClear();
    void reader.ask("now");
    await settle();
    expect(heard).not.toHaveBeenCalled();
  });
});
