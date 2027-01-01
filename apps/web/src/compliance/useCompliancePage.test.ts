import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import { run } from "../home/testBids";
import { comeBack, endPage, served, settle, streams, wait } from "../requirements/testPage";
import {
  ACCOUNTS,
  DECIDED_AT,
  IN_EFFECT_ONLY,
  LATEST_ONLY,
  VIKRAM,
  answered,
  confirmed,
  decidedCompliance,
  met,
  openCompliance,
  paper,
  traceFor,
  unchecked,
} from "./testCompliance";
import { WAITING, answers, papersAre, put, serve, startCompliance } from "./testPage";
import { useCompliancePage } from "./useCompliancePage";

// What the page asks the api, and when; that an old answer never undoes a newer
// one; and that a proof is never shown beside another answer than its own. Three
// people in one office share 100 requests a minute.

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return {
    ...actual,
    getTender: vi.fn(),
    listGates: vi.fn(),
    listRequirements: vi.fn(),
    getRequirement: vi.fn(),
    patchRequirement: vi.fn(),
    verifyRequirement: vi.fn(),
    checkCompliance: vi.fn(),
    listCompliance: vi.fn(),
    getCompliance: vi.fn(),
    getComplianceTrace: vi.fn(),
    listDocuments: vi.fn(),
    listActiveOperations: vi.fn(),
    getOperation: vi.fn(),
    listRolePermissions: vi.fn(),
    mintWorkflowEventsTicket: vi.fn(),
    mintOperationEventsTicket: vi.fn(),
  };
});
const api = vi.mocked(apiClient);

beforeEach(startCompliance);
afterEach(endPage);

async function open() {
  const hook = renderHook(() => useCompliancePage("b1"));
  await settle();
  return hook;
}
type Page = Awaited<ReturnType<typeof open>>["result"];

// The bid, its reviews, the requirements, the answers.
const asked = () =>
  [api.getTender, api.listGates, api.listRequirements, api.listCompliance].map(
    (one) => one.mock.calls.length,
  );
const CHECKING = run({ status: "running", step: "running_specialists" });
const TEAM = run({ status: "waiting_for_human", step: "awaiting_resource_selection" });

describe("what is asked, and when", () => {
  it("a bid with no run: three reads, and no stream", async () => {
    served.bid = { ...served.bid, run: null };
    await open();
    await wait(60_000);
    expect(asked()).toEqual([1, 0, 1, 1]);
    expect(streams).toHaveLength(0);
  });

  it("an open review: the four, and two more as its stream begins", async () => {
    await open();
    expect(asked()).toEqual([2, 2, 1, 1]);
    // Left alone it asks for nothing.
    await wait(120_000);
    expect(asked()).toEqual([2, 2, 1, 1]);
  });

  it("a closed bid follows no stream", async () => {
    served.bid = { ...served.bid, status: "won" };
    await open();
    expect(streams).toHaveLength(0);
    expect(asked()).toEqual([1, 1, 1, 1]);
  });

  it("a message reads the bid, and its reviews only when something moved", async () => {
    await open();
    await wait(10_000);
    await streams[0].message();
    expect(asked()).toEqual([3, 2, 1, 1]);
    served.bid = { ...served.bid, run: TEAM };
    served.gates = [decidedCompliance()];
    await wait(10_000);
    await streams[0].message();
    // The answers stand: the review is decided, and nothing wrote them again.
    expect(asked()).toEqual([4, 3, 1, 1]);
  });

  it("many messages are one read in ten seconds", async () => {
    await open();
    for (let i = 0; i < 20; i += 1) await streams[0].message();
    await wait(9_000);
    expect(asked()[0]).toBeLessThanOrEqual(3);
  });

  it("the window coming back reads the four, once in ten seconds", async () => {
    await open();
    await comeBack();
    await comeBack();
    expect(asked()).toEqual([3, 3, 2, 2]);
    await wait(10_000);
    await comeBack();
    expect(asked()).toEqual([4, 4, 3, 3]);
  });

  it("nothing is polled while TenderOS checks, and the two lists are read once it has", async () => {
    served.bid = { ...served.bid, run: CHECKING };
    served.gates = [];
    serve(unchecked("ELIG-001"), unchecked("SEC-001"));
    const { result } = await open();
    const before = asked();
    const { order } = result.current;
    await wait(120_000);
    expect(asked()).toEqual(before);

    serve(answered("ELIG-001"), answered("SEC-001", "non_compliant"));
    served.bid = { ...served.bid, run: WAITING };
    served.gates = [openCompliance()];
    await streams[0].message();
    await wait(10_000);
    expect(asked()).toEqual([before[0] + 1, before[1] + 1, before[2] + 1, before[3] + 1]);
    expect(result.current.shown!.entries).toHaveLength(2);
    // Another list, so it is put in order again.
    expect(result.current.order).toBe(order + 1);
  });
});

describe("together, or not at all", () => {
  it("shows nothing until all four are there", async () => {
    let answer: (entries: typeof answers.entries) => void = () => {};
    api.listCompliance.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const { result } = await open();
    expect(result.current.shown).toBeNull();
    await act(async () => answer(answers.entries));
    await settle();
    expect(result.current.shown!.entries).toHaveLength(3);
  });

  it("a late answer does not undo a newer one", async () => {
    const { result } = await open();
    await wait(10_000);
    let late: (value: typeof answers.entries) => void = () => {};
    const old = answers.entries;
    api.listCompliance.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    await comeBack();
    // Meanwhile one answer is read by itself.
    put(confirmed(answered("SEC-001", "non_compliant"), VIKRAM));
    await act(async () => void (await result.current.readAnswer("r-SEC-001")));
    const now = () => result.current.shown!.entries.find(({ id }) => id === "a-SEC-001")!;
    expect(now().human_approved).toBe(true);
    await act(async () => late(old));
    await settle();
    expect(now().human_approved).toBe(true);
  });
});

describe("when the api does not answer as hoped", () => {
  const busy = (seconds: number | null) => new ApiError(429, {}, seconds);

  it("the bid is not here", async () => {
    api.getTender.mockRejectedValue(new ApiError(404, {}));
    const { result } = await open();
    expect(result.current.gone).toBe(true);
  });

  it("the first read failed, and then it did not", async () => {
    api.listCompliance.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result } = await open();
    expect(result.current).toMatchObject({ failed: true, stale: false, shown: null });
    await act(async () => void (await result.current.now()));
    expect(result.current).toMatchObject({ failed: false, stale: false });
    expect(result.current.shown).not.toBeNull();
  });

  it("a later one failed: the page keeps what it has, and says that it may be old", async () => {
    const { result } = await open();
    api.getTender.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await comeBack();
    expect(result.current.stale).toBe(true);
    expect(result.current.shown!.entries).toHaveLength(3);
    await wait(10_000);
    await comeBack();
    expect(result.current.stale).toBe(false);
  });

  it("a 429 is waited out, for as long as the api says, and is no failure", async () => {
    const { result } = await open();
    api.getTender.mockRejectedValueOnce(busy(30));
    await comeBack();
    const reads = () => api.getTender.mock.calls.length;
    const before = reads();
    expect(result.current.stale).toBe(false);
    await wait(25_000);
    await comeBack();
    expect(reads()).toBe(before);
    await wait(6_000);
    expect(reads()).toBe(before + 1);
  });

  it("a row that opens in a busy minute waits, and is read once more", async () => {
    const { result } = await open();
    api.getComplianceTrace.mockRejectedValueOnce(busy(20));
    let read: unknown = "waiting";
    await act(async () => {
      void result.current.readTrace("a-SEC-001").then((trace) => (read = trace));
    });
    await wait(15_000);
    expect(read).toBe("waiting");
    await wait(6_000);
    expect(read).toMatchObject({ compliance_entry_id: "a-SEC-001" });
    expect(api.getComplianceTrace).toHaveBeenCalledTimes(2);
  });

  it("a second refusal is a failure", async () => {
    const { result } = await open();
    api.getComplianceTrace.mockRejectedValue(busy(null));
    let read: unknown = "waiting";
    await act(async () => {
      void result.current.readTrace("a-SEC-001").then((trace) => (read = trace));
    });
    await wait(61_000);
    expect(read).toBeNull();
    expect(api.getComplianceTrace).toHaveBeenCalledTimes(2);
  });
});

describe("the proof of an answer", () => {
  const entryOf = (result: Page, id: string) =>
    result.current.shown!.entries.find((entry) => entry.id === id)!;

  it("is kept while the answer is the same, and asked for again when it is another", async () => {
    const { result } = await open();
    expect(result.current.traceOf(entryOf(result, "a-TECH-001"))).toBeNull();
    await act(async () => void (await result.current.readTrace("a-TECH-001")));
    expect(result.current.traceOf(entryOf(result, "a-TECH-001"))?.evidence).toHaveLength(1);
    put(confirmed(answered("TECH-001"), VIKRAM));
    await comeBack();
    expect(result.current.traceOf(entryOf(result, "a-TECH-001"))).toBeNull();
  });

  it("is of the answer on the page: when it is of another, that one is read too", async () => {
    const { result } = await open();
    // A colleague confirmed it since the page read the list.
    put(confirmed(answered("TECH-001"), VIKRAM));
    await act(async () => void (await result.current.readTrace("a-TECH-001")));
    const entry = entryOf(result, "a-TECH-001");
    expect(entry.updated_at).toBe(DECIDED_AT);
    expect(entry.last_decision?.display_name).toBe("Vikram Menon");
    expect(result.current.traceOf(entry)?.updated_at).toBe(DECIDED_AT);
    expect(api.getCompliance).toHaveBeenCalledTimes(1);
    expect(api.getComplianceTrace).toHaveBeenCalledTimes(1);
  });

  it("is given up when the two never agree, and never shown beside another answer", async () => {
    const { result } = await open();
    const { one, entry } = answered("TECH-001");
    api.getComplianceTrace.mockResolvedValue(
      traceFor({ one, entry: { ...entry!, updated_at: "2026-12-01T00:00:00.000001Z" } }),
    );
    let read: unknown = "waiting";
    await act(async () => void (read = await result.current.readTrace("a-TECH-001")));
    expect(read).toBeNull();
    expect(api.getComplianceTrace).toHaveBeenCalledTimes(2);
    expect(result.current.traceOf(entryOf(result, "a-TECH-001"))).toBeNull();
  });

  // The string goes from the api to the comparison as it came: a Date keeps three
  // of its six decimals.
  it("tells two answers apart that are a microsecond apart", async () => {
    const { result } = await open();
    const { one, entry } = answered("TECH-001");
    const later = entry!.updated_at.replace("123456Z", "123457Z");
    expect(new Date(later).getTime()).toBe(new Date(entry!.updated_at).getTime());
    await act(async () => void (await result.current.readTrace("a-TECH-001")));
    put({ one, entry: { ...entry!, updated_at: later } });
    await comeBack();
    expect(result.current.traceOf(entryOf(result, "a-TECH-001"))).toBeNull();
  });
});

// Correcting the kind of a paper closes an answer, or opens it, and does not touch its
// time. The reason on the sheet and the one in the row are then not of one moment.
describe("an answer that closes or opens with its time as it was", () => {
  const entryOf = (result: Page) =>
    result.current.shown!.entries.find((entry) => entry.id === "a-TECH-001")!;
  const readTrace = async (result: Page) =>
    act(async () => void (await result.current.readTrace("a-TECH-001")));

  it.each([
    ["both sides", {}],
    ["the answer in effect", IN_EFFECT_ONLY],
    ["TenderOS's latest", LATEST_ONLY],
  ])("its proof is asked for again when that closes %s", async (_name, side) => {
    answers.opens = false;
    const { result } = await open();
    await readTrace(result);
    const before = entryOf(result);
    expect(result.current.traceOf(before)).not.toBeNull();
    papersAre("a-TECH-001", paper(ACCOUNTS, side));
    await comeBack();
    const now = entryOf(result);
    expect(now.updated_at).toBe(before.updated_at);
    expect(result.current.traceOf(now)).toBeNull();
    await readTrace(result);
    expect(result.current.traceOf(now)).not.toBeNull();
    // And once more when the kind is put right.
    papersAre("a-TECH-001");
    await wait(10_000);
    await comeBack();
    expect(result.current.traceOf(entryOf(result))).toBeNull();
  });

  it("a proof that comes back closed has the answer read with it", async () => {
    answers.opens = false;
    const { result } = await open();
    papersAre("a-TECH-001", paper());
    await readTrace(result);
    expect(api.getCompliance).toHaveBeenCalledExactlyOnceWith("a-TECH-001");
    expect(entryOf(result)).toMatchObject({ answer_closed: true, reasoning_summary: null });
    expect(result.current.traceOf(entryOf(result))).toMatchObject({ answer_closed: true });
  });
});

describe("the answer of one requirement, once it was checked by itself", () => {
  it("is read by its id", async () => {
    const { result } = await open();
    put(answered("SEC-001"));
    await act(async () => void (await result.current.readAnswer("r-SEC-001")));
    expect(api.getCompliance).toHaveBeenCalledExactlyOnceWith("a-SEC-001");
    expect(result.current.shown!.entries.find(({ id }) => id === "a-SEC-001")!.status).toBe(
      "fully_compliant",
    );
  });

  it("is found in the list when the requirement had none", async () => {
    serve(...met(1), unchecked("ELIG-002"));
    const { result } = await open();
    put(answered("ELIG-002"));
    await act(async () => void (await result.current.readAnswer("r-ELIG-002")));
    expect(api.getCompliance).not.toHaveBeenCalled();
    expect(result.current.shown!.entries.map(({ id }) => id)).toEqual(["a-TECH-001", "a-ELIG-002"]);
  });
});

describe("what a press has just been given back", () => {
  const now = (result: Page, id: string) =>
    result.current.shown!.entries.find((entry) => entry.id === id)!;
  const given = (code: string, more = {}) => ({
    ...confirmed(answered(code, "non_compliant")).entry!,
    ...more,
  });

  it("is on the page at once, and nothing is read for it", async () => {
    const { result } = await open();
    const before = asked();
    act(() => result.current.putAnswers([given("SEC-001")]));
    expect(now(result, "a-SEC-001").human_approved).toBe(true);
    expect(asked()).toEqual(before);
    // The rest of the list is as it was, in its order.
    expect(result.current.shown!.entries.map(({ id }) => id)).toEqual([
      "a-TECH-001",
      "a-TECH-002",
      "a-SEC-001",
    ]);
  });

  // The api writes the time at which its work began, so a later answer can carry an
  // earlier one.
  it("stays over a read that began before it, whatever time the two carry", async () => {
    const { result } = await open();
    let late: (entry: ReturnType<typeof given>) => void = () => {};
    api.getCompliance.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    let read: Promise<unknown> = Promise.resolve();
    act(() => void (read = result.current.readAnswer("r-SEC-001")));
    act(() =>
      result.current.putAnswers([given("SEC-001", { updated_at: "2026-12-19T01:00:00Z" })]),
    );
    await act(async () => {
      late(answered("SEC-001", "non_compliant", { updated_at: "2026-12-19T02:00:00Z" }).entry!);
      await read;
    });
    expect(now(result, "a-SEC-001")).toMatchObject({
      human_approved: true,
      updated_at: "2026-12-19T01:00:00Z",
    });
  });

  it("gives way to a read that began after it", async () => {
    const { result } = await open();
    act(() => result.current.putAnswers([given("SEC-001")]));
    put(answered("SEC-001", "partially_compliant", { updated_at: "2026-12-19T01:00:00Z" }));
    await act(async () => void (await result.current.readAnswer("r-SEC-001")));
    expect(now(result, "a-SEC-001").status).toBe("partially_compliant");
  });

  it("a review that was just decided stays so while an older list still says open", async () => {
    const { result } = await open();
    act(() => result.current.putGate(decidedCompliance()));
    expect(result.current.shown!.gates[0].status).toBe("approved");
    // The api's list is behind.
    await wait(10_000);
    expect(api.listGates).toHaveBeenCalledTimes(3);
    expect(result.current.shown!.gates[0].status).toBe("approved");
  });
});

describe("the bid's files", () => {
  it("are read only for a file that was replaced, once for each", async () => {
    const { result } = await open();
    expect(api.listDocuments).not.toHaveBeenCalled();
    await act(async () => result.current.readDocs("id-annexure.pdf"));
    await act(async () => result.current.readDocs("id-annexure.pdf"));
    expect(api.listDocuments).toHaveBeenCalledTimes(1);
    expect(result.current.docs).toEqual([]);
  });
});
