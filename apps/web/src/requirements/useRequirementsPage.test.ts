import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import { ApiError } from "../api/client";
import type { GateResponse, RequirementResponse } from "../api/client";
import { doc } from "../documents/page/testDocs";
import { run } from "../home/testBids";
import {
  REVIEWING,
  change,
  comeBack,
  endPage,
  served,
  settle,
  startPage,
  streams,
  wait,
} from "./testPage";
import { VIKRAM, decidedReview, openReview, requirement } from "./testRequirements";
import { useRequirementsPage } from "./useRequirementsPage";

// What the page asks the api, and when; and that an old answer never undoes a
// newer one. Three people in one office share 100 requests a minute.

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
    listDocuments: vi.fn(),
    listActiveOperations: vi.fn(),
    getOperation: vi.fn(),
    listRolePermissions: vi.fn(),
    mintWorkflowEventsTicket: vi.fn(),
    mintOperationEventsTicket: vi.fn(),
  };
});
const api = vi.mocked(apiClient);

beforeEach(startPage);
afterEach(endPage);

async function open() {
  const hook = renderHook(() => useRequirementsPage("b1"));
  await settle();
  return hook;
}
// The bid, its reviews, the list.
const asked = () =>
  [api.getTender, api.listGates, api.listRequirements].map((one) => one.mock.calls.length);
const READING = run({ status: "running", step: "extracting_requirements" });
const at = (done: number) => ({ ...READING, extraction: { done, total: 30 } });

describe("what is asked, and when", () => {
  it("a bid with no run: two reads, and no stream", async () => {
    served.bid = { ...served.bid, run: null };
    await open();
    await wait(60_000);
    expect(asked()).toEqual([1, 0, 1]);
    expect(streams).toHaveLength(0);
  });

  it("a message reads the bid, and the rest only when something moved", async () => {
    await open();
    expect(asked()).toEqual([2, 2, 1]);
    await wait(10_000);
    await streams[0].message();
    expect(asked()).toEqual([3, 2, 1]);
    served.bid = { ...served.bid, run: run({ step: "running_specialists" }) };
    await wait(10_000);
    await streams[0].message();
    expect(asked()).toEqual([4, 3, 1]);
  });

  it("many messages are one read in ten seconds", async () => {
    await open();
    for (let i = 0; i < 20; i += 1) await streams[0].message();
    await wait(9_000);
    expect(asked()[0]).toBeLessThanOrEqual(3);
  });

  it("the window coming back reads the three, once in ten seconds", async () => {
    await open();
    await comeBack();
    await comeBack();
    expect(asked()).toEqual([3, 3, 2]);
    await wait(10_000);
    await comeBack();
    expect(asked()).toEqual([4, 4, 3]);
  });

  it("the list is read once more when a run has read the tender, and its order made again", async () => {
    served.bid = { ...served.bid, run: at(29) };
    served.gates = [];
    const { result } = await open();
    const lists = asked()[2];
    const { order } = result.current;
    served.bid = { ...served.bid, run: REVIEWING };
    served.gates = [openReview()];
    await wait(10_000);
    expect(asked()[2]).toBe(lists + 1);
    expect(result.current.order).toBe(order + 1);
    // And no poll from then on.
    const after = asked();
    await wait(60_000);
    expect(asked()).toEqual(after);
  });

  it("a requirement's page is kept until the requirement changes", async () => {
    const { result } = await open();
    const row = () => result.current.shown!.all[0];
    expect(result.current.detailOf(row())).toBeNull();
    await act(async () => void (await result.current.readDetail("r-ELIG-001")));
    expect(result.current.detailOf(row())?.one.citations?.[0].text).toMatch(/two similar works/);
    change("r-ELIG-001", { mandatory: false }, VIKRAM);
    await comeBack();
    expect(result.current.detailOf(row())).toBeNull();
  });
});

describe("the bid's files", () => {
  const files = () => api.listDocuments.mock.calls.length;

  it("are read when the review opens, every version, and not before", async () => {
    served.bid = { ...served.bid, run: at(29) };
    served.gates = [];
    const { result } = await open();
    expect(files()).toBe(0);
    expect(result.current.docs).toBeNull();
    served.docs = [doc("tender.pdf")];
    served.bid = { ...served.bid, run: REVIEWING };
    served.gates = [openReview()];
    await wait(10_000);
    expect(api.listDocuments.mock.calls).toEqual([["b1", true]]);
    expect(result.current.docs).toHaveLength(1);
  });

  it("are not read again as the review is decided, nor when the window comes back then", async () => {
    const { result } = await open();
    act(() => result.current.putGate(decidedReview()));
    served.gates = [decidedReview()];
    await wait(10_000);
    await comeBack();
    expect(files()).toBe(1);
  });

  it("stay as they were when a later read of them fails, and it is not tried by itself", async () => {
    served.docs = [doc("tender.pdf")];
    const { result } = await open();
    api.listDocuments.mockRejectedValueOnce(new ApiError(503, {}));
    await comeBack();
    expect(result.current.docs).toHaveLength(1);
    expect(files()).toBe(2);
    await wait(60_000);
    expect(files()).toBe(2);
  });
});

describe("an answer that is old", () => {
  function held<Value>() {
    let answer: (value: Value) => void = () => {};
    return {
      promise: new Promise<Value>((resolve) => (answer = resolve)),
      answer: (value: Value) => answer(value),
    };
  }

  it("a slow list does not undo what was changed here since", async () => {
    const { result } = await open();
    const slow = held<RequirementResponse[]>();
    api.listRequirements.mockReturnValueOnce(slow.promise);
    act(() => void result.current.now({ list: true }));
    act(() => result.current.putOne(requirement("ELIG-001", { requirement_text: "Mine." })));
    await act(async () => slow.answer([requirement("ELIG-001"), requirement("TECH-001")]));
    expect(result.current.shown!.all[0].requirement_text).toBe("Mine.");
  });

  it("a slow list neither brings back what was joined away nor drops a new part", async () => {
    const { result } = await open();
    const slow = held<RequirementResponse[]>();
    api.listRequirements.mockReturnValueOnce(slow.promise);
    act(() => void result.current.now({ list: true }));
    const [one, other] = [requirement("ELIG-001"), requirement("TECH-001")];
    act(() => {
      result.current.putSplit([one, requirement("ELIG-002")]);
      result.current.putJoined(one, other);
    });
    const codes = () => result.current.shown!.all.map((each) => each.display_code);
    expect(codes()).toEqual(["ELIG-001", "ELIG-002"]);
    expect([...result.current.made.partOf]).toEqual([["r-ELIG-002", "r-ELIG-001"]]);
    expect([...result.current.made.joinedIn]).toEqual([["r-ELIG-001", ["TECH-001"]]]);
    await act(async () => slow.answer([one, other]));
    expect(codes()).toEqual(["ELIG-001", "ELIG-002"]);
  });

  it("only a requirement read by itself counts as read", async () => {
    const { result } = await open();
    const { check_reasoning, ...inList } = requirement("ELIG-001");
    expect(check_reasoning).toBeNull();
    act(() => result.current.putOne(inList));
    expect(result.current.detailOf(inList)).toBeNull();
    act(() => result.current.putOne(requirement("ELIG-001")));
    expect(result.current.detailOf(inList)).not.toBeNull();
  });

  it("a review seen decided is not opened again", async () => {
    const { result } = await open();
    const slow = held<GateResponse[]>();
    api.listGates.mockReturnValueOnce(slow.promise);
    act(() => void result.current.now({ gates: true }));
    await settle();
    act(() => result.current.putGate(decidedReview()));
    await act(async () => slow.answer([openReview()]));
    expect(result.current.shown!.gates[0].status).toBe("approved");
  });
});

describe("a read that fails", () => {
  it("the first: nothing to show, and a press opens it", async () => {
    api.getTender.mockRejectedValueOnce(new ApiError(500, {}));
    const { result } = await open();
    expect(result.current).toMatchObject({ failed: true, shown: null, gone: false });
    await act(async () => void (await result.current.checkAgain()));
    expect(result.current).toMatchObject({ failed: false });
    expect(result.current.shown).not.toBeNull();
  });

  it("a later one: what is shown stays, and is said to be old until one goes through", async () => {
    const { result } = await open();
    api.getTender.mockRejectedValueOnce(new TypeError("no"));
    await comeBack();
    expect(result.current).toMatchObject({ stale: true });
    expect(result.current.shown!.all).toHaveLength(2);
    await act(async () => void (await result.current.checkAgain()));
    expect(result.current.stale).toBe(false);
  });

  it("the bid is gone", async () => {
    api.getTender.mockRejectedValue(new ApiError(404, {}));
    expect((await open()).result.current.gone).toBe(true);
  });

  it("429: waits as long as it was told, then reads what it wanted", async () => {
    const { result } = await open();
    api.getTender.mockRejectedValueOnce(new ApiError(429, {}, 40));
    await comeBack();
    expect(result.current.stale).toBe(false);
    const before = asked()[0];
    await wait(35_000);
    await comeBack();
    expect(asked()[0]).toBe(before);
    await wait(10_000);
    expect(asked()[0]).toBe(before + 1);
  });
});
